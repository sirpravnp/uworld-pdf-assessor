#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

if [ ! -d "frontend/dist" ]; then
  echo "Building frontend..."
  npm --prefix frontend run build
fi

echo "Starting UWorld-Style PDF Assessment Studio on http://127.0.0.1:8000"
exec .venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000
