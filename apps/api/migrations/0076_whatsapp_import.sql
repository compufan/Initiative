-- WhatsApp-Chat importieren.
--
-- Ein Import ist ein Vorgang mit eigener Kennung (die App bildet sie aus dem
-- Inhalt der `_chat.txt` und dem Ziel-Chat). Die Nachrichten kommen in
-- Paketen; jedes Paket gilt ganz oder gar nicht. Ein abgebrochener Import
-- fragt nach `letzter_index` und macht dort weiter – ein doppelt geschicktes
-- Paket legt nichts doppelt an (siehe `modules/whatsapp_import.rs`).
--
-- `grenze_at` ist der Augenblick der ersten eigenen (nicht importierten)
-- Nachricht des Chats beim Start des Imports: Alles Importierte liegt davor,
-- in Kennung UND Zeit, damit es im Verlauf vor dem Bestehenden steht und
-- keine Zähler für Ungelesenes berührt.
--
-- Wiederholbar.

create table if not exists whatsapp_importe (
  id              uuid primary key,
  conversation_id uuid        not null references conversations (id) on delete cascade,
  importer_id     uuid        references users (id) on delete set null,
  grenze_at       timestamptz not null,
  anzahl          integer     not null default 0,
  letzter_index   integer,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists whatsapp_importe_conversation_idx
  on whatsapp_importe (conversation_id);

-- Welche Stellen eines Imports schon stehen – für das Wiederaufnehmen ohne
-- Doppel. Nur importierte Nachrichten tragen den Schlüssel.
create index if not exists messages_whatsapp_import_idx
  on messages (conversation_id, ((metadata -> 'importiert' ->> 'id')))
  where metadata ? 'importiert';
