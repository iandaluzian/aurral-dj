#!/usr/bin/env bash
# Teste le plugin dans un vrai Aurral, jetable et local.
# Usage : test/aurral.sh [dossier de l'export Spotify]
# Demande git, python3 et Node >= 26.15 (celui qu'exige Aurral).
#   STUB_PREVIEWS=1  remplace YouTube par test/stub-preview.ts, dans une seconde copie d'Aurral
#   BUILD_UI=1       construit aussi l'interface (une seule fois)
#   DRIVER=commande  lance cette commande au lieu de test/aurral.py, avec le port et le dossier de données
#   PLUGIN_REF=commit  installe cette version du plugin au lieu des fichiers actuels
#   RUN_DIR=dossier  garde les données d'un lancement à l'autre
#   PREPARE=commande lancée avant le démarrage, avec le dossier de données
set -euo pipefail
VERSION="${AURRAL_VERSION:-v3.5.2}"
PORT="${PORT:-3055}"
HISTORY="${1:-}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/aurral-dj-test/$VERSION"
RUN="${RUN_DIR:-$(mktemp -d)}"
trap 'kill "${PID:-}" 2>/dev/null || true; wait 2>/dev/null || true; [ -n "${RUN_DIR:-}" ] || rm -rf "$RUN"' EXIT

# Un seul préparateur à la fois : plusieurs tests peuvent démarrer ensemble
mkdir -p "$(dirname "$CACHE")"
exec 9> "$CACHE.lock"
flock 9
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
if [ -n "${BUILD_UI:-}" ] && [ ! -f "$CACHE/frontend/dist/index.html" ]; then
  (cd "$CACHE" && npx -y pnpm@12.24.0 --filter aurral-frontend run build > build.log 2>&1) || { tail -20 "$CACHE/build.log"; exit 1; }
fi
if [ -n "${STUB_PREVIEWS:-}" ]; then
  STUB="$CACHE-stub"
  if [ ! -f "$STUB/.ready" ] || { [ -n "${BUILD_UI:-}" ] && [ ! -f "$STUB/frontend/dist/index.html" ]; }; then
    rm -rf "$STUB"
    cp -al "$CACHE" "$STUB" # liens durs : presque aucune place en plus
  fi
  # Supprimer d'abord : écrire à travers le lien changerait aussi la première copie
  rm -f "$STUB/backend/services/previewStream.ts"
  cp "$REPO/test/stub-preview.ts" "$STUB/backend/services/previewStream.ts"
  CACHE="$STUB"
fi
flock -u 9

PLUGIN="$RUN/data/plugins/aurral-dj"
rm -rf "$PLUGIN"
mkdir -p "$PLUGIN" "$RUN/library" "$RUN/downloads"
if [ -n "${PLUGIN_REF:-}" ]; then
  git -C "$REPO" archive "$PLUGIN_REF" | tar -x -C "$PLUGIN"
else
  cp -r "$REPO"/{manifest.json,index.js,lib} "$PLUGIN/"
fi
if [ -n "${PREPARE:-}" ]; then (cd "$REPO" && $PREPARE "$RUN/data"); fi
cd "$CACHE"
NODE_USE_ENV_PROXY=1 NO_PROXY=127.0.0.1,localhost NODE_ENV=production AURRAL_HOST=127.0.0.1 PORT="$PORT" \
  AURRAL_DATA_DIR="$RUN/data" AURRAL_DB_PATH="$RUN/data/aurral.db" \
  LIBRARY_FOLDER="$RUN/library" DOWNLOAD_FOLDER="$RUN/downloads" \
  node backend/server.ts > "$RUN/server.log" 2>&1 &
PID=$!
cd "$REPO"
if [ -n "${DRIVER:-}" ]; then
  $DRIVER "$PORT" "$RUN/data" || { grep -A5 "plugin" "$RUN/server.log" | tail -30; exit 1; }
else
  python3 "$REPO/test/aurral.py" "$PORT" "$RUN/data" "$HISTORY" || { grep -A5 aurral-dj "$RUN/server.log" | tail -30; exit 1; }
fi
