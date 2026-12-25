# Klingel-App für Android

Eine kleine eigene App (MIT), die bei Anrufen klingelt, wenn die Web-App geschlossen ist: mit
Klingelton, Klingellautstärke, Vibration, bildschirmfüllend auch über dem Sperrbildschirm.
Telefoniert wird in der Web-App; „Annehmen“ öffnet sie beim Anruf.

- **Kein Google-SDK, kein Firebase-Konto, kein Play Store.** Mitteilungen kommen als
  gewöhnliches Web Push über die Google-Dienste des Telefons
  (`org.unifiedpush.android:embedded-fcm-distributor`, Apache-2.0), verschlüsselt für diese App
  und mit dem VAPID-Schlüssel des Servers. Google sieht, dass etwas kam, nicht was.
- **Nicht die Web-App.** Kein Teil der (unter der GPL-3.0 stehenden) Web-App steckt hier drin.
- **Koppeln:** Web-App → Einstellungen → „Anrufe“. Dort holt sie einen Einmal-Code und öffnet
  `initiativeklingel://koppeln?…`; die App tauscht ihn bei `POST /api/v1/klingel/koppeln` gegen
  ihr Push-Abo (`apps/api/src/modules/klingel.rs`). Abmelden in der Web-App beendet es.
- **Unterschrift:** Hier entsteht eine App ohne Unterschrift. Der Server unterschreibt sie beim
  Herunterladen mit einem Schlüssel aus seiner Datenbank (`apps/api/src/klingel_apk.rs`).

## Ändern

`versionCode` in `app/build.gradle.kts` erhöhen, dann

    ANDROID_HOME=… ./bauen.sh

Das baut und legt `apps/api/klingel/initiative-klingel.apk` samt Prüfsumme des Quelltexts
ab; beides einchecken. Der Testlauf auf GitHub führt Tests und Lint aus (`gradle testReleaseUnitTest lintRelease`) und wird rot, wenn Quelltext und App nicht
zusammenpassen.
