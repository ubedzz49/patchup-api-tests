#!/usr/bin/env bash
# runs the API suite inside the compose network (Caddy + meeting-service reachable by name)
set -euo pipefail
cd "$(dirname "$0")"
get() { grep -m1 "^$1=" ~/.patchup/secrets.env | cut -d= -f2-; }
export ADMIN_USERNAME="$(get ADMIN_USERNAME)" ADMIN_PASSWORD="$(get ADMIN_PASSWORD)" LIVEKIT_API_KEY="$(get LIVEKIT_API_KEY)" LIVEKIT_API_SECRET="$(get LIVEKIT_API_SECRET)" INTERNAL_SERVICE_TOKEN="$(get INTERNAL_SERVICE_TOKEN)"
docker run --rm --network patchup_backend -v "$PWD":/w -w /w \
  -e ADMIN_USERNAME -e ADMIN_PASSWORD -e LIVEKIT_API_KEY -e LIVEKIT_API_SECRET -e INTERNAL_SERVICE_TOKEN \
  node:22-alpine sh -c "npx tsc -p tsconfig.json --noEmit && npx vitest run ${*:-src} --testTimeout=60000 --fileParallelism=false"
