#!/bin/sh
# Next-Exam programming mode – container entrypoint
#
# Prepares the (tmpfs) user-data dir, writes the merged lockdown settings into
# the code-server "Machine" settings and starts code-server on a Unix socket.
set -eu

: "${HOME:=/home/student}"
SOCKET="${NEXTEXAM_SOCKET:-/run/code-server/code-server.sock}"
WORKSPACE="${NEXTEXAM_WORKSPACE:-/workspace}"
DATA_DIR="$HOME/.local/share/code-server"
NODE=/usr/lib/code-server/lib/node

mkdir -p "$DATA_DIR/Machine" "$DATA_DIR/User" "$(dirname "$SOCKET")"
rm -f "$SOCKET"

# Merge /opt/nextexam/settings.d/*.json (shallow, later files win) using the
# Node.js runtime that ships with code-server – no jq needed.
"$NODE" -e '
  const fs = require("fs"), path = require("path");
  const dir = "/opt/nextexam/settings.d";
  const merged = {};
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    Object.assign(merged, JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  }
  fs.writeFileSync(process.argv[1], JSON.stringify(merged, null, 2));
' "$DATA_DIR/Machine/settings.json"

[ -f "$DATA_DIR/User/settings.json" ] || echo '{}' > "$DATA_DIR/User/settings.json"

exec /usr/bin/code-server \
  --socket "$SOCKET" \
  --socket-mode 600 \
  --auth none \
  --user-data-dir "$DATA_DIR" \
  --extensions-dir /opt/code-server/extensions \
  --disable-telemetry \
  --disable-update-check \
  --disable-workspace-trust \
  --disable-getting-started-override \
  --disable-proxy \
  "$@" \
  "$WORKSPACE"
