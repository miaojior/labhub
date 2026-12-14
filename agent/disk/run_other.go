//go:build !linux

package disk

import (
	"context"
	"errors"
)

func Run(context.Context, Config, func(context.Context) ([]Account, error), func([]Sample)) error {
	return errors.New("home capacity collection requires Linux")
}
