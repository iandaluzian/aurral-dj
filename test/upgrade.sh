#!/usr/bin/env bash
# Mise à jour depuis 0.3.1 puis retour : les données enregistrées doivent rester lisibles.
set -euo pipefail
cd "$(dirname "$0")/.."
export PORT="${PORT:-3057}"
RUN_DIR="$(mktemp -d)"
export RUN_DIR
trap 'rm -rf "$RUN_DIR"' EXIT
PLUGIN_REF=e2d4a67 DRIVER="python3 test/upgrade.py avant" test/aurral.sh
DRIVER="python3 test/upgrade.py nouvelle" test/aurral.sh
PLUGIN_REF=e2d4a67 DRIVER="python3 test/upgrade.py retour" test/aurral.sh
