#!/usr/bin/env bash
# Recreate the two Sprite services with the right env and start order. Run it INSIDE the Sprite:
#   sprite exec -s skald -- bash /home/sprite/skald/scripts/sprite-services.sh
# Add --dry-run to print the sprite-env commands without running them.
#
#  1. ollama  runs `ollama serve` with OLLAMA_KEEP_ALIVE=5m (the model unloads after 5 idle minutes, before the Sprite
#             sleeps, so it is not holding memory on wake) and OLLAMA_NUM_PARALLEL=1. The model is loaded lazily by the
#             first conversation turn; nothing loads it at boot.
#  2. skald   runs `node server.js` on 8080 and is the service the Sprite URL wakes (--http-port). It does NOT
#             --need ollama: the site must answer on a cold wake even when Ollama is down or still loading.
#             Secrets come from /home/sprite/skald/.env, which the wrapper sources at start. This script never reads,
#             prints or copies that file.
set -euo pipefail

APP_DIR="${APP_DIR:-/home/sprite/skald}"
PORT="${PORT:-8080}"
OLLAMA_URL="${OLLAMA_URL:-127.0.0.1:11434}"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1

run() { if [ "$DRY" = 1 ]; then printf '+ '; printf '%q ' "$@"; printf '\n'; else "$@"; fi; }
have() { command -v "$1" >/dev/null 2>&1; }

have sprite-env || [ "$DRY" = 1 ] || { echo "sprite-env not found: run this inside the Sprite (sprite exec -s skald -- bash ...)" >&2; exit 1; }
OLLAMA_BIN="$(command -v ollama || true)"; OLLAMA_BIN="${OLLAMA_BIN:-/usr/local/bin/ollama}"
NODE_BIN="$(command -v node || true)"; NODE_BIN="${NODE_BIN:-/usr/bin/node}"
[ "$DRY" = 1 ] || [ -x "$OLLAMA_BIN" ] || { echo "ollama binary not found at $OLLAMA_BIN" >&2; exit 1; }
[ "$DRY" = 1 ] || [ -f "$APP_DIR/server.js" ] || { echo "$APP_DIR/server.js not found: deploy the app first" >&2; exit 1; }

recreate() { # name, then the create flags. A service that exists is stopped and removed first; logs are kept.
  local name="$1"; shift
  if [ "$DRY" = 0 ] && sprite-env services get "$name" >/dev/null 2>&1; then
    sprite-env services stop "$name" >/dev/null 2>&1 || true
    sprite-env services delete "$name"
  fi
  run sprite-env services create "$name" "$@"
}

# 1. ollama first.
OLLAMA_ENV="OLLAMA_HOST=${OLLAMA_URL},OLLAMA_KEEP_ALIVE=5m,OLLAMA_NUM_PARALLEL=1"
[ -n "${OLLAMA_MODELS:-}" ] && OLLAMA_ENV="${OLLAMA_ENV},OLLAMA_MODELS=${OLLAMA_MODELS}" # keep a custom model directory if you use one
recreate ollama --cmd "$OLLAMA_BIN" --args "serve" --env "$OLLAMA_ENV"

# 2. skald, independent of ollama (no --needs). --http-port makes the Sprite URL start it on the first request.
#    The wrapper loads .env without echoing it. Note: --args is comma-separated, so the script below has no commas.
START="cd ${APP_DIR} && set -a && { [ ! -f .env ] || . ./.env; } && set +a && exec ${NODE_BIN} server.js"
recreate skald --cmd bash --args "-c,${START}" --dir "$APP_DIR" --http-port "$PORT" \
  --env "PORT=${PORT},NODE_ENV=production,SKALD_LOCAL_OLLAMA=http://${OLLAMA_URL},SKALD_LOCAL_KEEP_ALIVE=5m,HERALD_URL=https://useherald.vercel.app"

[ "$DRY" = 1 ] && exit 0
echo; sprite-env services list
echo; echo "Waiting for skald on :${PORT} ..."
for i in $(seq 1 20); do
  if curl -fsS -m 2 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then echo "skald is up: $(curl -s -m 2 "http://127.0.0.1:${PORT}/healthz")"; exit 0; fi
  sleep 0.5
done
echo "skald did not answer on :${PORT}; see: sprite-env services get skald ; tail -n 40 /.sprite/logs/services/skald.log" >&2
exit 1
