#!/usr/bin/env bash
# Datenbank und Dateien sichern. Stündlich per systemd-Timer.
#
# Zwei Dinge, die zusammengehören und leicht getrennt vergessen werden:
# die Datenbank UND das Upload-Verzeichnis. Bilder liegen nicht in der
# Datenbank – ein Dump allein rettet die Texte und verliert die Fotos.
#
# # Was hier verschlüsselt ist und was nicht
#
# Die **Dateien** sind es schon, bevor sie hier ankommen: Die API legt sie
# verschlüsselt ab (MEDIA_KEY, siehe storage/tresor.rs). Eine Sicherung des
# Upload-Ordners enthält also von sich aus nichts Lesbares.
#
# Der **Datenbank-Abzug** dagegen ist blanker Klartext – Nachrichten, Namen,
# Termine, alles. Genau deshalb wird er hier mit einem öffentlichen
# age-Schlüssel verschlüsselt: Der Server kann Sicherungen schreiben, aber
# keine einzige lesen. Der private Schlüssel liegt beim Betreiber und nie auf
# der Maschine.
#
# Was `ablage = 'fern'` ist (Hetzner Storage Box, KALT_TREIBER=sftp), liegt NUR
# dort. Standardmässig ist die Box die einzige Kopie – dafür die Snapshots der
# Storage Box einschalten (docs/DEPLOYMENT.md, „Sicherung und Wiederherstellung").
# Abgebrochene Übertragungen heissen dort `*.teil` und gehören nicht in eine
# Sicherung.
#
# Optional: eine zweite Kopie der Box. Ist KALT_SICHERUNG_ZIEL gesetzt (ein
# Verzeichnis oder benutzer@host:pfad, z. B. eine zweite Storage Box), läuft
# bei `--auswaerts` (täglich) und bei `--kalt` kalt-sicherung.sh: inkrementell,
# mit Aufbewahrung gelöschter Dateien, Grössenvergleich und SHA-256-Stichprobe.
# Scheitert sie, scheitert dieses Skript laut (kein Healthcheck-Ping).
#
# Der MEDIA_KEY wird bewusst NICHT mitgesichert. Er liegt in der `.env`, und
# die bleibt draussen – sonst läge der Schlüssel neben dem, was er schützt.
set -euo pipefail

cd /opt/initiative
set -a
# shellcheck disable=SC1091
. ./.env
set +a

# Ergebnis an die App melden. Fehlschlag: Die Admins bekommen eine Mail
# (gedrosselt, höchstens alle sechs Stunden je Art). Erfolg ($3 = true): nur
# vermerkt – für Verwaltung → Übersicht („letzte Sicherung vor 40 Minuten“)
# und die Warnung, wenn 26 Stunden lang keine kommt. Braucht BETRIEB_GEHEIMNIS
# und DOMAIN aus der .env; über Caddy auf diesem Host (--resolve), damit es
# auch ohne funktionierendes DNS geht. Scheitert die Meldung, bleibt es beim
# Exit-Code.
betrieb_melden() { # $1 Art (backup|auswaerts|kalt-sicherung), $2 Hinweis, $3 Erfolg (true|false)
	[ -n "${BETRIEB_GEHEIMNIS:-}" ] && [ -n "${DOMAIN:-}" ] || return 0
	local hinweis erfolg
	hinweis="$(printf '%s' "${2:-}" | tr -d '"\\' | cut -c1-200)"
	erfolg="false"
	[ "${3:-}" = "true" ] && erfolg="true"
	curl -fsS -m 15 --resolve "${DOMAIN}:443:127.0.0.1" \
		-X POST "https://${DOMAIN}/api/v1/betrieb/meldung" \
		-H "Authorization: Bearer ${BETRIEB_GEHEIMNIS}" \
		-H 'Content-Type: application/json' \
		--data "{\"art\":\"$1\",\"hinweis\":\"${hinweis}\",\"erfolg\":${erfolg}}" >/dev/null 2>&1 || true
}

# Welche Sicherung gerade läuft – für die Meldung bei einem Fehler.
ART=backup
[ "${1:-}" = "--auswaerts" ] && ART=auswaerts
trap 'betrieb_melden "$ART" "Exit $? in Zeile $LINENO"' ERR

ZIEL=/var/backups/initiative
mkdir -p "$ZIEL"
# Auch der Ordner selbst geht niemanden etwas an.
chmod 700 "$ZIEL"

STEMPEL="$(date +%FT%H)"

# -Fc: eigenes Format, komprimiert, erlaubt selektives Zurückspielen.
#
# Die Pipe ist Absicht: Ohne sie läge der Klartext zwischendurch auf der
# Platte, und genau der soll dort nie stehen – auch nicht für zwei Sekunden,
# auch nicht in einem Block, den `rm` freigibt, aber nicht überschreibt.
# Erst unter einem Zwischennamen, dann umbenannt: Bricht pg_dump mittendrin
# ab, bliebe sonst unter dem richtigen Namen ein halber Abzug liegen, der
# wie eine Sicherung aussieht und sich erst beim Zurückspielen als Rest
# entpuppt.
ZWISCHEN="$ZIEL/.db-$STEMPEL.unfertig"
trap 'rm -f "$ZWISCHEN"' EXIT
if [ -n "${BACKUP_PUBKEY:-}" ]; then
	if ! command -v age >/dev/null 2>&1; then
		echo "age ist nicht installiert, BACKUP_PUBKEY ist aber gesetzt." >&2
		echo "Entweder installieren (apt install age) oder BACKUP_PUBKEY leeren." >&2
		echo "Ein stiller Klartext-Abzug wäre das Gegenteil dessen, was gemeint war." >&2
		exit 1
	fi
	docker compose exec -T postgres \
		pg_dump -Fc -U "${POSTGRES_USER:-initiative}" "${POSTGRES_DB:-initiative}" |
		age -r "$BACKUP_PUBKEY" -o "$ZWISCHEN"
	chmod 600 "$ZWISCHEN"
	mv -f "$ZWISCHEN" "$ZIEL/db-$STEMPEL.dump.age"
else
	echo "Hinweis: Der Abzug liegt UNVERSCHLÜSSELT auf diesem Server (BACKUP_PUBKEY ist leer)." >&2
	(umask 077 && docker compose exec -T postgres \
		pg_dump -Fc -U "${POSTGRES_USER:-initiative}" "${POSTGRES_DB:-initiative}" \
		>"$ZWISCHEN")
	chmod 600 "$ZWISCHEN"
	mv -f "$ZWISCHEN" "$ZIEL/db-$STEMPEL.dump"
fi

# Nur die letzten 48 Stunden lokal – der Rest liegt ausser Haus.
find "$ZIEL" -name 'db-*.dump' -mmin +2880 -delete
find "$ZIEL" -name 'db-*.dump.age' -mmin +2880 -delete
# Reste eines hart abgebrochenen Laufs (SIGKILL, Stromausfall).
find "$ZIEL" -name '.db-*.unfertig' -mmin +120 -delete

# Einmal am Tag zusätzlich verschlüsselt ausser Haus. restic verschlüsselt von
# sich aus; das Passwort steht in RESTIC_PASSWORD_FILE. Dass die Abzüge dann
# doppelt verschlüsselt sind, ist kein Versehen: Die beiden Schichten schützen
# zwei verschiedene Orte – die Platte hier und das Ziel dort.
if [ "${1:-}" = "--auswaerts" ] && [ -n "${RESTIC_REPOSITORY:-}" ]; then
	# Ohne `.teile`: Dort liegen halbfertige Uploads in Stücken – dünn
	# besetzte Dateien von bis zu Gigabytes, die beim Lesen voll ausgerollt
	# würden und nach einem Tag ohnehin weggeräumt sind. Ohne
	# `.uebersetzen-geraet`: Mozillas Sprachmodelle (bis 3,4 GB), jederzeit
	# neu ladbar und per sha256 geprüft – nichts, was eine Sicherung braucht.
	restic backup --exclude '.teile' --exclude '.uebersetzen-geraet' "$ZIEL" "${UPLOADS_DIR:-/var/lib/docker/volumes/initiative_uploads/_data}"
	restic forget --keep-hourly 24 --keep-daily 7 --keep-weekly 5 --keep-monthly 12 --prune
fi

# Datenbank (und bei --auswaerts die Kopie ausser Haus) sind durch. Ohne
# RESTIC_REPOSITORY ging nichts ausser Haus – dann kein „täglich ausser Haus
# gelungen“ in der Übersicht, nur die Datenbank.
if [ "$ART" = auswaerts ] && [ -z "${RESTIC_REPOSITORY:-}" ]; then
	betrieb_melden backup "" true
else
	betrieb_melden "$ART" "" true
fi

# Die zweite Kopie der Kaltablage. Läuft NACH Datenbank und Uploads: Ein
# Fehler dort darf die wichtigeren Sicherungen nicht verhindern, soll aber
# laut sein (set -e: kein Healthcheck-Ping, Exit-Code ungleich 0).
if [ -n "${KALT_SICHERUNG_ZIEL:-}" ] && { [ "${1:-}" = "--kalt" ] || [ "${1:-}" = "--auswaerts" ]; }; then
	# Meldet einen Fehler selbst; dieselbe Art hier hält die Drossel dicht.
	ART=kalt-sicherung
	"$(dirname "$(readlink -f "$0")")/kalt-sicherung.sh"
	betrieb_melden kalt-sicherung "" true
fi

# Erst nach dem Erfolg melden. Ein Dienst, der nur bei Erfolg angepingt wird,
# schlägt Alarm, wenn nichts kommt – ein Skript, das still scheitert, nicht.
if [ -n "${HEALTHCHECK_URL:-}" ]; then
	curl -fsS -m 10 "$HEALTHCHECK_URL" >/dev/null || true
fi
