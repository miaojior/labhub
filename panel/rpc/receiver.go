package rpc

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"icps-labhub/panel/store"
	"icps-labhub/protocol"
)

type storage interface {
	Register(context.Context, *protocol.Identity, time.Time) (int64, error)
	Report(context.Context, *protocol.Batch, time.Time) error
}

type Receiver struct {
	protocol.UnimplementedTelemetryServer
	key     [32]byte
	store   storage
	logger  *slog.Logger
	timeout time.Duration
}

func New(secret string, store storage, logger *slog.Logger, timeout time.Duration) *Receiver {
	return &Receiver{key: sha256.Sum256([]byte(secret)), store: store, logger: logger, timeout: timeout}
}

func (r *Receiver) check(ctx context.Context, identity *protocol.Identity) error {
	keys := metadata.ValueFromIncomingContext(ctx, "client-secret")
	if len(keys) != 1 {
		return status.Error(codes.Unauthenticated, "invalid client secret")
	}
	key := sha256.Sum256([]byte(keys[0]))
	if subtle.ConstantTimeCompare(key[:], r.key[:]) != 1 {
		return status.Error(codes.Unauthenticated, "invalid client secret")
	}
	id, err := uuid.Parse(identity.GetUuid())
	if err != nil || id == uuid.Nil || id.String() != identity.GetUuid() || strings.TrimSpace(identity.GetDisplayName()) == "" ||
		len(identity.GetDisplayName()) > 256 || strings.ContainsRune(identity.GetDisplayName(), 0) {
		return status.Error(codes.InvalidArgument, "invalid Agent identity")
	}
	return nil
}

func (r *Receiver) Register(ctx context.Context, id *protocol.Identity) (*protocol.Registration, error) {
	if err := r.check(ctx, id); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	serverID, err := r.store.Register(ctx, id, time.Now())
	if err != nil {
		r.logger.Error("register Agent", "uuid", id.Uuid, "error", err)
		return nil, status.Error(codes.Internal, "Agent registration failed")
	}
	return &protocol.Registration{ServerId: serverID, AcceptsProcessWindows: true}, nil
}

func (r *Receiver) Report(ctx context.Context, batch *protocol.Batch) (*protocol.Receipt, error) {
	if err := r.check(ctx, batch.GetIdentity()); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	err := r.store.Report(ctx, batch, time.Now())
	if errors.Is(err, store.ErrUnknownServer) {
		return nil, status.Error(codes.FailedPrecondition, "Agent registration required")
	}
	if err != nil {
		r.logger.Error("reject Agent batch", "uuid", batch.GetIdentity().GetUuid(), "sent_at_ns", batch.GetSentAtNs(), "error", err)
		return nil, status.Error(codes.Internal, "Agent batch rejected")
	}
	r.logger.Debug("Agent batch accepted", "uuid", batch.GetIdentity().GetUuid(), "sent_at_ns", batch.GetSentAtNs(), "filesystem_mounts", len(batch.GetFilesystems().GetMounts()))
	return &protocol.Receipt{AlertsAccepted: true}, nil
}
