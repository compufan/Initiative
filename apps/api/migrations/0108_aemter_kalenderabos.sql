-- Ämter in Gruppen und abonnierte öffentliche Kalender.
--
-- Neue Tabellen, zwei neue Spalten und EIN Umzug: Die Kassenwarte aus
-- `kasse_kassenwarte` (Migration 0082) werden zum Amt „Kassenwart“ ihres
-- Chats. Danach steht an der Stelle der Tabelle eine Sicht gleichen Namens –
-- `anhang_gruende` (zuletzt 0105) fragt sie beim Lesen eines Belegs ab und
-- muss dafür nicht neu gefasst werden. Läuft auf einem bestehenden Bestand
-- sofort durch und lässt sich wiederholen.

/* ---------- Ämter ---------------------------------------------------------- */

-- Ein Amt je Chat: Vorlage (Kassenwart, Schriftführer …) oder eigenes mit Name
-- und Emoji. `rechte` sind die Bündel, die das Amt gewährt – nie ein Rang:
-- Entfernen, fremde Nachrichten löschen, Admins ernennen bleibt den Rollen in
-- `conversation_members` vorbehalten.
create table if not exists aemter (
  id               uuid        primary key,
  conversation_id  uuid        not null references conversations(id) on delete cascade,
  vorlage          text        check (vorlage in
                                 ('kassenwart', 'schriftfuehrer', 'dienstplan', 'inventarwart', 'termine')),
  name             text        not null check (char_length(name) between 1 and 40),
  emoji            text        not null check (char_length(emoji) between 1 and 16),
  rechte           text[]      not null default '{}'
                     check (rechte <@ array['kasse', 'protokoll', 'dienstplan', 'inventar', 'termine']::text[]),
  created_by       uuid        references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- Für den Fremdschlüssel der Inhaber: Amt und Chat gehören zusammen.
  unique (id, conversation_id)
);
create unique index if not exists aemter_vorlage_idx
  on aemter (conversation_id, vorlage) where vorlage is not null;
create unique index if not exists aemter_name_idx on aemter (conversation_id, lower(name));

-- Wer ein Amt innehat. Am Mitglied aufgehängt: Wer den Chat verlässt (oder
-- entfernt wird), verliert seine Ämter mit.
create table if not exists amt_inhaber (
  amt_id           uuid        not null,
  conversation_id  uuid        not null,
  user_id          uuid        not null,
  vergeben_von     uuid        references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  primary key (amt_id, user_id),
  foreign key (amt_id, conversation_id) references aemter (id, conversation_id) on delete cascade,
  foreign key (conversation_id, user_id)
    references conversation_members (conversation_id, user_id) on delete cascade
);
create index if not exists amt_inhaber_person_idx on amt_inhaber (conversation_id, user_id);

-- Gewährt eines der Ämter dieser Person in diesem Chat das Recht? Für die
-- Prüfungen in SQL (Termine, Belege); der Rust-Teil fragt dasselbe
-- (`services::aemter::hat_recht`).
create or replace function hat_amtsrecht(chat uuid, person uuid, recht text)
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from amt_inhaber i
      join aemter a on a.id = i.amt_id
     where i.conversation_id = chat and i.user_id = person and recht = any (a.rechte))
$$;

-- „An ein Amt statt an Personen“: Protokollführung einer Sitzung und
-- Verwaltung eines Dienstplans – wer das Amt gerade hat.
alter table meetings add column if not exists protokoll_amt_id uuid
  references aemter(id) on delete set null;
alter table dienstplaene add column if not exists verwaltung_amt_id uuid
  references aemter(id) on delete set null;

/* ---------- Umzug der Kassenwarte ------------------------------------------ */

do $$
begin
  if exists (select 1 from pg_class
              where oid = to_regclass('kasse_kassenwarte') and relkind = 'r') then
    insert into aemter (id, conversation_id, vorlage, name, emoji, rechte, created_at)
    select gen_random_uuid(), k.conversation_id, 'kassenwart', 'Kassenwart', '💰',
           array['kasse'], min(k.created_at)
      from kasse_kassenwarte k
     group by k.conversation_id
    on conflict do nothing;
    insert into amt_inhaber (amt_id, conversation_id, user_id, created_at)
    select a.id, k.conversation_id, k.user_id, k.created_at
      from kasse_kassenwarte k
      join aemter a on a.conversation_id = k.conversation_id and a.vorlage = 'kassenwart'
    on conflict do nothing;
    drop table kasse_kassenwarte;
  end if;
end
$$;

-- Wer die Kasse führt, ausser den Admins: jedes Amt mit dem Bündel „kasse“.
create or replace view kasse_kassenwarte as
  select i.conversation_id, i.user_id, i.created_at
    from amt_inhaber i
    join aemter a on a.id = i.amt_id
   where 'kasse' = any (a.rechte);

/* ---------- Abonnierte Kalender ---------------------------------------------- */

-- Öffentliche Kalender (Feiertage, Schulferien, Spielplan) als eigene Ebene im
-- Kalender einer Gruppe. Nur lesend, nie im eigenen ICS-Abo: fremde Daten
-- werden nicht weiterverbreitet. Abgerufen vom Server (`services::kalender_abos`).
create table if not exists kalender_abos (
  id                uuid        primary key,
  conversation_id   uuid        not null references conversations(id) on delete cascade,
  -- Immer https (webcal:// wird beim Anlegen zu https://).
  url               text        not null check (char_length(url) between 8 and 2000),
  name              text        not null check (char_length(name) between 1 and 80),
  farbe             text        not null default '#6d7cff' check (farbe ~ '^#[0-9a-fA-F]{6}$'),
  created_by        uuid        references users(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- Für den bedingten Abruf (304 Not Modified).
  etag              text,
  last_modified     text,
  abgerufen_at      timestamptz,
  -- Wann der Takt den Kalender das nächste Mal holt (beansprucht per update).
  naechster_abruf   timestamptz not null default now(),
  fehler            text,
  fehler_seit       timestamptz,
  anzahl            integer     not null default 0,
  unique (conversation_id, url)
);
create index if not exists kalender_abos_faellig_idx on kalender_abos (naechster_abruf);

-- Die Vorkommen im Fenster, schon ausgerechnet (Serien aufgefaltet).
create table if not exists kalender_abo_termine (
  abo_id       uuid        not null references kalender_abos(id) on delete cascade,
  uid          text        not null,
  beginn       timestamptz not null,
  ende         timestamptz not null,
  ganztags     boolean     not null default false,
  titel        text        not null,
  ort          text,
  beschreibung text,
  primary key (abo_id, uid, beginn)
);
create index if not exists kalender_abo_termine_zeit_idx on kalender_abo_termine (abo_id, beginn);

-- „Für mich ausblenden“ – je Person.
create table if not exists kalender_abo_ausgeblendet (
  abo_id   uuid not null references kalender_abos(id) on delete cascade,
  user_id  uuid not null references users(id) on delete cascade,
  primary key (abo_id, user_id)
);

-- Abonnierte Termine melden sich nie von selbst – nur, wer sich ausdrücklich
-- erinnern lässt. Am Mitglied aufgehängt: Wer geht, wird nicht mehr erinnert.
create table if not exists kalender_abo_erinnerungen (
  abo_id           uuid        not null references kalender_abos(id) on delete cascade,
  uid              text        not null,
  beginn           timestamptz not null,
  conversation_id  uuid        not null,
  user_id          uuid        not null,
  minuten          integer     not null check (minuten between 0 and 20160),
  erinnern_at      timestamptz not null,
  gesendet_at      timestamptz,
  primary key (abo_id, uid, beginn, user_id),
  foreign key (conversation_id, user_id)
    references conversation_members (conversation_id, user_id) on delete cascade
);
create index if not exists kalender_abo_erinnerungen_faellig_idx
  on kalender_abo_erinnerungen (erinnern_at) where gesendet_at is null;
