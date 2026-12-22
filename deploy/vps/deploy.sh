#!/usr/bin/env bash
# Holt einen bestimmten Stand und startet ihn. Läuft auf dem Server.
#
#   /opt/initiative/deploy.sh <git-sha>
#
# Der Stand wird als feste Kennung gesetzt, nicht als `live`: Nur so ist
# nachvollziehbar, was läuft, und nur so lässt sich zurückrollen.
set -euo pipefail

ZIEL="${1:?Aufruf: deploy.sh <git-sha>}"
cd /opt/initiative

if grep -q '^IMAGE_TAG=' .env; then
	sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=${ZIEL}/" .env
else
	printf 'IMAGE_TAG=%s\n' "${ZIEL}" >>.env
fi

docker compose pull
docker compose up -d --remove-orphans

# Alte Abbilder wegräumen. `docker image prune` ohne -a erfasst nur namenlose
# Abbilder – die alten Fassungen tragen aber ihren Git-Tag und blieben so
# für immer liegen (bei jedem Deploy einige hundert MB). Darum je Abbild die
# drei neuesten behalten (zum Zurückrollen), den Rest löschen. Was gerade
# läuft, lehnt `docker image rm` ohne -f ohnehin ab.
for abbild in ghcr.io/compufan/initiative-api ghcr.io/compufan/initiative-web; do
	docker image ls "$abbild" --format '{{.ID}}' | awk '!gesehen[$0]++' | tail -n +4 |
		xargs -r docker image rm >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null
docker builder prune -f >/dev/null 2>&1 || true

echo "Läuft jetzt: ${ZIEL}"
