#!/usr/bin/env bash
# Die Sicherung auf die Hetzner Storage Box einrichten – einmal ausführen:
#
#   sudo ./sicherung-einrichten.sh
#
# Danach läuft jede Stunde von selbst `backup.sh --auswaerts`: Datenbank,
# Uploads, `.env` und Schlüsseldatei gehen mit restic verschlüsselt in den
# Ordner `sicherung` der Box. Stehen bleiben 24 stündliche, 7 tägliche,
# 5 wöchentliche und 12 monatliche Stände.
#
# Noch einmal ausführen schadet nicht: Passwort und Bestand bleiben.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Bitte mit sudo ausführen." >&2; exit 1; }
cd /opt/initiative
set -a
# shellcheck disable=SC1091
. ./.env
set +a

for name in KALT_SFTP_WIRT KALT_SFTP_BENUTZER KALT_SFTP_FINGERABDRUCK; do
	[ -n "${!name:-}" ] || { echo "$name fehlt in der .env – erst die Storage Box einrichten." >&2; exit 1; }
done
HAFEN="${KALT_SFTP_HAFEN:-23}"
SCHLUESSEL=/opt/initiative/geheim/storagebox_key
BEKANNT=/opt/initiative/geheim/known_hosts
PASSWORT=/opt/initiative/restic-passwort
[ -f "$SCHLUESSEL" ] || { echo "$SCHLUESSEL fehlt." >&2; exit 1; }

echo "1/6 Programme"
FEHLT=()
for paar in restic:restic crontab:cron flock:util-linux; do
	command -v "${paar%%:*}" >/dev/null 2>&1 || FEHLT+=("${paar##*:}")
done
if [ "${#FEHLT[@]}" -gt 0 ]; then
	apt-get update -qq
	DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${FEHLT[@]}" >/dev/null
fi

echo "2/6 Echtheit der Storage Box"
# Nur den Schlüssel annehmen, dessen Fingerabdruck schon in der .env steht.
NEU="$(mktemp)"
trap 'rm -f "$NEU"' EXIT
ssh-keyscan -T 15 -p "$HAFEN" -t ed25519,rsa,ecdsa "$KALT_SFTP_WIRT" 2>/dev/null |
	while read -r zeile; do
		if [[ "$(printf '%s\n' "$zeile" | ssh-keygen -lf - 2>/dev/null)" == *" $KALT_SFTP_FINGERABDRUCK "* ]]; then
			printf '%s\n' "$zeile"
		fi
	done >"$NEU"
[ -s "$NEU" ] || { echo "Der Fingerabdruck der Box passt nicht zu KALT_SFTP_FINGERABDRUCK." >&2; exit 1; }
install -m 644 "$NEU" "$BEKANNT"

echo "3/6 Passwort"
if [ ! -s "$PASSWORT" ]; then
	(umask 077 && openssl rand -hex 24 >"$PASSWORT")
fi
chmod 600 "$PASSWORT"

echo "4/6 Einstellungen"
setzen() {
	if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >>.env; fi
}
export RESTIC_REPOSITORY="sftp://${KALT_SFTP_BENUTZER}@${KALT_SFTP_WIRT}:${HAFEN}/sicherung"
export RESTIC_PASSWORD_FILE="$PASSWORT"
BEFEHL="sftp.command=ssh -p $HAFEN -i $SCHLUESSEL -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$BEKANNT -o ConnectTimeout=20 ${KALT_SFTP_BENUTZER}@${KALT_SFTP_WIRT} -s sftp"
if ! MELDUNG="$(restic -o "$BEFEHL" cat config 2>&1)"; then
	# Nur anlegen, wo noch nichts ist. Ein falsches Passwort zu einem Bestand
	# lehnt `init` selbst ab, statt ihn zu überschreiben.
	restic -o "$BEFEHL" init || { echo "$MELDUNG" >&2; exit 1; }
fi
setzen RESTIC_REPOSITORY "$RESTIC_REPOSITORY"
setzen RESTIC_PASSWORD_FILE "$PASSWORT"

echo "5/6 Zeitplan (jede Stunde, Minute 17)"
if systemctl is-enabled initiative-backup.timer >/dev/null 2>&1; then
	systemctl disable --now initiative-backup.timer >/dev/null 2>&1 || true
fi
{
	crontab -l 2>/dev/null | grep -v '/opt/initiative/backup.sh' || true
	echo '17 * * * * /opt/initiative/backup.sh --auswaerts >>/var/log/initiative-backup.log 2>&1'
} | crontab -

echo "6/6 Erste Sicherung (kann einige Minuten dauern)"
./backup.sh --auswaerts
./backup.sh --liste

echo
echo "Fertig. WICHTIG: Schreib dieses Passwort ab und bewahre es NICHT auf dem"
echo "Server auf. Ohne es ist die Sicherung nach einem Totalausfall wertlos:"
echo
cat "$PASSWORT"
