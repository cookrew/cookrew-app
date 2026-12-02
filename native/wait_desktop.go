//go:build !js

package main

import (
	"context"
	"time"
)

// commandTimeout bounds an external capture: a hung screencapture must not
// stall the cast.
func commandTimeout(d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), d)
}
