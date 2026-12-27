#!/usr/bin/env bash
# Mise à jour depuis 0.3.1 (ou FROM=commit) puis retour : les données enregistrées doivent rester lisibles.
set -euo pipefail
cd "$(dirname "$0")/.."
export PORT="${PORT:-3057}"
FROM="${FROM:-e2d4a67}"
OLD_VERSION="$(git show "$FROM:manifest.json" | python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])')"
export OLD_VERSION
RUN_DIR="$(mktemp -d)"
export RUN_DIR
trap 'rm -rf "$RUN_DIR"' EXIT
PLUGIN_REF="$FROM" DRIVER="python3 test/upgrade.py avant" test/aurral.sh
DRIVER="python3 test/upgrade.py nouvelle" test/aurral.sh
PLUGIN_REF="$FROM" DRIVER="python3 test/upgrade.py retour" test/aurral.sh
