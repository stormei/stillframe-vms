#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if curl --noproxy '*' -fsS 'http://127.0.0.1:7080/api/session' 2>/dev/null | grep -q '"setup"'; then
  open 'http://127.0.0.1:7080'
  exit 0
fi
for tool in mediamtx ffmpeg; do
  command -v "$tool" >/dev/null || brew install "$tool"
done
binary=.stillframe-build/stillframe
if ! command -v go >/dev/null && [ ! -x "$binary" ]; then
  brew install go
fi
if command -v go >/dev/null; then
  mkdir -p .stillframe-build
  CGO_ENABLED=1 go build -trimpath -o "$binary" ./cmd/stillframe
fi
echo "Starting Stillframe at http://127.0.0.1:7080"
exec "$binary" -legacy-data "$PWD/../.stillframe-local" -native-media
