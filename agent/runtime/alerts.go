package runtime

import (
	"cmp"
	"slices"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	"icps-labhub/internal/alert"
	"icps-labhub/protocol"
)

type alertKey struct {
	component string
	code      alert.Code
}

// alertBuffer holds one pending observation per supported condition. Each
// observation is immutable once a batch can reference it.
type alertBuffer struct {
	mu      sync.Mutex
	pending map[alertKey]*protocol.AgentAlert
}

func (b *alertBuffer) add(component string, code alert.Code) {
	if alert.Severity(component, code) == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pending == nil {
		b.pending = make(map[alertKey]*protocol.AgentAlert)
	}
	at := time.Now().UnixNano()
	key := alertKey{component, code}
	item := &protocol.AgentAlert{Component: component, Code: string(code), FirstAtNs: at, LastAtNs: at}
	if prior := b.pending[key]; prior != nil {
		item.FirstAtNs = min(prior.FirstAtNs, at)
		item.LastAtNs = max(prior.LastAtNs, at)
	}
	b.pending[key] = item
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
		return cmp.Or(cmp.Compare(a.FirstAtNs, b.FirstAtNs), cmp.Compare(a.Component, b.Component), cmp.Compare(a.Code, b.Code))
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
		key := alertKey{item.Component, alert.Code(item.Code)}
		if b.pending[key] == item {
			delete(b.pending, key)
		}
	}
}
