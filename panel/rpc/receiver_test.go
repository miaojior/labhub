package rpc

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"icps-labhub/protocol"
)

func TestRegisterRejectsIncorrectClientSecretBeforeStoreAccess(t *testing.T) {
	r := New("test-key", nil, slog.Default(), time.Second)
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("client-secret", "incorrect"))
	_, err := r.Register(ctx, &protocol.Identity{Uuid: "541bbb42-1b5c-4caf-8f34-f8db387baa8b", DisplayName: "test"})
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("got %v, want unauthenticated", err)
	}
}
