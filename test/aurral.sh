#!/usr/bin/env bash
# Teste le plugin dans un vrai Aurral, jetable et local.
# Usage : test/aurral.sh [dossier de l'export Spotify]
# Demande git, python3 et Node >= 26.15 (celui qu'exige Aurral).
set -euo pipefail
VERSION="${AURRAL_VERSION:-v3.5.2}"
PORT="${PORT:-3055}"
HISTORY="${1:-}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/aurral-dj-test/$VERSION"
RUN="$(mktemp -d)"
trap 'kill "${PID:-}" 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$RUN"' EXIT

if [ ! -f "$CACHE/.ready" ]; then
  rm -rf "$CACHE"
  git clone -q --depth 1 --branch "$VERSION" https://github.com/lklynet/aurral.git "$CACHE"
  (cd "$CACHE" && npx -y pnpm@12.24.0 install --frozen-lockfile > install.log 2>&1) || { tail -20 "$CACHE/install.log"; exit 1; }
  # Aurral vide l'environnement des plugins : derrière un proxy, il faut le lui repasser
  if [ -n "${HTTPS_PROXY:-}" ]; then
    sed -i '0,/ENV_KEYS = \[/s//ENV_KEYS = ["NODE_USE_ENV_PROXY","HTTPS_PROXY","NO_PROXY",/' "$CACHE/backend/services/plugins/pluginHost.ts"
  fi
  touch "$CACHE/.ready"
fi

mkdir -p "$RUN/data/plugins/aurral-dj" "$RUN/library" "$RUN/downloads"
cp "$REPO"/{manifest.json,index.js} "$RUN/data/plugins/aurral-dj/"
cd "$CACHE"
NODE_USE_ENV_PROXY=1 NO_PROXY=127.0.0.1,localhost NODE_ENV=production AURRAL_HOST=127.0.0.1 PORT="$PORT" \
  AURRAL_DATA_DIR="$RUN/data" AURRAL_DB_PATH="$RUN/data/aurral.db" \
  LIBRARY_FOLDER="$RUN/library" DOWNLOAD_FOLDER="$RUN/downloads" \
  node backend/server.ts > "$RUN/server.log" 2>&1 &
PID=$!
python3 "$REPO/test/aurral.py" "$PORT" "$RUN/data" "$HISTORY" || { grep -A5 aurral-dj "$RUN/server.log" | tail -30; exit 1; }
