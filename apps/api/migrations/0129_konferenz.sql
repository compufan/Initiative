-- Klingeln und Konferenzschaltung.
--
-- 1. Ein Gruppenanruf klingelt bei jeder Person einzeln
--    (`gruppenanruf_einladungen`): Wer annimmt oder ablehnt, bei dem ist Ruhe,
--    bei den anderen klingelt es weiter. Dieselbe Zeile ist die Einladung
--    einer Person, die jemand ins Gespräch dazuholt – auch einer, die nicht im
--    Chat ist (`gast`): Sie darf in genau diesen Anruf und sonst nirgendwohin.
--    Wo es klingelt, wiederholt der Server die Mitteilung
--    (`naechster_push_at`): Wer die Zeile weiterstellt, schickt – so klingelt
--    es auch bei mehreren API-Prozessen nur einmal, und ein Neustart
--    vergisst nichts.
--
-- 2. Ein Anruf zu zweit wird zur Konferenz, sobald jemand eine dritte Person
--    dazuholt (`gruppenanrufe.konferenz`, `anrufe.konferenz_id`). Sie endet,
--    wenn weniger als zwei übrig sind und es bei niemandem mehr klingelt.
--
-- 3. `raum`: Jeder Anruf hat seinen eigenen Raum beim Medienserver. Ein Gast
--    kommt mit seinem Zugang so nie in den nächsten Anruf des Chats. Leer:
--    ein Anruf, der bei der Umstellung schon lief (`chat-<id>`).
--
-- 4. `eigener_schluessel`: In einem verschlüsselten Chat mit Gästen gilt ein
--    frisch gewürfelter Schlüssel nur für den Anruf, je Person verpackt
--    (`gruppenanruf_schluessel`). Den Schlüssel des Chats bekommt kein Gast.
--
-- Wiederholbar; nur neue Tabellen und Spalten mit festem Vorgabewert – das
-- schreibt keine bestehende Zeile um.

alter table gruppenanrufe add column if not exists konferenz boolean not null default false;
alter table gruppenanrufe add column if not exists raum text;
alter table gruppenanrufe add column if not exists eigener_schluessel boolean not null default false;

alter table anrufe add column if not exists konferenz_id uuid
  references gruppenanrufe(id) on delete set null;
alter table anrufe add column if not exists naechster_push_at timestamptz;

create table if not exists gruppenanruf_einladungen (
  anruf_id uuid not null references gruppenanrufe(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  -- Gesetzt: von dieser Person ins Gespräch geholt. Leer: Es klingelt, weil
  -- in der Gruppe ein Anruf begann.
  eingeladen_von uuid references users(id) on delete set null,
  persoenlich boolean not null default false,
  gast boolean not null default false,
  status text not null default 'klingelt'
    check (status in ('klingelt', 'angenommen', 'abgelehnt', 'verpasst', 'gegangen')),
  klingelt_bis timestamptz not null,
  naechster_push_at timestamptz not null default now(),
  erstellt_at timestamptz not null default now(),
  primary key (anruf_id, user_id)
);
create index if not exists gruppenanruf_einladungen_klingelt_idx
  on gruppenanruf_einladungen (naechster_push_at) where status = 'klingelt';
create index if not exists gruppenanruf_einladungen_person_idx
  on gruppenanruf_einladungen (user_id);

create table if not exists gruppenanruf_schluessel (
  anruf_id uuid not null references gruppenanrufe(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  verpackt text not null,
  von_user_id uuid not null references users(id) on delete cascade,
  signatur text not null,
  primary key (anruf_id, user_id)
);
create index if not exists gruppenanruf_schluessel_person_idx
  on gruppenanruf_schluessel (user_id);
create index if not exists gruppenanruf_schluessel_von_idx
  on gruppenanruf_schluessel (von_user_id);
create index if not exists gruppenanruf_einladungen_von_idx
  on gruppenanruf_einladungen (eingeladen_von);
