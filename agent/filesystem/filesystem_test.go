package filesystem

import (
	"context"
	"testing"
	"time"
)

func TestMountsDecodePathsAndExcludePseudoFilesystems(t *testing.T) {
	const input = "36 25 8:1 / / rw - ext4 /dev/sda1 rw\n" +
		"37 36 0:30 / /proc rw - proc proc rw\n" +
		"38 36 0:32 / /run rw - tmpfs tmpfs rw\n" +
		"39 36 0:31 / /mnt/shared\\040data rw shared:1 - nfs4 host:/shared\\040data rw\n" +
		"40 36 0:33 / /mnt/shared\\040data rw - overlay overlay rw\n" +
		"41 36 8:2 / /var/a\\134b rw - xfs /dev/sda2 rw\n"
	mounts, err := parseMounts([]byte(input))
	if err != nil {
		t.Fatal(err)
	}
	if len(mounts) != 2 || mounts[0].Mountpoint != "/" || mounts[1].Mountpoint != "/var/a\\b" {
		t.Fatalf("unexpected mounts: %+v", mounts)
	}
	mounts, err = parseMounts([]byte("39 36 0:31 / /mnt/shared\\040data rw - nfs4 host:/shared\\040data rw\n"))
	if err != nil || len(mounts) != 1 || mounts[0] != (Mount{"/mnt/shared data", "host:/shared data", "nfs4"}) {
		t.Fatalf("unexpected network mounts: %+v, %v", mounts, err)
	}
}

func TestMountsExcludeRunAndSnapSubtrees(t *testing.T) {
	const input = `36 25 8:1 / / rw - ext4 /dev/sda1 rw
37 36 8:2 / /run rw - ext4 /dev/sda2 rw
38 37 8:3 / /run/media/data rw - ext4 /dev/sda3 rw
39 36 8:4 / /snap rw - ext4 /dev/sda4 rw
40 39 7:0 / /snap/core22/123 ro - squashfs /dev/loop0 ro
41 36 8:5 / /runner rw - ext4 /dev/sda5 rw
42 36 8:6 / /snapshot rw - ext4 /dev/sda6 rw
`
	mounts, err := parseMounts([]byte(input))
	if err != nil {
		t.Fatal(err)
	}
	if len(mounts) != 3 || mounts[0].Mountpoint != "/" || mounts[1].Mountpoint != "/runner" || mounts[2].Mountpoint != "/snapshot" {
		t.Fatalf("expected mounts at /, /runner and /snapshot, got %+v", mounts)
	}
}

func TestCollectorDoesNotWaitForStalledMount(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	root := Mount{"/", "/dev/sda1", "ext4"}
	remote := Mount{"/mnt/remote", "host:/remote", "nfs4"}
	c := newCollector(func(mount Mount) *Capacity {
		if mount == remote {
			<-release
		}
		return &Capacity{100, 70, 20}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	samples := c.collect(ctx, []Mount{remote, root}, time.Now())
	if len(samples) != 2 || samples[0].Capacity != nil || samples[1].Capacity == nil {
		t.Fatalf("unexpected filesystem samples: %+v", samples)
	}
}

func TestCapacityUsesFreeAndAvailableSeparately(t *testing.T) {
	want := Capacity{400, 240, 120}
	if got := capacity(100, 40, 30, 4); got == nil || *got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if capacity(0, 0, 0, 4) != nil || capacity(10, 11, 0, 4) != nil || capacity(1<<63, 10, 10, 4) != nil {
		t.Fatal("invalid capacity must stay unavailable")
	}
}
