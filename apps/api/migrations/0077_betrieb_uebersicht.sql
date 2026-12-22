-- Verwaltung → Übersicht: was die Sicherungsskripte auf dem Host melden.
--
-- Bisher meldete `backup.sh` nur Fehlschläge (Mail an die Admins). Ab jetzt
-- meldet es auch Erfolge – erst damit lässt sich „seit 26 Stunden keine
-- Sicherung“ erkennen und in der Übersicht „letzte Sicherung vor 40 Minuten“
-- zeigen. Kein Inhalt, keine Person: nur Art, Ergebnis, ein kurzer Hinweis des
-- Skripts (Exit-Code, Zeile) und die Zeit. Nach 90 Tagen weggeräumt
-- (`services::uebersicht`).
--
-- Solange auf dem Host noch das alte Skript läuft, bleibt die Tabelle für
-- Erfolge leer: Die Übersicht sagt dann „nicht eingerichtet“, und die Warnung
-- „Sicherung fehlt“ bleibt aus (sie greift erst nach dem ersten Erfolg).

create table if not exists betrieb_ereignisse (
  id      bigserial   primary key,
  art     text        not null,
  erfolg  boolean     not null,
  hinweis text,
  at      timestamptz not null default now()
);

create index if not exists betrieb_ereignisse_art_idx
  on betrieb_ereignisse (art, erfolg, at desc);
