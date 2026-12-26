#!/usr/bin/env bash
# seeds demo experts and users into the running local stack
set -euo pipefail
cd "$(dirname "$0")"
get() { grep -m1 "^$1=" ~/.patchup/secrets.env | cut -d= -f2-; }
export ADMIN_USERNAME="$(get ADMIN_USERNAME)" ADMIN_PASSWORD="$(get ADMIN_PASSWORD)"
docker run --rm --network patchup_backend -v "$PWD":/w -w /w -e ADMIN_USERNAME -e ADMIN_PASSWORD node:22-alpine npx tsx src/seed.ts
