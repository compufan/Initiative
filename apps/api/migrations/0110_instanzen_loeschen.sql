-- Instanzen löschen und ihr Verlauf.
--
-- Wie 0109: Diese Datei läuft auch im Schema jeder weiteren Instanz und
-- trifft dort dieselben globalen Tabellen – deshalb alles voll
-- ausgeschrieben (`konten.…`) und wiederholbar.

-- Seit wann eine Instanz abgeschaltet ist: Eine Instanz mit Inhalt lässt sich
-- erst nach 30 Tagen ohne Betrieb löschen. Wer schon abgeschaltet ist, zählt
-- ab seiner letzten Änderung.
alter table konten.instanzen add column if not exists abgeschaltet_at timestamptz;
update konten.instanzen
   set abgeschaltet_at = updated_at
 where not aktiv and abgeschaltet_at is null;

-- Steht hier eine Zeit, wird die Instanz gerade gelöscht: Sie ist für niemanden
-- mehr erreichbar, und ein unterbrochenes Löschen (Neustart) macht beim
-- nächsten Start weiter.
alter table konten.instanzen add column if not exists loeschen_ab timestamptz;

-- Wer wann was an den Instanzen geändert hat – auch nach dem Löschen lesbar
-- (deshalb ohne Fremdschlüssel; Name und Kennung stehen mit drin).
create table if not exists konten.instanzen_protokoll (
  id bigserial primary key,
  instanz_id integer not null,
  slug text not null,
  name text not null,
  aktion text not null,
  von uuid,
  angaben jsonb not null default '{}',
  at timestamptz not null default now()
);

create index if not exists konten_instanzen_protokoll_at_idx
  on konten.instanzen_protokoll (at desc);

-- Ein eigenes Abzeichen je Instanz: das kleine, einfarbige Zeichen in der
-- Statusleiste neben einer Mitteilung (getrennt vom App-Symbol, so wie die
-- erste Instanz schon immer `badge-96.png` neben `icon-192.png` hat).
alter table konten.instanz_bilder drop constraint if exists instanz_bilder_art_check;
alter table konten.instanz_bilder add constraint instanz_bilder_art_check
  check (art in ('logo', 'hintergrund', 'abzeichen'));
