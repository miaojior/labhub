package disk

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

type persistentIndex struct{ db *sql.DB }
type indexTransaction struct {
	tx     *sql.Tx
	update *sql.Stmt
	insert *sql.Stmt
	seen   *sql.Stmt
}

func (t *indexTransaction) directChildren(home, parent string) (map[string]inode, error) {
	children := make(map[string]inode)
	var rows *sql.Rows
	var err error
	if parent == "." {
		rows, err = t.tx.Query(`SELECT path,device,inode FROM entries WHERE home=? AND path<>x'2e' AND instr(path, x'2f')=0`, []byte(home))
	} else {
		lower, upper := []byte(parent+"/"), []byte(parent+"0")
		rows, err = t.tx.Query(`SELECT path,device,inode FROM entries WHERE home=? AND path>=? AND path<? AND instr(substr(path,?), x'2f')=0`, []byte(home), lower, upper, len(lower)+1)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var device, number int64
		if err := rows.Scan(&raw, &device, &number); err != nil {
			return nil, err
		}
		path := string(raw)
		children[path] = inode{uint64(device), uint64(number)}
	}
	return children, rows.Err()
}

func openPersistentIndex(path string) (*persistentIndex, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, statement := range []string{
		"PRAGMA journal_mode=WAL", "PRAGMA cache_size=-16384", "PRAGMA temp_store=FILE", "PRAGMA busy_timeout=5000",
		`CREATE TABLE IF NOT EXISTS entries (home BLOB NOT NULL, path BLOB NOT NULL, device INTEGER NOT NULL, inode INTEGER NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(home,path)) WITHOUT ROWID`,
		`CREATE INDEX IF NOT EXISTS entries_inode ON entries(home,device,inode)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			db.Close()
			return nil, fmt.Errorf("initialize disk index: %w", err)
		}
	}
	return &persistentIndex{db: db}, nil
}

func (p *persistentIndex) Close() error { return p.db.Close() }
func (p *persistentIndex) Begin() (*indexTransaction, error) {
	tx, err := p.db.Begin()
	if err != nil {
		return nil, err
	}
	update, err := tx.Prepare(`UPDATE entries INDEXED BY entries_inode SET bytes=? WHERE home=? AND device=? AND inode=? AND bytes<>?`)
	if err != nil {
		tx.Rollback()
		return nil, err
	}
	insert, err := tx.Prepare(`
		INSERT INTO entries(home,path,device,inode,bytes) VALUES(?,?,?,?,?)
		ON CONFLICT(home,path) DO UPDATE SET device=excluded.device,inode=excluded.inode,bytes=excluded.bytes
		WHERE entries.device<>excluded.device OR entries.inode<>excluded.inode OR entries.bytes<>excluded.bytes
	`)
	if err != nil {
		tx.Rollback()
		return nil, err
	}
	return &indexTransaction{tx: tx, update: update, insert: insert}, nil
}
func (t *indexTransaction) Commit() error   { return t.tx.Commit() }
func (t *indexTransaction) Rollback() error { return t.tx.Rollback() }

// During a rescan, track observed paths separately from the persistent index.
// SQLite can spill these keys to disk for large homes.
func (t *indexTransaction) startRescan(home string) error {
	var indexed bool
	if err := t.tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM entries WHERE home=?)`, []byte(home)).Scan(&indexed); err != nil || !indexed {
		return err
	}
	if _, err := t.tx.Exec(`CREATE TEMP TABLE scanned_paths (path BLOB PRIMARY KEY) WITHOUT ROWID`); err != nil {
		return err
	}
	var err error
	t.seen, err = t.tx.Prepare(`INSERT OR IGNORE INTO temp.scanned_paths(path) VALUES(?)`)
	return err
}

func (t *indexTransaction) finishRescan(ctx context.Context, home string) error {
	if t.seen == nil {
		return nil
	}
	if err := t.seen.Close(); err != nil {
		return err
	}
	if _, err := t.tx.ExecContext(ctx, `DELETE FROM entries WHERE home=? AND path NOT IN (SELECT path FROM temp.scanned_paths)`, []byte(home)); err != nil {
		return err
	}
	_, err := t.tx.ExecContext(ctx, `DROP TABLE temp.scanned_paths`)
	return err
}

func (t *indexTransaction) put(home, path string, id inode, size int64) error {
	homeKey, pathKey := []byte(home), []byte(path)
	if t.seen != nil {
		if _, err := t.seen.Exec(pathKey); err != nil {
			return err
		}
	}
	result, err := t.insert.Exec(homeKey, pathKey, int64(id.device), int64(id.number), size)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil || changed == 0 {
		return err
	}
	// All paths to this inode share its allocated size.
	_, err = t.update.Exec(size, homeKey, int64(id.device), int64(id.number), size)
	return err
}
func (t *indexTransaction) removeTree(home, path string) error {
	if path == "." {
		_, err := t.tx.Exec(`DELETE FROM entries WHERE home=?`, []byte(home))
		return err
	}
	lower, upper := []byte(path+"/"), []byte(path+"0")
	_, err := t.tx.Exec(`DELETE FROM entries WHERE home=? AND (path=? OR (path>=? AND path<?))`, []byte(home), []byte(path), lower, upper)
	return err
}
func (t *indexTransaction) total(home string) (int64, error) {
	var total int64
	err := t.tx.QueryRow(`SELECT COALESCE(SUM(bytes),0) FROM (SELECT MAX(bytes) AS bytes FROM entries WHERE home=? GROUP BY device,inode)`, []byte(home)).Scan(&total)
	return total, err
}
