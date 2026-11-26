package main

import (
	"archive/zip"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

func lockArchive(root string) (*os.File, error) {
	if e := os.MkdirAll(root, 0700); e != nil {
		return nil, e
	}
	f, e := os.OpenFile(filepath.Join(root, "recorder.lock"), os.O_RDWR|os.O_CREATE, 0600)
	if e != nil {
		return nil, e
	}
	if e = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		f.Close()
		return nil, errors.New("archive in use; stop its recorder before maintenance")
	}
	return f, nil
}

type backupManifest struct {
	Version int
	Footage bool
	Files   map[string]string
}

func backup(root, target string, footage bool) error {
	// Only a stopped recorder may produce a backup including native recordings.
	if _, e := os.Stat(filepath.Join(root, "platform.sqlite")); e != nil {
		return e
	}
	lock, e := lockArchive(root)
	if e != nil {
		return e
	}
	defer lock.Close()
	tmp, e := os.MkdirTemp(filepath.Dir(target), ".stillframe-backup-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	snapshot := filepath.Join(tmp, "platform.sqlite")
	uri := url.URL{Scheme: "file", Path: filepath.Join(root, "platform.sqlite"), RawQuery: "mode=rw"}
	db, e := sql.Open("sqlite3", uri.String())
	if e != nil {
		return e
	}
	defer db.Close()
	if _, e = db.Exec("VACUUM INTO ?", snapshot); e != nil {
		return e
	}
	staged := filepath.Join(tmp, "backup.zip")
	f, e := os.OpenFile(staged, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	z := zip.NewWriter(f)
	manifest := backupManifest{1, footage, map[string]string{}}
	add := func(path, name string) error {
		src, e := os.Open(path)
		if e != nil {
			return e
		}
		defer src.Close()
		out, e := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if e != nil {
			return e
		}
		h := sha256.New()
		if _, e = io.Copy(io.MultiWriter(out, h), src); e != nil {
			return e
		}
		manifest.Files[name] = hex.EncodeToString(h.Sum(nil))
		return nil
	}
	if e = add(snapshot, "platform.sqlite"); e != nil {
		return e
	}
	if footage {
		e = filepath.WalkDir(filepath.Join(root, "recordings"), func(path string, d fs.DirEntry, e error) error {
			if os.IsNotExist(e) && path == filepath.Join(root, "recordings") {
				return nil
			}
			if e != nil {
				return e
			}
			if d.Type().IsRegular() && strings.HasSuffix(path, ".mp4") {
				name, e := filepath.Rel(root, path)
				if e != nil {
					return e
				}
				return add(path, filepath.ToSlash(name))
			}
			return nil
		})
		if e != nil {
			return e
		}
	}
	w, e := z.Create("manifest.json")
	if e != nil {
		return e
	}
	if e = json.NewEncoder(w).Encode(manifest); e != nil {
		return e
	}
	if e = z.Close(); e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return os.Link(staged, target)
}
func restore(source, target string) error {
	// Stage adjacent to the destination so publication stays on one filesystem.
	entries, e := os.ReadDir(target)
	if e != nil && !os.IsNotExist(e) {
		return e
	}
	if len(entries) > 0 {
		return errors.New("restore destination must be empty")
	}
	z, e := zip.OpenReader(source)
	if e != nil {
		return e
	}
	defer z.Close()
	data, e := z.Open("manifest.json")
	if e != nil {
		return e
	}
	var m backupManifest
	e = json.NewDecoder(io.LimitReader(data, 16<<20)).Decode(&m)
	data.Close()
	if e != nil || m.Version != 1 || m.Files["platform.sqlite"] == "" {
		return errors.New("invalid backup manifest")
	}
	tmp, e := os.MkdirTemp(filepath.Dir(target), ".stillframe-restore-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	var disk syscall.Statfs_t
	if e = syscall.Statfs(tmp, &disk); e != nil {
		return e
	}
	available := uint64(disk.Bavail) * uint64(disk.Bsize)
	for _, entry := range z.File {
		if entry.Name == "manifest.json" {
			continue
		}
		sum, ok := m.Files[entry.Name]
		if !ok || !fs.ValidPath(entry.Name) || entry.Name != "platform.sqlite" && !(m.Footage && strings.HasPrefix(entry.Name, "recordings/") && strings.HasSuffix(entry.Name, ".mp4")) {
			return errors.New("unexpected backup entry")
		}
		if entry.UncompressedSize64 > available {
			return errors.New("insufficient restore space")
		}
		available -= entry.UncompressedSize64
		p := filepath.Join(tmp, entry.Name)
		if e = os.MkdirAll(filepath.Dir(p), 0700); e != nil {
			return e
		}
		out, e := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		src, e := entry.Open()
		if e != nil {
			out.Close()
			return e
		}
		h := sha256.New()
		_, e = io.Copy(io.MultiWriter(out, h), src)
		src.Close()
		ce := out.Close()
		if e != nil {
			return e
		}
		if ce != nil {
			return ce
		}
		if hex.EncodeToString(h.Sum(nil)) != sum {
			return fmt.Errorf("checksum mismatch for %s", entry.Name)
		}
		delete(m.Files, entry.Name)
	}
	if len(m.Files) != 0 {
		return errors.New("incomplete backup")
	}
	uri := url.URL{Scheme: "file", Path: filepath.Join(tmp, "platform.sqlite"), RawQuery: "mode=rw"}
	db, e := sql.Open("sqlite3", uri.String())
	if e != nil {
		return e
	}
	var health string
	e = db.QueryRow("PRAGMA integrity_check").Scan(&health)
	defer db.Close()
	for _, query := range []string{"SELECT name,role,permissions FROM users LIMIT 0", "SELECT id,mode,stream_path FROM cameras LIMIT 0", "SELECT name,group_id FROM memberships LIMIT 0", "SELECT key,value FROM settings LIMIT 0", "SELECT camera,kind,start,end FROM motion_log LIMIT 0"} {
		rows, err := db.Query(query)
		if err != nil {
			return errors.New("incompatible recorder backup")
		}
		rows.Close()
	}
	if _, err := db.Exec("UPDATE exports SET state='expired' WHERE state='ready'"); err != nil {
		return err
	}
	if _, err := db.Exec("DELETE FROM sessions"); err != nil {
		return err
	}
	db.Close()
	if e != nil || health != "ok" {
		return errors.New("restored database failed integrity check")
	}
	return syscall.Rename(tmp, target)
}
