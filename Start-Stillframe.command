#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v mediamtx >/dev/null; then
  brew install mediamtx
fi
data="${STILLFRAME_DATA:-$PWD/../.stillframe-local}"
if curl --noproxy '*' -fsS 'http://127.0.0.1:7080/api/session' | grep -q '"setup"'; then
  open 'http://127.0.0.1:7080' 2>/dev/null || echo 'Stillframe is available at http://127.0.0.1:7080'
  if ! nc -z 127.0.0.1 9997 && [ -f "$data/mediamtx.yml" ]; then
    echo "Starting the media server for the active Stillframe instance. Keep this window open."
    exec mediamtx "$data/mediamtx.yml"
  fi
  exit 0
fi
if ! command -v ffmpeg >/dev/null; then
  brew install ffmpeg || echo "Local motion detection requires FFmpeg."
fi
echo "Starting Stillframe. Open http://127.0.0.1:7080 when ready."
exec python3 platform/server.py --data "$data" --seed-hikvision --native-media
