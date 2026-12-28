package runtime

import (
	"cmp"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

// alertBuffer holds one pending observation per supported condition. Each
// observation is immutable once a batch can reference it.
type alertBuffer struct {
	mu      sync.Mutex
	pending map[string]*protocol.AgentAlert
}

var fallbackOccurrenceID atomic.Uint64

func (b *alertBuffer) add(component string, code alert.Code) {
	if alert.Severity(component, code) == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pending == nil {
		b.pending = make(map[string]*protocol.AgentAlert)
	}
	at := time.Now().UnixNano()
	var identity [16]byte
	if _, err := rand.Read(identity[:]); err != nil {
		binary.BigEndian.PutUint64(identity[:8], uint64(at))
		binary.BigEndian.PutUint64(identity[8:], fallbackOccurrenceID.Add(1))
	}
	occurrenceID := hex.EncodeToString(identity[:])
	b.pending[occurrenceID] = &protocol.AgentAlert{
		Component: component, Code: string(code), OccurredAtNs: at, OccurrenceId: occurrenceID,
	}
}

func (b *alertBuffer) snapshot(maxBytes int) []*protocol.AgentAlert {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.pending) == 0 || maxBytes <= 0 {
		return nil
	}
	items := make([]*protocol.AgentAlert, 0, len(b.pending))
	for _, item := range b.pending {
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b *protocol.AgentAlert) int {
		return cmp.Or(cmp.Compare(a.OccurredAtNs, b.OccurredAtNs), cmp.Compare(a.Component, b.Component), cmp.Compare(a.Code, b.Code))
	})
	for i, item := range items {
		maxBytes -= proto.Size(item) + 6
		if maxBytes < 0 {
			return items[:i]
		}
	}
	return items
}

func (b *alertBuffer) acknowledge(items []*protocol.AgentAlert) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, item := range items {
		if b.pending[item.OccurrenceId] == item {
			delete(b.pending, item.OccurrenceId)
		}
	}
}
