//go:build !linux || (!amd64 && !arm64)

package network

import (
	"context"
	"errors"
)

func Run(ctx context.Context, cfg Config, emit func([]Sample)) error {
	return errors.New("network collection requires Linux on amd64 or arm64 with kernel BTF")
}
