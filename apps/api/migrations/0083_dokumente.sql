-- Gemeinsam bearbeitete Dokumente (wie Google Docs, nur auf dem eigenen Server).
--
-- Der Server versteht das Format nicht: Die Clients rechnen mit Yjs (CRDT),
-- der Server reicht Änderungen weiter und hebt sie in der Reihenfolge auf, in
-- der sie ankamen. Ein Dokument ist damit
--
--   * ein Stand (`stand`, von einem Client zusammengefasst, bis `stand_seq`)
--   * plus alle Änderungen danach (`dokument_aenderungen`, lückenlos nummeriert).
--
-- Wer das Dokument öffnet, bekommt beides und rechnet es zusammen. Werden es zu
-- viele Änderungen, bittet der Server einen Client mit Schreibrecht um einen
-- neuen Stand und ersetzt Stand + alte Änderungen in EINER Transaktion.
--
-- Ein Dokument gehört entweder zu einem Chat (Zugang: wer im Chat ist) oder zu
-- einer Sammlung (Zugang: die Rechte der Sammlung) – nie zu beidem.
--
-- Neue Tabellen, keine Änderung an bestehenden: läuft sofort durch.

create table if not exists dokumente (
  id               uuid primary key,
  conversation_id  uuid references conversations (id) on delete cascade,
  collection_id    uuid references collections (id) on delete cascade,
  -- Die Karte im Chat. Ihr Text trägt Titel und Textauszug, damit die
  -- vorhandene Nachrichtensuche (Wortteile, Relevanz, Sichtgrenzen) das
  -- Dokument findet.
  message_id       uuid references messages (id) on delete set null,
  titel            text        not null,
  created_by       uuid references users (id) on delete set null,
  gesperrt         boolean     not null default false,
  stand            bytea,
  stand_seq        bigint      not null default 0,
  letzte_seq       bigint      not null default 0,
  -- Stand + Änderungen in Byte, für die Grössengrenze.
  groesse          bigint      not null default 0,
  text_auszug      text,
  -- Wann zuletzt automatisch eine Version gesichert wurde (täglich).
  auto_version_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  constraint dokumente_ort check ((conversation_id is not null) <> (collection_id is not null))
);
create index if not exists dokumente_chat_idx on dokumente (conversation_id) where deleted_at is null;
create index if not exists dokumente_sammlung_idx on dokumente (collection_id) where deleted_at is null;

create table if not exists dokument_aenderungen (
  dokument_id  uuid        not null references dokumente (id) on delete cascade,
  seq          bigint      not null,
  daten        bytea       not null,
  von          uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  primary key (dokument_id, seq)
);

-- Versionen: eine Kopie von Stand + Änderungen zu einem Zeitpunkt, verpackt
-- als Folge von [Länge u32][Bytes]. Der Client fügt sie zusammen.
create table if not exists dokument_versionen (
  id           uuid primary key,
  dokument_id  uuid        not null references dokumente (id) on delete cascade,
  name         text        not null,
  automatisch  boolean     not null default false,
  daten        bytea       not null,
  groesse      bigint      not null,
  created_by   uuid references users (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists dokument_versionen_idx on dokument_versionen (dokument_id, created_at desc);
