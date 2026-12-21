#!/usr/bin/env bash
# Build and (re)start the stevify container on a remote Docker host over SSH.
# Settings come from deploy/deploy.env (or ./deploy.env; copy deploy/deploy.env.example).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${DEPLOY_ENV:-}"
if [ -z "$ENV_FILE" ]; then
  if [ -f deploy/deploy.env ]; then ENV_FILE=deploy/deploy.env
  elif [ -f deploy.env ]; then ENV_FILE=deploy.env
  else echo "missing deploy/deploy.env (copy deploy/deploy.env.example)" >&2; exit 1; fi
fi
# shellcheck disable=SC1090
. "./$ENV_FILE"

CONTAINER_USER="${CONTAINER_USER:-99:100}"
PORT="${PORT:-5318}"

q() { printf '%q' "$1"; }

ssh "$HOST" "mkdir -p $(q "$APP_DIR/build") $(q "$APP_DIR/reference") $(q "$APP_DIR/inbox") && chown $(q "$CONTAINER_USER") $(q "$APP_DIR") $(q "$APP_DIR/reference") $(q "$APP_DIR/inbox")"
rsync -a --delete --exclude node_modules --exclude .git --exclude .impeccable --exclude '*.env' ./ "$HOST:$APP_DIR/build/"

ssh "$HOST" "bash -s -- $(q "$APP_DIR") $(q "$PLEX_DATA") $(q "$MEDIA_DIR") $(q "$PLEX_URL") $(q "$CONTAINER_USER") $(q "$PORT") $(q "${WAIT_SAFE:-0}") $(q "${UNRAID_LABELS:-0}")" <<'REMOTE'
set -euo pipefail
APP=$1; PLEX=$2; MEDIA=$3; PLEX_URL=$4; CUSER=$5; PORT=$6; WAIT_SAFE=$7; UNRAID=$8
[ -f "$APP/stevify.env" ] || { echo "missing $APP/stevify.env (GEMINI_API_KEY=...)" >&2; exit 1; }
chown -R "$CUSER" "$APP/reference" "$APP/inbox"
docker build -q -t stevify:latest "$APP/build"
if [ "$WAIT_SAFE" = 1 ]; then
  for _ in $(seq 1 600); do
    s=$(curl -fsS "http://127.0.0.1:$PORT/api/state" || true)
    case "$s" in ""|*'"running":false'*|*'"step":"original"'*|*'"step":null'*) break;; esac
    sleep 0.5
  done
fi
EXTRA_ARGS=()
if [ "$UNRAID" = 1 ]; then
  EXTRA_ARGS+=(-l net.unraid.docker.managed=dockerman -l "net.unraid.docker.webui=http://[IP]:[PORT:$PORT]/" -l "net.unraid.docker.icon=https://raw.githubusercontent.com/anthonynichols/stevify/main/docs/img/icon.png")
fi
docker rm -f stevify >/dev/null 2>&1 || true
docker run -d --name stevify --restart unless-stopped \
  --user "$CUSER" \
  -p "$PORT:5318" \
  -e "PLEX_URL=$PLEX_URL" \
  --env-file "$APP/stevify.env" \
  -v "$APP:/data" \
  -v "$PLEX:/plex:ro" \
  -v "$MEDIA:/media" \
  "${EXTRA_ARGS[@]}" \
  stevify:latest
REMOTE
echo "deployed: $PUBLIC_URL"
