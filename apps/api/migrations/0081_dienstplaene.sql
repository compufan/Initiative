-- Dienstpläne im Wechsel (Putz-, Fahr-, Thekendienst …) je Chat, siehe
-- `services::dienstplaene`. Nur neue Tabellen: läuft auf einem bestehenden
-- Bestand sofort durch.

create table dienstplaene (
  id                uuid        primary key,
  conversation_id   uuid        not null references conversations(id) on delete cascade,
  created_by        uuid        references users(id) on delete set null,
  name              text        not null,
  -- Wie der Rhythmus gewählt wurde; die Reihe selbst steht in `rrule` (dieselbe
  -- Wiederholung wie bei Terminen) oder kommt aus der Terminserie `event_id`.
  art               text        not null check (art in ('taeglich', 'woechentlich', 'monatlich', 'termine')),
  rrule             text,
  event_id          uuid        references calendar_events(id) on delete set null,
  -- Beginn des ersten Dienstes; die Reihe läuft in der Wanduhrzeit von `zeitzone`.
  beginn            timestamptz not null,
  ende              timestamptz,
  zeitzone          text        not null default 'Europe/Berlin',
  plaetze           smallint    not null default 1 check (plaetze between 1 and 20),
  -- Push an die Diensthabenden so viele Stunden vor Beginn; null = keine.
  erinnern_std      smallint    check (erinnern_std is null or erinnern_std between 1 and 168),
  -- Karte „Diese Woche: Anna, Bodo“ zu Beginn jedes Dienstes.
  karte             boolean     not null default true,
  -- Wann der Takt die Dienste das nächste Mal neu einplanen muss.
  naechste_planung  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index dienstplaene_chat_idx on dienstplaene (conversation_id);
create index dienstplaene_planung_idx on dienstplaene (naechste_planung);

create table dienstplan_personen (
  dienstplan_id  uuid        not null references dienstplaene(id) on delete cascade,
  user_id        uuid        not null references users(id) on delete cascade,
  position       integer     not null,
  -- Wer später dazukommt, startet beim kleinsten Stand der anderen statt bei 0
  -- (sonst wäre er wochenlang am Stück dran).
  ausgleich      integer     not null default 0,
  -- Pause: ohne `bis` bis auf Weiteres.
  pause_von      timestamptz,
  pause_bis      timestamptz,
  primary key (dienstplan_id, user_id)
);
create index dienstplan_personen_user_idx on dienstplan_personen (user_id);

-- Eingeplante Dienste: vergangene (Verlauf, Zählstand) und die nächsten.
create table dienste (
  id             uuid        primary key,
  dienstplan_id  uuid        not null references dienstplaene(id) on delete cascade,
  beginn         timestamptz not null,
  ende           timestamptz not null,
  -- Nach einem Tausch steht der Dienst fest und wird nicht neu verteilt.
  getauscht      boolean     not null default false,
  erledigt_at    timestamptz,
  erledigt_von   uuid        references users(id) on delete set null,
  -- Erinnerung und Karte genau einmal (beansprucht per `update … returning`).
  erinnert_at    timestamptz,
  karte_at       timestamptz,
  created_at     timestamptz not null default now(),
  unique (dienstplan_id, beginn)
);
create index dienste_offen_idx on dienste (beginn) where erinnert_at is null or karte_at is null;

create table dienst_personen (
  dienst_id  uuid not null references dienste(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  primary key (dienst_id, user_id)
);
create index dienst_personen_user_idx on dienst_personen (user_id);

-- Tauschangebote und -anfragen samt Verlauf.
create table dienst_tausche (
  id               uuid        primary key,
  dienstplan_id    uuid        not null references dienstplaene(id) on delete cascade,
  dienst_id        uuid        references dienste(id) on delete set null,
  dienst_beginn    timestamptz not null,
  von              uuid        not null references users(id) on delete cascade,
  -- null: offen für alle („Wer übernimmt?“).
  an               uuid        references users(id) on delete cascade,
  -- Gesetzt: echter Tausch gegen diesen Dienst von `an`.
  gegen_dienst_id  uuid        references dienste(id) on delete set null,
  gegen_beginn     timestamptz,
  status           text        not null default 'offen'
                   check (status in ('offen', 'angenommen', 'abgelehnt', 'zurueckgezogen', 'verfallen')),
  angenommen_von   uuid        references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  entschieden_at   timestamptz
);
create index dienst_tausche_plan_idx on dienst_tausche (dienstplan_id, created_at desc);
create unique index dienst_tausche_offen_idx on dienst_tausche (dienst_id, von) where status = 'offen';
