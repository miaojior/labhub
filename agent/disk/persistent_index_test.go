package disk

import (
	"path/filepath"
	"testing"
)

func TestPersistentIndexHardlinksAndRollback(t *testing.T) {
	index, err := openPersistentIndex(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer index.Close()
	tx, err := index.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		path string
		id   inode
		size int64
	}{
		{".", inode{1, 1}, 4096}, {"a", inode{1, 5}, 8192}, {"dir/b", inode{1, 5}, 8192},
	} {
		if err := tx.put("home", item.path, item.id, item.size); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := tx.total("home"); err != nil || got != 12288 {
		t.Fatalf("initial = %d, %v", got, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	tx, err = index.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.startRescan("home"); err != nil {
		t.Fatal(err)
	}
	if err := tx.put("home", "a", inode{1, 5}, 16384); err != nil {
		t.Fatal(err)
	}
	if err := tx.removeTree("home", "a"); err != nil {
		t.Fatal(err)
	}
	if got, err := tx.total("home"); err != nil || got != 20480 {
		t.Fatalf("after update = %d, %v", got, err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	tx, err = index.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if got, err := tx.total("home"); err != nil || got != 12288 {
		t.Fatalf("rollback = %d, %v", got, err)
	}
	if err := tx.startRescan("home"); err != nil {
		t.Fatalf("start rescan after rollback: %v", err)
	}
	if err := tx.removeTree("home", "dir"); err != nil {
		t.Fatal(err)
	}
	if got, err := tx.total("home"); err != nil || got != 12288 {
		t.Fatalf("after unlink = %d, %v", got, err)
	}
}

func TestPersistentIndexSubtreeBoundaries(t *testing.T) {
	index, err := openPersistentIndex(filepath.Join(t.TempDir(), "index.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer index.Close()
	tx, err := index.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i, name := range []string{"a", "a/child", "ab", "a0", "a/\xff"} {
		if err := tx.put("home", name, inode{1, uint64(i + 1)}, 1); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.removeTree("home", "a"); err != nil {
		t.Fatal(err)
	}
	if got, err := tx.total("home"); err != nil || got != 2 {
		t.Fatalf("remaining = %d, %v", got, err)
	}
}
