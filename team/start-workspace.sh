#!/usr/bin/env bash
set -euo pipefail
export MATOS_TEAM_WORKSPACE=1 HOME=/home/node/state MATOS_STATE_DIR=/home/node/state/matos
export MATOS_WEB_PORT=17464 MATOS_DAEMON_PORT=17463
export OD_DEFAULT_PROJECT_LOCATION="$HOME/projects" OD_DEFAULT_PROJECT_LOCATION_NAME="MatOS"
umask 077
export TMPDIR="$HOME/tmp" MATOS_TMP_DIR="$HOME/tmp"
mkdir -p "$TMPDIR" "$HOME/projects"
env -u MATOS_RELAY_TOKEN bash scripts/matos-web.sh start
exec node team/relay.mjs
