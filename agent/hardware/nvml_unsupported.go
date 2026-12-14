//go:build !linux || (!amd64 && !arm64)

package hardware

import (
	"context"
	"errors"
)

func RunGPU(context.Context, GPUConfig, func([]GPUFrame)) error {
	return errors.New("NVIDIA GPU collection requires Linux amd64 or arm64")
}
