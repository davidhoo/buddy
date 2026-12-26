#!/usr/bin/env sh
set -eu

log_file="${TMPDIR:-/tmp}/buddy-e2e-vite.log"
port="${BUDDY_E2E_PORT:-5173}"
export BUDDY_E2E_BASE_URL="http://127.0.0.1:$port"
# electron-vite already pins Vite through its peer dependency. pnpm's
# isolated installation does not expose a top-level vite binary.
vite_bin="$(node -e 'const p=require("node:path");console.log(p.join(p.dirname(require.resolve("vite/package.json",{paths:[require.resolve("electron-vite")]})),"bin/vite.js"))')"
node "$vite_bin" src/renderer --host 127.0.0.1 --port "$port" --strictPort >"$log_file" 2>&1 &
server_pid=$!

cleanup() {
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
}

trap cleanup EXIT INT TERM

attempt=0
until curl --noproxy "*" --max-time 2 -fsS "$BUDDY_E2E_BASE_URL/" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if ! kill -0 "$server_pid" 2>/dev/null || [ "$attempt" -gt 100 ]; then
    cat "$log_file"
    exit 1
  fi
  sleep 0.1
done

pnpm exec playwright test "$@"
