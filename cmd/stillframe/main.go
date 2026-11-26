// Command stillframe runs the native local camera API and embedded web UI.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"stillframe.local/vms/internal/recorder"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
func run() error {
	root := flag.String("data", os.Getenv("STILLFRAME_DATA"), "private recorder data directory")
	legacy := flag.String("legacy-data", "", "existing installation to adopt on first launch")
	bind := flag.String("bind", "127.0.0.1", "HTTP listen address")
	health := flag.Bool("healthcheck", false, "check the running recorder and exit")
	port := flag.Int("port", 7080, "loopback HTTP port")
	native := flag.Bool("native-media", false, "launch the installed MediaMTX executable")
	requireExisting := flag.Bool("require-existing", false, "refuse startup when the selected database is missing")
	backupTo := flag.String("backup", "", "write a stopped-recorder backup to a new ZIP file")
	footage := flag.Bool("include-footage", false, "include archive MP4 files in backup")
	restoreFrom := flag.String("restore", "", "restore backup into an empty explicit -data directory")
	flag.Parse()
	if *restoreFrom != "" {
		if *root == "" || *backupTo != "" {
			return errors.New("select an empty -data destination and one operation")
		}
		return restore(*restoreFrom, *root)
	}
	if *health {
		client := http.Client{Timeout: 2 * time.Second}
		resp, err := client.Get("http://127.0.0.1:" + strconv.Itoa(*port) + "/api/session")
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("recorder returned %s", resp.Status)
		}
		return nil
	}
	if *root == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		*root, err = defaultData(filepath.Join(dir, "Stillframe"), *legacy)
		if err != nil {
			return err
		}
	}
	abs, e := filepath.Abs(*root)
	if e != nil {
		return e
	}
	*root = abs
	if *backupTo != "" {
		return backup(*root, *backupTo, *footage)
	}
	if *requireExisting {
		if _, e = os.Stat(filepath.Join(*root, "platform.sqlite")); e != nil {
			return fmt.Errorf("expected recorder volume is unavailable: %w", e)
		}
	}
	lock, e := lockArchive(*root)
	if e != nil {
		return e
	}
	defer lock.Close()
	ln, e := net.Listen("tcp4", net.JoinHostPort(*bind, strconv.Itoa(*port)))
	if e != nil {
		return e
	}
	defer ln.Close()
	srv, e := recorder.New(*root, net.JoinHostPort("127.0.0.1", strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)))
	if e != nil {
		return e
	}
	defer srv.Close()
	if e = srv.ConfigureMedia(); e != nil {
		return e
	}
	srv.StartWorkers()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	mediaDone := make(chan struct{})
	if *native {
		if _, e = exec.LookPath("mediamtx"); e != nil {
			return e
		}
		go func() {
			defer close(mediaDone)
			superviseMedia(ctx, "mediamtx", filepath.Join(*root, "mediamtx.yml"))
		}()
	} else {
		close(mediaDone)
	}
	httpd := http.Server{Handler: srv, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32768}
	done := make(chan error, 1)
	go func() { done <- httpd.Serve(ln) }()
	log.Printf("Stillframe ready at http://%s", ln.Addr())
	select {
	case <-ctx.Done():
	case e = <-done:
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if httpd.Shutdown(shutdown) != nil {
		httpd.Close()
	}
	stop()
	<-mediaDone
	if errors.Is(e, http.ErrServerClosed) {
		return nil
	}
	return e
}

// Link the stable location to an existing archive. Its media paths stay intact.
func defaultData(stable, legacy string) (string, error) {
	if legacy != "" {
		old, err := os.Stat(filepath.Join(legacy, "platform.sqlite"))
		if err != nil && !os.IsNotExist(err) {
			return "", err
		}
		if err == nil && old.Mode().IsRegular() {
			path, err := filepath.Abs(legacy)
			if err != nil {
				return "", err
			}
			if err := os.MkdirAll(filepath.Dir(stable), 0700); err != nil {
				return "", err
			}
			if err := os.Symlink(path, stable); err != nil && !os.IsExist(err) {
				return "", err
			}
			current, err := os.Stat(filepath.Join(stable, "platform.sqlite"))
			if err != nil || !os.SameFile(current, old) {
				return "", errors.New("two recorder locations exist; select the intended archive with STILLFRAME_DATA")
			}
		}
	}
	if info, err := os.Lstat(stable); err == nil && info.Mode()&os.ModeSymlink != 0 {
		// Use the original absolute path for RAM mount identity and recordings.
		resolved, err := filepath.EvalSymlinks(stable)
		if err != nil {
			return "", err
		}
		if _, err := os.Stat(filepath.Join(resolved, "platform.sqlite")); err != nil {
			return "", err
		}
		return resolved, nil
	}
	return stable, nil
}

func superviseMedia(ctx context.Context, executable, config string) {
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		child := exec.CommandContext(ctx, executable, config)
		child.Cancel = func() error { return child.Process.Signal(os.Interrupt) }
		child.WaitDelay = 5 * time.Second
		_ = child.Run()
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		log.Printf("Media service stopped; retry in %s", delay)
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(30*time.Second, delay*2)
	}
}
