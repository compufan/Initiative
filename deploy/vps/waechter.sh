#!/usr/bin/env bash
# Der Wächter: Antwortet der Server noch? Alle fünf Minuten per systemd-Timer.
#
# „Server antwortet nicht“ kann die App selbst nicht melden – wenn sie hängt,
# meldet sie gar nichts mehr. Dieses Skript läuft deshalb AUSSERHALB der
# Container auf dem Host, fragt https://$DOMAIN/healthz ab und schaut nach, ob
# alle Container laufen. Klappt das zweimal hintereinander nicht (ein Deploy
# oder Neustart dauert keine zehn Minuten), geht eine Mail an ALARM_EMPFAENGER
# – direkt über die HTTP-Schnittstelle von Brevo mit BREVO_API_KEY und
# MAIL_ABSENDER aus der .env, also ohne die App. Höchstens eine Mail je Stunde,
# solange es dauert; wenn es wieder geht, eine Entwarnung.
#
# Was es NICHT kann: melden, wenn der ganze Host weg ist (Stromausfall, Netz).
# Dafür zusätzlich einen kostenlosen Dienst von aussen auf /healthz schauen
# lassen (z. B. healthchecks.io, UptimeRobot) – siehe docs/UMZUG.md, F2.
#
# Einrichten (einmalig, als root):
#
#   setze ALARM_EMPFAENGER du@example.de,zweite@example.de
#   sudo tee /etc/systemd/system/initiative-waechter.service >/dev/null <<'ENDE'
#   [Service]
#   Type=oneshot
#   User=initiative
#   ExecStart=/opt/initiative/waechter.sh
#   ENDE
#   sudo tee /etc/systemd/system/initiative-waechter.timer >/dev/null <<'ENDE'
#   [Timer]
#   OnBootSec=5min
#   OnUnitActiveSec=5min
#   [Install]
#   WantedBy=timers.target
#   ENDE
#   sudo systemctl daemon-reload && sudo systemctl enable --now initiative-waechter.timer
#
# Ausprobieren ohne Mail:   ./waechter.sh --trocken
# (zeigt, was geprüft wird und welche Mail rausginge; der Zustand wird dabei
# in einer eigenen Datei geführt, der echte bleibt unberührt.)
#
# Umgebung (nur für Tests): WAECHTER_URL statt https://$DOMAIN/healthz,
# WAECHTER_ZUSTAND statt /var/tmp/initiative-waechter, WAECHTER_OHNE_DOCKER=1,
# WAECHTER_ENV (Pfad der .env), WAECHTER_SCHWELLE (Fehlschläge bis zur Mail).
set -uo pipefail

TROCKEN=0
[ "${1:-}" = "--trocken" ] && TROCKEN=1

VERZEICHNIS="$(dirname "$(readlink -f "$0")")"
ENV_DATEI="${WAECHTER_ENV:-$VERZEICHNIS/.env}"
if [ -r "$ENV_DATEI" ]; then
	set -a
	# shellcheck disable=SC1090
	. "$ENV_DATEI"
	set +a
fi

URL="${WAECHTER_URL:-https://${DOMAIN:-localhost}/healthz}"
ZUSTAND_DIR="${WAECHTER_ZUSTAND:-/var/tmp/initiative-waechter}"
# Die Probe von Hand führt ihren Zustand ausserhalb des echten Ordners: Wer
# sie mit sudo (als root) startet, legte sonst /var/tmp/initiative-waechter
# als root an – und der Timer (User=initiative) könnte danach nie mehr
# mitzählen, also auch nie alarmieren.
[ "$TROCKEN" = 1 ] && [ -z "${WAECHTER_ZUSTAND:-}" ] &&
	ZUSTAND_DIR="${TMPDIR:-/tmp}/initiative-waechter-trocken-$(id -u)"
SCHWELLE="${WAECHTER_SCHWELLE:-2}"
mkdir -p "$ZUSTAND_DIR"
ZUSTAND="$ZUSTAND_DIR/zustand"

# Zustand: Fehlschläge in Folge, Zeit der letzten Alarm-Mail (0 = keine).
FEHLSCHLAEGE=0
ALARM_AT=0
if [ -r "$ZUSTAND" ]; then
	read -r FEHLSCHLAEGE ALARM_AT <"$ZUSTAND" || true
fi
case "$FEHLSCHLAEGE" in '' | *[!0-9]*) FEHLSCHLAEGE=0 ;; esac
case "$ALARM_AT" in '' | *[!0-9]*) ALARM_AT=0 ;; esac
JETZT="$(date +%s)"

# --- Prüfen --------------------------------------------------------------
PROBLEME=""
antwort="$(curl -sS -m 15 "$URL" 2>&1)"
code=$?
if [ "$code" -ne 0 ]; then
	PROBLEME="${PROBLEME}- ${URL} antwortet nicht (curl: $(printf '%s' "$antwort" | head -c 200))
"
elif ! grep -q '"status":"ok"' <<<"$antwort"; then
	PROBLEME="${PROBLEME}- ${URL} meldet einen Fehler: $(printf '%s' "$antwort" | head -c 300)
"
fi

if [ "${WAECHTER_OHNE_DOCKER:-0}" != 1 ] && command -v docker >/dev/null 2>&1; then
	if ! zeilen="$(cd "$VERZEICHNIS" && docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' 2>&1)"; then
		PROBLEME="${PROBLEME}- docker compose ps scheitert: $(printf '%s' "$zeilen" | head -c 200)
"
	else
		while read -r dienst zustand gesundheit; do
			[ -z "$dienst" ] && continue
			if [ "$zustand" != "running" ]; then
				PROBLEME="${PROBLEME}- Container ${dienst}: ${zustand}
"
			elif [ "${gesundheit:-}" = "unhealthy" ]; then
				PROBLEME="${PROBLEME}- Container ${dienst}: unhealthy
"
			fi
		done <<<"$zeilen"
	fi
fi

# --- Mail ------------------------------------------------------------------
json_text() { # stdin → JSON-String (ohne python/jq)
	sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/ /g' | awk 'BEGIN{ORS="\\n"} {print}'
}

senden() { # $1 Betreff, $2 Text
	if [ "$TROCKEN" = 1 ]; then
		printf 'TROCKEN: würde senden an %s\nBetreff: %s\n%s\n' "${ALARM_EMPFAENGER:-<leer>}" "$1" "$2"
		return 0
	fi
	if [ -z "${ALARM_EMPFAENGER:-}" ] || [ -z "${BREVO_API_KEY:-}" ] || [ -z "${MAIL_ABSENDER:-}" ]; then
		echo "Keine Mail: ALARM_EMPFAENGER, BREVO_API_KEY oder MAIL_ABSENDER fehlt in der .env" >&2
		return 1
	fi
	local an="" adresse
	IFS=',' read -ra liste <<<"$ALARM_EMPFAENGER"
	for adresse in "${liste[@]}"; do
		adresse="$(printf '%s' "$adresse" | tr -d ' "')"
		[ -z "$adresse" ] && continue
		an="${an:+$an,}{\"email\":\"$adresse\"}"
	done
	[ -z "$an" ] && return 1
	local betreff text
	betreff="$(printf '%s' "$1" | json_text)"
	text="$(printf '%s' "$2" | json_text)"
	curl -fsS -m 20 -X POST https://api.brevo.com/v3/smtp/email \
		-H "api-key: ${BREVO_API_KEY}" -H 'Content-Type: application/json' \
		--data "{\"sender\":{\"email\":\"${MAIL_ABSENDER}\",\"name\":\"${MAIL_ABSENDER_NAME:-Initiative} Wächter\"},\"to\":[${an}],\"subject\":\"${betreff}\",\"textContent\":\"${text}\"}" >/dev/null
}

RECHNER="$(hostname)"
if [ -n "$PROBLEME" ]; then
	FEHLSCHLAEGE=$((FEHLSCHLAEGE + 1))
	echo "Problem (${FEHLSCHLAEGE}. Prüfung in Folge):"
	printf '%s' "$PROBLEME"
	if [ "$FEHLSCHLAEGE" -ge "$SCHWELLE" ] && [ $((JETZT - ALARM_AT)) -ge 3600 ]; then
		if senden "[Initiative] Server antwortet nicht (${DOMAIN:-$RECHNER})" \
			"Der Wächter auf ${RECHNER} hat seit ${FEHLSCHLAEGE} Prüfungen (je 5 Minuten) Probleme:

${PROBLEME}
Nachsehen: cd /opt/initiative && docker compose ps && docker compose logs --since 30m api

Solange es dauert, kommt höchstens eine Mail pro Stunde; wenn es wieder geht, eine Entwarnung."; then
			ALARM_AT="$JETZT"
		fi
	fi
else
	if [ "$ALARM_AT" -gt 0 ]; then
		senden "[Initiative] Entwarnung: Server antwortet wieder (${DOMAIN:-$RECHNER})" \
			"Der Wächter auf ${RECHNER} meldet: ${URL} antwortet wieder, alle Container laufen." || true
	fi
	[ "$TROCKEN" = 1 ] && echo "OK: ${URL} antwortet, Container laufen."
	FEHLSCHLAEGE=0
	ALARM_AT=0
fi

# Ohne gespeicherten Zustand zählt jeder Lauf wieder ab 1 und erreicht die
# Schwelle nie – das gehört laut ins Journal.
if ! printf '%s %s\n' "$FEHLSCHLAEGE" "$ALARM_AT" 2>/dev/null >"$ZUSTAND"; then
	echo "Zustand nicht schreibbar: $ZUSTAND (gehört der Ordner $(id -un)?) – so kommt nie ein Alarm." >&2
	exit 1
fi
exit 0
