#!/usr/bin/env bash
# Isolated Linux Docker test only; original test volume retained for diagnosis.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$(pwd)"
suffix="$(date +%s)-$$"
container="surstor-private-test-$suffix"
volume="surstor-private-test-$suffix"
key="$(openssl rand -base64 32)"
cleanup() { docker stop --time 90 "$container" >/dev/null 2>&1 || true; docker rm "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
python3 -B -m unittest discover -s portal/encrypted/container -p 'test_prices.py'
docker build --build-arg APP_VERSION="${GITHUB_SHA:-$(git rev-parse HEAD)}" -f Dockerfile -t surstor-private-dashboard:pilot .
docker build --target frontend -f Dockerfile -t surstor-private-dashboard-tests:pilot .
docker volume create "$volume" >/dev/null
# Docker local named volumes lack Softa's fsGroup. Initialize this NEW test volume only.
docker run --rm --network none -v "$volume:/data" alpine:3.22 sh -ec 'chown 10001:10001 /data; chmod 700 /data'
docker run -d --name "$container" --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,exec,nosuid,size=256m --memory 3g -p 127.0.0.1:18081:8080 \
  -v "$volume:/data" -e "SURSTOR_MASTER_KEY_B64=$key" \
  -e SURSTOR_OAUTH_CLIENT_ID=surstor-chatgpt-test \
  -e SURSTOR_OAUTH_CLIENT_SECRET=synthetic-only-oauth-secret-00000000000000 \
  -e SURSTOR_OAUTH_REDIRECT_URIS=https://chatgpt.com/connector/oauth/surstor-test \
  -e SURSTOR_PUBLIC_ORIGIN=http://127.0.0.1:18081 surstor-private-dashboard:pilot >/dev/null
unset key
wait_for_gateway() {
for attempt in $(seq 1 90); do
  if curl --fail --silent http://127.0.0.1:18081/healthz >/dev/null; then break; fi
  sleep 2
done
curl --fail --silent http://127.0.0.1:18081/healthz >/dev/null
}
wait_for_gateway
curl -fsS http://127.0.0.1:18081/vault/version.txt | grep -Fx "${GITHUB_SHA:-$(git rev-parse HEAD)}"
curl -fsS http://127.0.0.1:18081/prices.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["versions"][-1]["rates"]'
mkdir -p "$root/.cache/private-dashboard-review"
docker run --rm --network host --ipc=host \
  --mount "type=bind,src=$root/.cache/private-dashboard-review,dst=/tmp/review" \
  -w /work/portal/encrypted surstor-private-dashboard-tests:pilot npm run test:vault
export SYNTHETIC_ID="$(openssl rand -hex 16)"
docker run --rm --network host -e SYNTHETIC_ID --mount "type=bind,src=$root/usage-bridge,dst=/source,readonly" \
  python:3.13-slim sh -ec 'cp -R /source /tmp/usage; cd /tmp/usage; pip install --quiet .; python -m unittest discover -s tests; python tests/vault_integration.py'
# Check an independent browser can decrypt the reporter record after a clean restart.
docker restart --time 90 "$container" >/dev/null
wait_for_gateway
docker run --rm --network host --ipc=host -e SYNTHETIC_ID \
  -w /work/portal/encrypted surstor-private-dashboard-tests:pilot \
  ./../../node_modules/.bin/playwright test tests/restart.spec.ts
printf 'PASS: encrypted dashboard browser and Python reporter; isolated volume %s retained.\n' "$volume"
