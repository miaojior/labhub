package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"gopkg.in/yaml.v3"

	"icps-labhub/internal/config"
	"icps-labhub/panel"
	panelconfig "icps-labhub/panel/config"
	"icps-labhub/panel/store"
)

func TestNaturalPresetsUseShanghaiDatesAndRolling24Hours(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	now := time.Date(2026, 12, 2, 2, 15, 0, 0, time.UTC)
	q, err := parseSelection(url.Values{"preset": {"7d"}}, now, loc)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := q.Start.Format(time.RFC3339), "2026-11-26T00:00:00+08:00"; got != want {
		t.Fatalf("start %s, want %s", got, want)
	}
	if got, want := q.End.Format(time.RFC3339), "2026-12-03T00:00:00+08:00"; got != want {
		t.Fatalf("end %s, want %s", got, want)
	}
	for _, tc := range []struct{ preset, start string }{
		{"today", "2026-12-02T00:00:00+08:00"},
		{"90d", "2026-09-04T00:00:00+08:00"},
	} {
		t.Run(tc.preset, func(t *testing.T) {
			q, err := parseSelection(url.Values{"preset": {tc.preset}}, now, loc)
			if err != nil {
				t.Fatal(err)
			}
			if q.Start.Format(time.RFC3339) != tc.start || q.End.Format(time.RFC3339) != "2026-12-03T00:00:00+08:00" {
				t.Fatalf("range %v to %v, want %s through next midnight", q.Start, q.End, tc.start)
			}
		})
	}
	q, err = parseSelection(url.Values{"preset": {"24h"}}, now, loc)
	if err != nil {
		t.Fatal(err)
	}
	if !q.End.Equal(now) || !q.Start.Equal(now.Add(-24*time.Hour)) {
		t.Fatalf("invalid rolling range %v to %v", q.Start, q.End)
	}
}

func TestTrendSelection(t *testing.T) {
	q, err := parseSelection(url.Values{"preset": {"all"}, "group_by": {"trend"}}, time.Now(), time.UTC)
	if err != nil || !q.Trend || !q.All || q.ByHour {
		t.Fatalf("trend selection %+v: %v", q, err)
	}
}

func TestGPUModelSelection(t *testing.T) {
	now := time.Now()
	for _, model := range []string{"NVIDIA RTX 5090", ""} {
		q, err := parseSelection(url.Values{"gpu_id": {"12"}, "gpu_model": {model}}, now, time.UTC)
		if err != nil || q.GPUID != 12 || q.GPUModel == nil || *q.GPUModel != model {
			t.Fatalf("invalid GPU selection %+v for model %q: %v", q, model, err)
		}
	}
	q, err := parseSelection(url.Values{}, now, time.UTC)
	if err != nil || q.GPUModel != nil {
		t.Fatalf("unfiltered selection %+v: %v", q, err)
	}
}

type serverReader struct{ reader }

func (serverReader) Servers(context.Context, store.Selection, time.Time) (store.Results, error) {
	return store.Results{}, nil
}

func (serverReader) Overview(context.Context, time.Time) (store.Results, error) {
	return store.Results{}, nil
}

func (serverReader) Notifications(_ context.Context, q store.Selection, _ time.Time) (store.Results, error) {
	if q.Limit != 8 || len(q.Servers) != 1 || q.Servers[0] != 17 {
		panic("notification filters not forwarded")
	}
	return store.Results{}, nil
}

func TestRoutesMatchOpenAPIAndServersRequireNoCredentials(t *testing.T) {
	config := panelconfig.Config{Timezone: "Asia/Shanghai", QueryTimeout: config.Duration(time.Second)}
	router, err := New(serverReader{}, config, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/servers", nil))
	if response.Code != http.StatusOK || response.Body.String() != "{\"rows\":[]}" {
		t.Fatalf("HTTP %d: %s", response.Code, response.Body.String())
	}
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/overview?limit=invalid", nil))
	if response.Code != http.StatusOK || response.Body.String() != "{\"rows\":[]}" || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("overview HTTP %d: %s", response.Code, response.Body.String())
	}
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/v1/notifications?limit=8&server_id=17", nil))
	if response.Code != http.StatusOK || response.Body.String() != "{\"rows\":[]}" || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("notifications HTTP %d: %s", response.Code, response.Body.String())
	}
	var spec struct{ Paths map[string]map[string]any }
	if err := yaml.Unmarshal(panel.OpenAPI, &spec); err != nil {
		t.Fatal(err)
	}
	routes := router.Routes()
	if len(routes) != len(spec.Paths) {
		t.Fatalf("router has %d routes, OpenAPI has %d paths", len(routes), len(spec.Paths))
	}
	for _, route := range routes {
		if _, ok := spec.Paths[route.Path]["get"]; !ok {
			t.Errorf("missing OpenAPI GET %s", route.Path)
		}
	}
}
