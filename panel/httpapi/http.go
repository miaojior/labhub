package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"icps-labhub/panel"
	"icps-labhub/panel/config"
	"icps-labhub/panel/store"
)

type reader interface {
	Overview(context.Context, time.Time) (store.Results, error)
	Servers(context.Context, store.Selection, time.Time) (store.Results, error)
	Notifications(context.Context, store.Selection, time.Time) (store.Results, error)
	Users(context.Context, store.Selection, time.Time) (store.Results, error)
	QuerySummary(context.Context, string, store.Selection, time.Time) (store.Results, error)
	QueryDetails(context.Context, string, store.Selection, time.Time) (store.Results, error)
	CurrentDisk(context.Context, store.Selection, time.Time) (store.Results, error)
}

type endpoint func(context.Context, store.Selection, time.Time) (store.Results, error)

func New(database reader, cfg config.Config, logger *slog.Logger) (*gin.Engine, error) {
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		return nil, err
	}
	router := gin.New()
	router.HandleMethodNotAllowed = true
	router.Use(gin.Recovery())
	router.GET("/healthz", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok"}) })
	router.GET("/openapi.yaml", func(c *gin.Context) { c.Data(http.StatusOK, "application/yaml; charset=utf-8", panel.OpenAPI) })
	api := router.Group("/api/v1")
	register := func(path string, filtered bool, query endpoint) {
		api.GET(path, func(c *gin.Context) {
			now := time.Now()
			var q store.Selection
			if filtered {
				var err error
				q, err = parseSelection(c.Request.URL.Query(), now, loc)
				if err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
					return
				}
			}
			ctx, cancel := context.WithTimeout(c.Request.Context(), cfg.QueryTimeout.Value())
			defer cancel()
			results, err := query(ctx, q, now)
			if err != nil {
				if errors.Is(ctx.Err(), context.DeadlineExceeded) {
					logger.Warn("Panel query timed out", "path", path, "duration", time.Since(now))
					c.JSON(http.StatusServiceUnavailable, gin.H{"error": "query timed out"})
					return
				}
				logger.Error("Panel query failed", "path", path, "error", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "query failed"})
				return
			}
			logger.Debug("Panel query completed", "path", path, "duration", time.Since(now), "rows", len(results.Rows))
			if results.Rows == nil {
				results.Rows = []json.RawMessage{}
			}
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, results)
		})
	}
	route := func(path string, query endpoint) { register(path, true, query) }
	register("/overview", false, func(ctx context.Context, _ store.Selection, now time.Time) (store.Results, error) {
		return database.Overview(ctx, now)
	})
	route("/servers", database.Servers)
	route("/notifications", database.Notifications)
	route("/users", database.Users)
	route("/disk/current", database.CurrentDisk)
	for path, kind := range map[string]string{
		"/network": "network", "/gpu/users": "gpu_users", "/gpu/devices": "gpu_devices", "/gpu/hosts": "gpu_hosts",
		"/cpu/users": "cpu_users", "/cpu/hosts": "cpu_hosts", "/memory/users": "memory_users", "/memory/hosts": "memory_hosts",
		"/disk/history": "disk_history",
	} {
		route(path, func(ctx context.Context, q store.Selection, now time.Time) (store.Results, error) {
			return database.QuerySummary(ctx, kind, q, now)
		})
	}
	for path, kind := range map[string]string{"/network/connections": "network", "/gpu/processes": "gpu", "/cpu/processes": "cpu"} {
		route(path, func(ctx context.Context, q store.Selection, now time.Time) (store.Results, error) {
			return database.QueryDetails(ctx, kind, q, now)
		})
	}
	return router, nil
}

func parseSelection(params url.Values, now time.Time, loc *time.Location) (store.Selection, error) {
	q := store.Selection{Limit: 200, UserMode: params.Get("user_mode"), Username: params.Get("username"), Scope: params.Get("scope")}
	invalid := func(field string) (store.Selection, error) { return store.Selection{}, errors.New("invalid " + field) }
	if q.Scope == "" {
		q.Scope = "public"
	}
	if q.Scope != "public" && q.Scope != "reserved" && q.Scope != "all" {
		return invalid("scope")
	}
	if q.UserMode != "" && q.UserMode != "default" && q.UserMode != "all" && q.UserMode != "selected" {
		return invalid("user_mode")
	}
	if len(params["uid"]) > 0 && q.UserMode == "" {
		q.UserMode = "selected"
	}
	if q.Username != "" && (q.UserMode != "" || len(params["uid"]) > 0) {
		return invalid("combined username and UID filters")
	}
	if len(params["server_id"]) > 100 || len(params["uid"]) > 1000 {
		return invalid("number of selected IDs")
	}
	var err error
	q.Servers, err = uniqueNumbers(params["server_id"], 1, int64(^uint64(0)>>1))
	if err != nil {
		return invalid("server_id")
	}
	q.UIDs, err = uniqueNumbers(params["uid"], 0, 4294967295)
	if err != nil {
		return invalid("uid")
	}
	if value := params.Get("ip"); value != "" {
		q.IP, err = netip.ParseAddr(value)
		if err != nil || q.IP.Zone() != "" {
			return invalid("ip")
		}
	}
	if value := params.Get("gpu_id"); value != "" {
		q.GPUID, err = strconv.ParseInt(value, 10, 64)
		if err != nil || q.GPUID < 1 {
			return invalid("gpu_id")
		}
	}
	if params.Has("gpu_model") {
		model := params.Get("gpu_model")
		if !utf8.ValidString(model) || strings.ContainsRune(model, 0) {
			return invalid("gpu_model")
		}
		q.GPUModel = &model
	}
	switch params.Get("group_by") {
	case "", "total":
	case "hour":
		q.ByHour = true
	case "trend":
		q.Trend = true
	default:
		return invalid("group_by")
	}
	if value := params.Get("limit"); value != "" {
		q.Limit, err = strconv.Atoi(value)
		if err != nil || q.Limit < 1 || q.Limit > 1000 {
			return invalid("limit")
		}
	}
	if value := params.Get("offset"); value != "" {
		q.Offset, err = strconv.Atoi(value)
		if err != nil || q.Offset < 0 || q.Offset > 2147482647 {
			return invalid("offset")
		}
	}
	start, end := params.Get("start"), params.Get("end")
	preset := params.Get("preset")
	if start != "" || end != "" {
		if preset != "" {
			return invalid("combined preset and explicit start/end")
		}
		q.Start, err = time.Parse(time.RFC3339Nano, start)
		if err != nil {
			return invalid("start")
		}
		q.End, err = time.Parse(time.RFC3339Nano, end)
		if err != nil || !q.End.After(q.Start) {
			return invalid("end")
		}
		return q, nil
	}
	y, m, d := now.In(loc).Date()
	today := time.Date(y, m, d, 0, 0, 0, 0, loc)
	q.End = today.AddDate(0, 0, 1)
	switch preset {
	case "today":
		q.Start = today
	case "", "7d":
		q.Start = today.AddDate(0, 0, -6)
	case "30d":
		q.Start = today.AddDate(0, 0, -29)
	case "90d":
		q.Start = today.AddDate(0, 0, -89)
	case "24h":
		q.Start, q.End = now.Add(-24*time.Hour), now
	case "all":
		q.Start = time.Unix(0, 0)
		q.All = true
	default:
		return invalid("preset")
	}
	return q, nil
}

func uniqueNumbers(values []string, min, max int64) ([]int64, error) {
	seen := make(map[int64]bool)
	var out []int64
	for _, value := range values {
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n < min || n > max {
			return nil, errors.New("value outside allowed range")
		}
		if !seen[n] {
			out = append(out, n)
			seen[n] = true
		}
	}
	return out, nil
}
