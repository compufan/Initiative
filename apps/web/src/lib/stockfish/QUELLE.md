# Stockfish – Herkunft und Lizenz

- Stockfish.js 19.0.2 (Nathan Rugg, Chess.com): https://github.com/nmrugg/stockfish.js/tree/v19.0.2
- Schachprogramm: https://github.com/official-stockfish/Stockfish (T. Romstad, M. Costalba,
  J. Kiiski, G. Linscott und viele andere); Netz von Chris Bao (sscg13)
- Lizenz: **GPL-3.0** (`../tinyasr/GPL-3.0.txt`)
- `stockfish-19-lite-single.js` und `.wasm` stammen unverändert aus dem npm-Paket
  `stockfish@19.0.2` (`bin/`). Nachbauen: dort `npm run build-single-lite`.

Eine neue Fassung braucht einen neuen Dateinamen (für `.js` und `.wasm` denselben):
Beide werden ohne Prüfsumme im Namen ausgeliefert und ein Jahr lang behalten.

Die Dateien liegen hier statt in `package.json`, weil das Paket mit allen
Fassungen gut 200 MB gross ist. Regeln zur GPL: `docs/LIZENZEN.md`.
