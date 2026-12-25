# TinyASR – Herkunft und Lizenz

- Quelltext: https://github.com/dkaraush/tinyasr, Stand `39021c5372df3d311c9968583c60331e03ab097b`
- Lizenz: **GPL-3.0-or-later** (`GPL-3.0.txt`), Programm und Modelle
- `tinyasr.wasm` und `tinyasr-relaxed.wasm` stammen unverändert aus `web/`
  dieses Standes. Nachbauen: dort `web/build.sh`.
- Modelle: https://huggingface.co/TelegramMessenger/TinyASR – der Server holt
  sie von einem festen Stand und prüft jede sha256
  (`apps/api/src/modules/uebersetzen/tinyasr_katalog.json`).

**Was das heisst:** Wer die Web-App weitergibt oder ausliefert, gibt sie als
Ganzes unter den Bedingungen der GPL-3.0 weiter; ihr Quelltext muss offen
bleiben. Einzelheiten und Regeln: `docs/LIZENZEN.md`.
