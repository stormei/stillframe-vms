// Command camera serves the public demo UI. Imported recordings stay in the client.
package main

import (
	"stillframe.local/vms/web"

	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	mux := http.NewServeMux()
	for route, asset := range map[string]string{"/": "static/platform/review-page.html", "/review.js": "src/review.js", "/review.html": "src/view.html", "/suite-ui.js": "static/platform/suite-ui.js", "/inter.css": "static/platform/inter.css", "/theme.css": "static/platform/theme.css", "/review.css": "src/style.css", "/workbench.webm": "static/workbench.webm"} {
		mux.HandleFunc("GET "+route, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != route {
				http.NotFound(w, r)
				return
			}
			http.ServeFileFS(w, r, web.Files, asset)
		})
	}
	addr := os.Getenv("STILLFRAME_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:7080"
	}
	server := &http.Server{
		Addr: addr, Handler: mux,
		ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
	}
	log.Printf("Serving Stillframe on %s", addr)
	log.Fatal(server.ListenAndServe())
}
