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
# läuft, lehnt `docker image rm` ohne -f ohnehin ab. Der Übersetzer (Profil
# `uebersetzen`) trägt denselben Tag und ist das grösste der drei Abbilder.
# Der Besitzer kommt wie in docker-compose.yml aus der .env.
BESITZER="$(sed -n 's/^GITHUB_REPOSITORY_OWNER=//p' .env | tail -n 1 | tr -d "\"' ")"
BESITZER="${BESITZER:-compufan}"
for name in initiative-api initiative-web initiative-uebersetzer initiative-inhalt; do
	abbild="ghcr.io/${BESITZER}/${name}"
	docker image ls "$abbild" --format '{{.ID}}' | awk '!gesehen[$0]++' | tail -n +4 |
		xargs -r docker image rm >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null
docker builder prune -f >/dev/null 2>&1 || true

echo "Läuft jetzt: ${ZIEL}"
