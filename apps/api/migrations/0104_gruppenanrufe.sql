-- Gruppenanrufe (Video/Sprache) über einen LiveKit-Medienserver.
--
-- Bild und Ton laufen über LiveKit (SFU), nicht über diese Datenbank. Hier
-- steht nur, WER WANN in welchem Anruf war – für die Karte im Chat
-- („Gruppenanruf, 12:03 · 4 Teilnehmer“), das Beitreten-Banner und damit
-- ein Admin jemanden entfernen kann, der dann nicht gleich wieder hereinkommt.
--
-- Je Chat höchstens EIN laufender Anruf (Teilindex unten): Wer „Anrufen“
-- tippt, während schon einer läuft, tritt ihm bei. Gleichzeitiges Starten
-- zweier Geräte ergibt so genau einen Anruf.
--
-- `e2e_epoche`: In einem verschlüsselten Chat leiten die Geräte den
-- Medienschlüssel aus dem Schlüssel DIESER Epoche ab (fest ab dem Start, damit
-- alle Teilnehmer denselben nehmen). Der Server kennt nur die Nummer.
--
-- Wer da ist, sagt ein Lebenszeichen (`zuletzt_da`) alle 15 Sekunden; ein
-- Anruf ohne Lebenszeichen schliesst der Aufräumdienst ab.
--
-- Wiederholbar, nur neue Tabellen – läuft auch auf grossen Datenbanken sofort.

create table if not exists gruppenanrufe (
  id uuid primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  gestartet_von uuid references users(id) on delete set null,
  video boolean not null default true,
  e2e_epoche integer,
  begonnen_at timestamptz not null default now(),
  beendet_at timestamptz,
  nachricht_id uuid references messages(id) on delete set null
);

create unique index if not exists gruppenanrufe_ein_laufender_idx
  on gruppenanrufe (conversation_id) where beendet_at is null;
create index if not exists gruppenanrufe_chat_idx
  on gruppenanrufe (conversation_id, begonnen_at desc);

create table if not exists gruppenanruf_teilnehmer (
  anruf_id uuid not null references gruppenanrufe(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  beigetreten_at timestamptz not null default now(),
  zuletzt_da timestamptz not null default now(),
  verlassen_at timestamptz,
  -- Von einem Admin entfernt: kommt in DIESEN Anruf nicht wieder hinein.
  entfernt boolean not null default false,
  primary key (anruf_id, user_id)
);
create index if not exists gruppenanruf_teilnehmer_user_idx
  on gruppenanruf_teilnehmer (user_id);
