#!/bin/sh
# Baut die Klingel-App und legt sie dorthin, wo die API sie einbindet.
#   ./bauen.sh          bauen, prüfen, ablegen (braucht ANDROID_HOME und Gradle 8.14)
#   ./bauen.sh pruefen  passt die abgelegte App noch zum Quelltext?
set -eu
cd "$(dirname "$0")"
ziel=../api/klingel

summe() {
	{ find app/src/main app/build.gradle.kts app/proguard-rules.pro build.gradle.kts settings.gradle.kts -type f |
		LC_ALL=C sort | xargs sha256sum; sha256sum "$ziel/initiative-klingel.apk"; } | sha256sum | cut -d' ' -f1
}

if [ "${1:-}" = pruefen ]; then
	[ "$(summe)" = "$(cat $ziel/quelltext.sha256)" ] || {
		echo "Die abgelegte Klingel-App passt nicht zu ihrem Quelltext: versionCode erhöhen und apps/klingel/bauen.sh ausführen" >&2
		exit 1
	}
	exit 0
fi
gradle --no-daemon --max-workers=2 -q assembleRelease
cp app/build/outputs/apk/release/app-release-unsigned.apk "$ziel/initiative-klingel.apk"
summe > "$ziel/quelltext.sha256"
ls -l "$ziel"
