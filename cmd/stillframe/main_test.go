package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestKeepExistingArchiveAfterMovingCheckout(t *testing.T) {
	dir := t.TempDir()
	stable := filepath.Join(dir, "config", "Stillframe")
	old := filepath.Join(dir, "original")
	if err := os.Mkdir(old, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, "platform.sqlite"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	old, err := filepath.EvalSymlinks(old)
	if err != nil {
		t.Fatal(err)
	}
	for _, candidate := range []string{old, filepath.Join(dir, "moved")} {
		got, err := defaultData(stable, candidate)
		if err != nil || got != old {
			t.Fatalf("archive %q, error %v", got, err)
		}
	}
	other := t.TempDir()
	if err := os.WriteFile(filepath.Join(other, "platform.sqlite"), []byte("other"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := defaultData(stable, other); err == nil {
		t.Fatal("accepted competing inventories")
	}
	if err := os.Remove(filepath.Join(old, "platform.sqlite")); err != nil {
		t.Fatal(err)
	}
	if _, err := defaultData(stable, ""); err == nil {
		t.Fatal("accepted missing archive")
	}
}
