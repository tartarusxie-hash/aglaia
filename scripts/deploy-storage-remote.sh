#!/bin/bash
set -euo pipefail
BASE=/opt/aglaia/garage
IMAGE=aglaia-garage:v2.6.0
install -d -m 700 "$BASE/meta" "$BASE/data"
chmod 600 "$BASE/garage.env" "$BASE/garage.toml"
docker build -f "$BASE/garage.Dockerfile" -t "$IMAGE" "$BASE"
if ! docker ps -a --format '{{.Names}}' | grep -qx aglaia-storage; then
  docker run -d --name aglaia-storage --restart unless-stopped \
    --memory 256m --memory-swap 256m --cpus 0.50 \
    -p 127.0.0.1:19000:3900 \
    -v "$BASE/garage.toml:/etc/garage.toml:ro" \
    -v "$BASE/meta:/var/lib/garage/meta" \
    -v "$BASE/data:/var/lib/garage/data" \
    --env-file "$BASE/garage.env" \
    "$IMAGE" /garage server --single-node --default-bucket
fi
for i in $(seq 1 45); do
  if docker exec aglaia-storage /garage status >/tmp/aglaia-garage-status 2>/dev/null; then break; fi
  if [ "$i" = 45 ]; then docker logs --tail 60 aglaia-storage; exit 1; fi
  sleep 2
done
docker exec aglaia-storage /garage bucket set-quotas aglaia-private --max-size 2GiB --max-objects 100000
docker exec aglaia-storage /garage bucket info aglaia-private
printf '\nSTORAGE_HEALTH=ok\n'
docker ps --filter name=aglaia-storage --format '{{.Names}} | {{.Status}} | {{.Ports}}'
