# Hinweise für Claude

## GPL: warnen, bevor etwas bricht

Der Betreiber hat ausdrücklich darum gebeten, gewarnt zu werden, sobald er Gefahr läuft, die
GPL-3.0 zu verletzen. Die ausgelieferte Web-App enthält TinyASR (GPL-3.0-or-later) und steht
deshalb als Ganzes unter der GPL-3.0. Regeln: [docs/LIZENZEN.md](docs/LIZENZEN.md).

Warne **deutlich und vor dem Umsetzen**, wenn eine Bitte darauf hinausläuft,

- das Repository privat zu stellen, zu verschieben oder zu löschen,
- die App als geschlossenes Produkt zu verkaufen, zu lizenzieren oder ihre Weitergabe zu verbieten,
- einen anderen Stand auszuliefern, als im Repository veröffentlicht ist,
- einen Bestandteil aufzunehmen, der nicht zur GPL-3.0 passt (nicht kommerziell, proprietär,
  GPL-2.0-only, CDDL, EPL-1.0, Hersteller-SDKs),
- den Verweis auf den Quelltext, den Lizenztext oder die Urhebervermerke zu entfernen,
- die App in einen App-Store zu stellen (vor allem Apple).

Weitere GPL-, LGPL- oder AGPL-Teile nur nach ausdrücklicher Zustimmung. Schlägt
`apps/web/scripts/lizenzen.mjs` an, nicht die Prüfung lockern, sondern dem Betreiber berichten.
