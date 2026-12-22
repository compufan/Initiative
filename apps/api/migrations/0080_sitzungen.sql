-- Sitzungen (Versammlungen) je Chat: Tagesordnung vorab, Beschlüsse mit
-- Abstimmungsergebnis, Anwesenheit und ein freigegebenes Protokoll.
--
-- Nicht zu verwechseln mit den „Sitzungen“ der Geräteliste
-- (`refresh_tokens.sitzung_id`, `modules/sitzungen.rs`) – darum heissen die
-- Tabellen hier `meetings…`.
--
-- Nur neue Tabellen: läuft auf einem bestehenden Bestand sofort durch.

create table if not exists meetings (
  id                     uuid        primary key,
  conversation_id        uuid        not null references conversations(id) on delete cascade,
  -- Optional an einen Termin gebunden. Ein gelöschter Termin löst nur die Bindung.
  event_id               uuid        references calendar_events(id) on delete set null,
  -- Die Karte im Chat.
  message_id             uuid        references messages(id) on delete set null,
  created_by             uuid        references users(id) on delete set null,
  titel                  text        not null,
  beginn                 timestamptz not null,
  ort                    text,
  leitung_id             uuid        references users(id) on delete set null,
  protokoll_id           uuid        references users(id) on delete set null,
  -- Wann ein Beschluss angenommen ist (`services::meetings::ergebnis`).
  mehrheit               text        not null default 'einfach'
                           check (mehrheit in ('einfach', 'absolut', 'zweidrittel')),
  status                 text        not null default 'vorbereitung'
                           check (status in ('vorbereitung', 'laufend', 'beendet', 'freigegeben')),
  aktueller_top          uuid,
  -- Gäste ohne Konto, nur mit Namen.
  gaeste                 text[]      not null default '{}',
  -- Das Protokoll als Text (Entwurf bis zur Freigabe, danach unveränderlich).
  protokoll_text         text,
  -- Jede gespeicherte Fassung zählt hoch; die Freigabe nennt ihre Fassung.
  protokoll_fassung      integer     not null default 0,
  freigegeben_at         timestamptz,
  freigegeben_von        uuid        references users(id) on delete set null,
  protokoll_message_id   uuid        references messages(id) on delete set null,
  pdf_message_id         uuid        references messages(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists meetings_chat_idx on meetings (conversation_id, beginn desc);
create index if not exists meetings_event_idx on meetings (event_id) where event_id is not null;

create table if not exists meeting_tops (
  id                    uuid        primary key,
  meeting_id            uuid        not null references meetings(id) on delete cascade,
  position              integer     not null default 0,
  titel                 text        not null,
  beschreibung          text,
  vorgeschlagen_von     uuid        references users(id) on delete set null,
  dauer_min             integer     check (dauer_min is null or dauer_min between 1 and 600),
  status                text        not null default 'vorgeschlagen'
                          check (status in ('vorgeschlagen', 'angenommen', 'abgelehnt', 'zusammengefuehrt')),
  zusammengefuehrt_in   uuid        references meeting_tops(id) on delete set null,
  notizen               text        not null default '',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists meeting_tops_meeting_idx on meeting_tops (meeting_id, position);

-- Unterlagen zu einem TOP. Die Dateien hängen an einer Nachricht im Chat
-- (dort entsteht das Sehrecht, `services::zugriff`); hier steht nur, zu
-- welchem TOP sie gehören.
create table if not exists meeting_top_anhaenge (
  top_id         uuid not null references meeting_tops(id) on delete cascade,
  attachment_id  uuid not null references attachments(id) on delete cascade,
  primary key (top_id, attachment_id)
);

create table if not exists meeting_beschluesse (
  id           uuid        primary key,
  meeting_id   uuid        not null references meetings(id) on delete cascade,
  top_id       uuid        references meeting_tops(id) on delete set null,
  position     integer     not null default 0,
  text         text        not null,
  ja           integer     check (ja is null or ja >= 0),
  nein         integer     check (nein is null or nein >= 0),
  enthaltung   integer     check (enthaltung is null or enthaltung >= 0),
  ergebnis     text        check (ergebnis is null or ergebnis in ('angenommen', 'abgelehnt')),
  -- Schnelle Abstimmung im Chat über die vorhandenen Umfragen.
  poll_id      uuid        references polls(id) on delete set null,
  geheim       boolean     not null default false,
  created_by   uuid        references users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists meeting_beschluesse_meeting_idx on meeting_beschluesse (meeting_id, position);
create index if not exists meeting_beschluesse_poll_idx on meeting_beschluesse (poll_id) where poll_id is not null;

create table if not exists meeting_anwesenheit (
  meeting_id  uuid not null references meetings(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  status      text not null check (status in ('anwesend', 'entschuldigt', 'abwesend')),
  primary key (meeting_id, user_id)
);
