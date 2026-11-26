package recorder

import (
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "github.com/mattn/go-sqlite3"
)

type object = map[string]any
type queryer interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}
type permissions map[string][]string

var allRights = []string{"live", "playback", "export"}

func token(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
func id() string { var b [8]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func encoded(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func openStore(root string) (*sql.DB, error) {
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(root, "platform.sqlite")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = f.Chmod(0600); err != nil {
		f.Close()
		return nil, err
	}
	f.Close()
	dsn := url.URL{Scheme: "file", Path: path, RawQuery: "_busy_timeout=10000&_foreign_keys=on&_txlock=immediate"}
	db, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return nil, err
	}
	if err = migrate(db); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
func migrate(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,salt BLOB,digest TEXT,role TEXT,cameras TEXT);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,name TEXT,expires REAL);
 CREATE TABLE IF NOT EXISTS cameras(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,channel TEXT,username TEXT,password TEXT,record INTEGER,days INTEGER);
 CREATE TABLE IF NOT EXISTS camera_map(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,image BLOB NOT NULL,pins TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE IF NOT EXISTS access_groups(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,permissions TEXT NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS memberships(name TEXT NOT NULL,group_id TEXT NOT NULL,PRIMARY KEY(name,group_id),FOREIGN KEY(name) REFERENCES users(name),FOREIGN KEY(group_id) REFERENCES access_groups(id));
 CREATE TABLE IF NOT EXISTS faults(id TEXT PRIMARY KEY,camera TEXT,kind TEXT,started REAL,ended REAL,ack TEXT,ack_time REAL,detail TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS active_fault ON faults(camera,kind) WHERE ended IS NULL;
 CREATE TABLE IF NOT EXISTS exports(id TEXT PRIMARY KEY,owner TEXT,cameras TEXT,state TEXT,progress INTEGER,created REAL);
 UPDATE exports SET state='interrupted' WHERE state='running';
 CREATE TABLE IF NOT EXISTS dashboards(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE,widgets TEXT NOT NULL,revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS dashboard_users(dashboard TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,username TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,PRIMARY KEY(dashboard,username));
 CREATE TABLE IF NOT EXISTS workspace_items(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,name TEXT,body TEXT,UNIQUE(owner,kind,name));
 CREATE TABLE IF NOT EXISTS audit(actor TEXT,action TEXT,target TEXT,stamp REAL);
 CREATE TABLE IF NOT EXISTS motion_log(camera TEXT,kind TEXT,start REAL,end REAL,PRIMARY KEY(camera,kind,start));`)
	if err != nil {
		return err
	}
	for _, c := range []struct{ table, name, decl, backfill string }{
		{"exports", "start", "TEXT", ""}, {"exports", "end", "TEXT", ""},
		{"users", "enabled", "INTEGER NOT NULL DEFAULT 1", ""}, {"users", "revision", "INTEGER NOT NULL DEFAULT 0", ""},
		{"users", "permissions", "TEXT NOT NULL DEFAULT '{}'", "UPDATE users SET permissions=(SELECT json_group_object(value,json('[\"live\",\"playback\",\"export\"]')) FROM json_each(users.cameras))"},
		{"cameras", "stream_path", "TEXT NOT NULL DEFAULT ''", ""}, {"cameras", "mode", "TEXT NOT NULL DEFAULT 'off'", "UPDATE cameras SET mode='continuous' WHERE record=1"}, {"cameras", "motion", "TEXT NOT NULL DEFAULT '{}'", ""},
	} {
		var exists int
		if err = tx.QueryRow("SELECT count(*) FROM pragma_table_info(?) WHERE name=?", c.table, c.name).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			if _, err = tx.Exec("ALTER TABLE " + c.table + " ADD COLUMN " + c.name + " " + c.decl); err != nil {
				return err
			}
			if c.backfill != "" {
				if _, err = tx.Exec(c.backfill); err != nil {
					return err
				}
			}
		}
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO settings VALUES('media_key',?)", token(32)); err != nil {
		return err
	}
	return tx.Commit()
}
func records(q queryer, stmt string, args ...any) ([]object, error) {
	rows, err := q.Query(stmt, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	result := []object{}
	for rows.Next() {
		values := make([]any, len(cols))
		ptr := make([]any, len(cols))
		for i := range values {
			ptr[i] = &values[i]
		}
		if err = rows.Scan(ptr...); err != nil {
			return nil, err
		}
		row := object{}
		for i, c := range cols {
			row[c] = values[i]
		}
		result = append(result, row)
	}
	return result, rows.Err()
}
func str(v any) string { s, _ := v.(string); return s }
func required(v any, max int) (string, error) {
	s := str(v)
	if strings.TrimSpace(s) == "" || len([]rune(s)) > max {
		return "", bad("Required field is empty or too long.")
	}
	return strings.TrimSpace(s), nil
}
func dbJSON(row object, key string, dest any) error {
	if err := json.Unmarshal([]byte(str(row[key])), dest); err != nil {
		return fmt.Errorf("invalid stored %s", key)
	}
	row[key] = dest
	return nil
}
