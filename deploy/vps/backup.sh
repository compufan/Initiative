#!/usr/bin/env bash
# Datenbank und Dateien sichern. Stündlich per Cron oder systemd-Timer; mit
# `--auswaerts` zusätzlich verschlüsselt ausser Haus, `--liste` zeigt sie.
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
# Der MEDIA_KEY liegt in der `.env` und kommt nur in die verschlüsselte
# Sicherung ausser Haus (restic) – nie in den Ordner der lokalen Abzüge.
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

# Die Zyklen, in denen Sicherungen ausser Haus stehen bleiben: stündlich einen
# Tag lang, täglich eine Woche, wöchentlich fünf Wochen, monatlich ein Jahr.
ZYKLEN=(
	--keep-hourly "${SICHERUNG_STUENDLICH:-24}"
	--keep-daily "${SICHERUNG_TAEGLICH:-7}"
	--keep-weekly "${SICHERUNG_WOECHENTLICH:-5}"
	--keep-monthly "${SICHERUNG_MONATLICH:-12}"
)

# restic, bei einer Storage Box mit Port, Schlüssel und festgehaltenem
# Fingerabdruck (von sicherung-einrichten.sh nach geheim/known_hosts gelegt).
restic_rufen() {
	export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-/opt/initiative/restic-passwort}"
	local schluessel="${RESTIC_SSH_SCHLUESSEL:-/opt/initiative/geheim/storagebox_key}"
	local bekannt=/opt/initiative/geheim/known_hosts
	if [[ "$RESTIC_REPOSITORY" == "sftp://${KALT_SFTP_BENUTZER:-?}@${KALT_SFTP_WIRT:-?}:"* ]] && [ -f "$bekannt" ]; then
		restic -o "sftp.command=ssh -p ${KALT_SFTP_HAFEN:-23} -i $schluessel -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$bekannt -o ServerAliveInterval=30 -o ConnectTimeout=20 ${KALT_SFTP_BENUTZER}@${KALT_SFTP_WIRT} -s sftp" "$@"
	else
		restic "$@"
	fi
}

# `backup.sh --liste`: welche Sicherungen ausser Haus liegen und zu welchem
# Zyklus sie gehören (Spalte „Reasons“: hourly/daily/weekly/monthly).
if [ "${1:-}" = "--liste" ]; then
	trap - ERR
	[ -n "${RESTIC_REPOSITORY:-}" ] || { echo "RESTIC_REPOSITORY ist leer – nichts ausser Haus." >&2; exit 1; }
	restic_rufen forget --dry-run --host initiative --group-by host "${ZYKLEN[@]}"
	exit 0
fi

# Nie zwei Läufe gleichzeitig (der erste nach dem Einrichten kann dauern).
exec 9>/run/initiative-backup.lock
flock -n 9 || { echo "Eine Sicherung läuft schon." >&2; exit 0; }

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

# Verschlüsselt ausser Haus – mit restic, etwa auf die Hetzner Storage Box
# (`sicherung-einrichten.sh` stellt alles ein). Das Passwort steht in
# RESTIC_PASSWORD_FILE; ohne es ist auf der Box nichts lesbar.
#
# Mit dabei sind die `.env` und die Schlüsseldatei der Box: restic
# verschlüsselt sie, und so genügt zur Wiederherstellung EIN Geheimnis – das
# restic-Passwort, das der Betreiber ausserhalb des Servers aufbewahrt.
if [ "${1:-}" = "--auswaerts" ] && [ -n "${RESTIC_REPOSITORY:-}" ]; then
	# Sperren eines hart abgebrochenen Laufs (nur die verwaisten).
	restic_rufen unlock >/dev/null
	# Ohne `.teile`: Dort liegen halbfertige Uploads in Stücken – dünn
	# besetzte Dateien von bis zu Gigabytes, die beim Lesen voll ausgerollt
	# würden und nach einem Tag ohnehin weggeräumt sind. Ohne
	# `.uebersetzen-geraet`: Mozillas Sprachmodelle (bis 3,4 GB), jederzeit
	# neu ladbar und per sha256 geprüft – nichts, was eine Sicherung braucht.
	WAS=("$ZIEL" /opt/initiative/.env)
	[ -d /opt/initiative/geheim ] && WAS+=(/opt/initiative/geheim)
	# Fehlt der Ordner, meldete restic nur „Exit 3“ – die Bilder fehlten dann
	# still in jeder Sicherung.
	UPLOADS="${UPLOADS_DIR:-/var/lib/docker/volumes/initiative_uploads/_data}"
	if [ ! -d "$UPLOADS" ]; then
		echo "Upload-Verzeichnis $UPLOADS fehlt – UPLOADS_DIR in der .env setzen." >&2
		betrieb_melden auswaerts "Upload-Verzeichnis fehlt"
		exit 1
	fi
	STATUS=0
	restic_rufen backup --quiet --host initiative --tag initiative \
		--exclude '.teile' --exclude '.uebersetzen-geraet' \
		--exclude "$RESTIC_PASSWORD_FILE" \
		"${WAS[@]}" "$UPLOADS" || STATUS=$?
	# 3: Einzelne Dateien verschwanden während des Lesens (gelöscht oder gerade
	# auf die Box ausgelagert). Der Stand ist trotzdem gesichert.
	if [ "$STATUS" -eq 3 ]; then
		echo "Hinweis: Einzelne Dateien änderten sich während der Sicherung." >&2
	elif [ "$STATUS" -ne 0 ]; then
		betrieb_melden auswaerts "restic backup: Exit $STATUS"
		exit "$STATUS"
	fi
	restic_rufen forget --quiet --host initiative --group-by host "${ZYKLEN[@]}"
	# Platz freigeben und prüfen kostet Lesezugriffe: nachts bzw. sonntags.
	if [ "$(date +%H)" = "03" ]; then
		restic_rufen prune --quiet
		[ "$(date +%u)" = "7" ] && restic_rufen check --quiet --read-data-subset=5%
	fi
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
