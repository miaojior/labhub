// Package filesystem reads capacity for mounted filesystems.
package filesystem

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

type Mount struct {
	Mountpoint, Source, Type string
}

type Capacity struct {
	Total, Used, Available uint64
}

type Sample struct {
	Mount
	SampledAt time.Time
	Capacity  *Capacity
}

var mountEscapes = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)

func parseMounts(data []byte) ([]Mount, error) {
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(nil, len(data)+1)
	mounts := make(map[string]Mount)
	for scanner.Scan() {
		before, after, found := strings.Cut(scanner.Text(), " - ")
		fields, fs := strings.Fields(before), strings.Fields(after)
		if !found || len(fields) < 6 || len(fs) != 3 || !strings.HasPrefix(fields[4], "/") {
			return nil, fmt.Errorf("invalid mountinfo record")
		}
		path := mountEscapes.Replace(fields[4])
		if path == "/run" || strings.HasPrefix(path, "/run/") ||
			path == "/snap" || strings.HasPrefix(path, "/snap/") {
			continue
		}
		switch fs[0] {
		case "autofs", "binfmt_misc", "bpf", "cgroup", "cgroup2", "configfs", "debugfs", "devpts", "devtmpfs",
			"efivarfs", "fusectl", "hugetlbfs", "mqueue", "nsfs", "overlay", "proc", "pstore", "ramfs",
			"rpc_pipefs", "securityfs", "selinuxfs", "sysfs", "tmpfs", "tracefs":
			delete(mounts, path)
		default:
			mounts[path] = Mount{path, mountEscapes.Replace(fs[1]), fs[0]}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	result := make([]Mount, 0, len(mounts))
	for _, mount := range mounts {
		result = append(result, mount)
	}
	slices.SortFunc(result, func(a, b Mount) int { return strings.Compare(a.Mountpoint, b.Mountpoint) })
	return result, nil
}

func capacity(blocks, free, available, size uint64) *Capacity {
	if blocks == 0 || size == 0 || free > blocks || available > free || blocks > math.MaxInt64/size {
		return nil
	}
	return &Capacity{Total: blocks * size, Used: (blocks - free) * size, Available: available * size}
}

type collector struct {
	stat    func(Mount) *Capacity
	pending map[string]<-chan Sample
}

func newCollector(stat func(Mount) *Capacity) *collector {
	return &collector{stat: stat, pending: make(map[string]<-chan Sample)}
}

func (c *collector) collect(ctx context.Context, mounts []Mount, at time.Time) []Sample {
	// Expired results cannot be attributed to a later mount snapshot.
	for path, done := range c.pending {
		select {
		case <-done:
			delete(c.pending, path)
		default:
		}
	}
	current := make(map[string]<-chan Sample)
	for _, mount := range mounts {
		if c.pending[mount.Mountpoint] != nil {
			continue
		}
		done := make(chan Sample, 1)
		c.pending[mount.Mountpoint], current[mount.Mountpoint] = done, done
		go func() {
			capacity := c.stat(mount)
			done <- Sample{Mount: mount, SampledAt: time.Now(), Capacity: capacity}
		}()
	}
	samples := make([]Sample, 0, len(mounts))
	for _, mount := range mounts {
		sample := Sample{Mount: mount, SampledAt: at}
		if done := current[mount.Mountpoint]; done != nil {
			select {
			case sample = <-done:
				delete(c.pending, mount.Mountpoint)
			case <-ctx.Done():
				// Preserve work completed on other mounts by the snapshot deadline.
				select {
				case sample = <-done:
					delete(c.pending, mount.Mountpoint)
				default:
				}
			}
		}
		samples = append(samples, sample)
	}
	return samples
}
