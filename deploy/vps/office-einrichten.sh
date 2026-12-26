#!/usr/bin/env bash
# Word-, Excel- und PowerPoint-Dateien in der App bearbeiten (Collabora):
# alles Nötige in einem Lauf.
#
#   cd /opt/initiative
#   sudo curl -fsSL -o office-einrichten.sh <Adresse im Repository>
#   sudo bash office-einrichten.sh
#
# Noch einmal ausführen schadet nicht: Jeder Schritt sieht erst nach, was
# schon da ist. Scheitert etwas, bleiben die alten Dateien liegen.
set -euo pipefail

ORT="${INITIATIVE_ORT:-/opt/initiative}"
QUELLE="${INITIATIVE_QUELLE:-https://raw.githubusercontent.com/compufan/Initiative/claude/initiative-pwa-messenger-4b5ms6/deploy/vps}"
REGELN="${INITIATIVE_REGELN:-/etc/ufw/after.rules}"

fehler() {
	echo
	echo "ABGEBROCHEN: $*" >&2
	exit 1
}

[ "$(id -u)" -eq 0 ] || fehler "Bitte mit sudo starten: sudo bash office-einrichten.sh"
cd "$ORT"
[ -f .env ] || fehler "In $ORT liegt keine .env."

wert() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d "\"'"; }

# Ersetzt die Zeile oder hängt sie an; Rechte und Besitzer der .env bleiben.
setzen() {
	local neu
	neu="$(mktemp)"
	grep -v "^$1=" .env >"$neu" || true
	# Ohne Zeilenende am Schluss klebte die neue Zeile an der letzten.
	[ ! -s "$neu" ] || [ -z "$(tail -c 1 "$neu")" ] || echo >>"$neu"
	printf '%s=%s\n' "$1" "$2" >>"$neu"
	cat "$neu" >.env
	rm -f "$neu"
}

DOMAIN="$(wert DOMAIN)"
[ -n "$DOMAIN" ] || fehler "DOMAIN fehlt in der .env."

echo "1/6 Platz und Arbeitsspeicher"
FREI_MB=$(df -Pm "$ORT" | awk 'NR==2 {print $4}')
RAM_MB=$(awk '/^MemAvailable/ {print int($2/1024)}' /proc/meminfo)
echo "    frei: $FREI_MB MB Platte, $RAM_MB MB Arbeitsspeicher"
[ "$FREI_MB" -ge 4000 ] || fehler "Der Editor braucht rund 2 GB, frei sein sollten 4 GB."
[ "$RAM_MB" -ge 1200 ] || fehler "Der Editor braucht bis 1,5 GB Arbeitsspeicher."

echo "2/6 Aktuelle Einstellungen holen"
NEU="$(mktemp -d)"
trap 'rm -rf "$NEU"' EXIT
STAND="$(date +%Y%m%d-%H%M%S)"
for datei in docker-compose.yml Caddyfile; do
	curl -fsSL --retry 3 -o "$NEU/$datei" "$QUELLE/$datei" || fehler "$datei liess sich nicht laden."
done
grep -q '^  office:' "$NEU/docker-compose.yml" || fehler "docker-compose.yml ist unvollständig."
grep -q ':8443 {' "$NEU/Caddyfile" || fehler "Caddyfile ist unvollständig."
docker compose --project-directory "$ORT" -f "$NEU/docker-compose.yml" --env-file .env config -q ||
	fehler "Die neue docker-compose.yml passt nicht zur .env (Meldung darüber)."
for datei in docker-compose.yml Caddyfile; do
	if ! cmp -s "$NEU/$datei" "$datei"; then
		[ ! -f "$datei" ] || cp -p "$datei" "$datei.$STAND"
		# Hineinschreiben statt ersetzen: Das Caddyfile ist als Datei in den
		# Container eingehängt, eine neue Datei sähe er erst nach dem Neuanlegen.
		cat "$NEU/$datei" >"$datei"
		echo "    $datei erneuert (alt: $datei.$STAND)"
	fi
done

echo "3/6 Firewall: Port 8443"
if command -v ufw >/dev/null 2>&1; then
	ufw allow 8443/tcp >/dev/null
fi
REGEL='-A DOCKER-USER -p tcp --dport 8443 -j RETURN'
if [ -f "$REGELN" ] && grep -q '^-A DOCKER-USER' "$REGELN" && ! grep -qF -- "$REGEL" "$REGELN"; then
	cp -p "$REGELN" "$REGELN.$STAND"
	sed -i "/^-A DOCKER-USER -p tcp --dport 443 -j RETURN\$/a $REGEL" "$REGELN"
	grep -qF -- "$REGEL" "$REGELN" || fehler "Die Regel für 8443 liess sich nicht in $REGELN eintragen."
fi
LIVE="$(iptables -S DOCKER-USER 2>/dev/null || true)"
if [[ "$LIVE" == *"-j DROP"* ]] &&
	! iptables -C DOCKER-USER -p tcp --dport 8443 -j RETURN 2>/dev/null; then
	iptables -I DOCKER-USER -p tcp --dport 8443 -j RETURN
fi

echo "4/6 Einschalten"
setzen OFFICE_URL http://office:9980
PROFILE="$(wert COMPOSE_PROFILES)"
case ",$PROFILE," in
*,office,*) ;;
*) setzen COMPOSE_PROFILES "${PROFILE:+$PROFILE,}office" ;;
esac

echo "5/6 Editor laden und starten (beim ersten Mal einige Minuten)"
# Die Umgebung ginge der .env vor.
unset COMPOSE_PROFILES OFFICE_URL
docker compose pull -q office || fehler "Der Editor liess sich nicht laden."
docker compose up -d || fehler "docker compose up ist gescheitert (Meldung darüber)."
docker compose exec -T proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 ||
	fehler "Das neue Caddyfile ist ungültig. Zurück: cp Caddyfile.$STAND Caddyfile"
docker compose restart proxy >/dev/null

echo "6/6 Prüfen"
for _ in $(seq 40); do
	ANTWORT="$(curl -fsS -m 5 --resolve "$DOMAIN:8443:127.0.0.1" "https://$DOMAIN:8443/hosting/capabilities" 2>/dev/null || true)"
	if [[ "$ANTWORT" == *convert-to* || "$ANTWORT" == *productName* ]]; then
		echo
		echo "FERTIG: Der Office-Editor läuft."
		echo "In der App eine Word-, Excel- oder PowerPoint-Datei öffnen, Bearbeiten wählen."
		exit 0
	fi
	sleep 3
done
echo
docker compose ps office proxy || true
docker compose logs --tail 15 office || true
fehler "Der Editor antwortet nach zwei Minuten nicht. Bitte die Zeilen darüber schicken."
