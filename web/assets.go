// Package web contains the offline browser assets shipped in the recorder.
package web

import "embed"

//go:embed static/platform/* static/workbench.webm src/review.js src/view.html src/style.css
var Files embed.FS
