// Command camera serves the public demo UI. Imported recordings stay in the client.
package main

import (
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
	"time"
)

//go:embed all:site
var assets embed.FS

func main() {
	site, err := fs.Sub(assets, "site")
	if err != nil {
		log.Fatal(err)
	}
	addr := os.Getenv("STILLFRAME_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:7080"
	}
	server := &http.Server{
		Addr: addr, Handler: http.FileServer(http.FS(site)),
		ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
	}
	log.Printf("Serving Stillframe on %s", addr)
	log.Fatal(server.ListenAndServe())
}
