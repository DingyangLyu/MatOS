#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"
action="${1:-start}"
case "$action" in
  -h|--help|help) echo 'Usage: ./deploy.sh --multi-user [start|serve|status|stop|build]'; exit 0 ;;
  start|serve|stop|status|build) ;;
  *) echo 'Unknown command. See ./deploy.sh --multi-user --help' >&2; exit 2 ;;
esac
image="${MATOS_TEAM_IMAGE:-matos-team-workspace:local}"
if [[ "$action" == build ]]; then
  exec docker build --file team/Dockerfile --tag "$image" .
fi
if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 24 ? 1 : 0)'; then
  echo 'Team gateway requires Node.js 24 or newer.' >&2
  exit 1
fi
if [[ "$action" == start || "$action" == serve ]]; then
  command -v docker >/dev/null && docker info >/dev/null || { echo 'Docker is required for team workspaces.' >&2; exit 1; }
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    docker build --file team/Dockerfile --tag "$image" .
  fi
  if ! node team/main.mjs initialized; then
    if [[ -z "${MATOS_TEAM_ADMIN_EMAIL:-}" ]]; then
      read -r -p 'Initial admin email: ' MATOS_TEAM_ADMIN_EMAIL
    fi
    if [[ -z "${MATOS_TEAM_ADMIN_PASSWORD_FILE:-}" && -z "${MATOS_TEAM_ADMIN_PASSWORD:-}" ]]; then
      read -r -s -p 'Initial admin password (12+ characters): ' MATOS_TEAM_ADMIN_PASSWORD
      echo
    fi
    export MATOS_TEAM_ADMIN_EMAIL MATOS_TEAM_ADMIN_PASSWORD
    node team/main.mjs init
  fi
fi
unset MATOS_TEAM_ADMIN_EMAIL MATOS_TEAM_ADMIN_PASSWORD MATOS_TEAM_ADMIN_PASSWORD_FILE
exec node team/main.mjs "$action"
