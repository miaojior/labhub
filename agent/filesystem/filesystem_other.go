//go:build !linux

package filesystem

import (
	"context"
	"errors"
	"log/slog"
	"time"
)

func Run(context.Context, *slog.Logger, func(), func(time.Time, []Sample)) error {
	return errors.New("filesystem collection requires Linux")
}
