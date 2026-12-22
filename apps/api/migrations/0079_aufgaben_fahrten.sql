-- Aufgaben mit Zuständigkeit und Frist (je Chat) und Mitfahrgelegenheiten zu
-- Terminen. Nur neue Tabellen: läuft auf einem bestehenden Bestand sofort durch.

/* ---------- Aufgaben ------------------------------------------------------- */

create table aufgaben (
  id                 uuid        primary key,
  conversation_id    uuid        not null references conversations(id) on delete cascade,
  created_by         uuid        references users(id) on delete set null,
  -- Die Karte im Chat. Wird sie gelöscht, bleibt die Aufgabe in der Liste.
  message_id         uuid        references messages(id) on delete set null,
  titel              text        not null,
  beschreibung       text,
  -- „Wer will“: jedes Mitglied darf sie übernehmen, solange niemand zuständig ist.
  wer_will           boolean     not null default false,
  frist              timestamptz,
  -- An einen Termin gebunden: Die Frist ist ohne Angabe sein Beginn, die
  -- Aufgabe steht am Termin. Ein gelöschter Termin löst nur die Bindung.
  event_id           uuid        references calendar_events(id) on delete set null,
  -- Erinnerung so viele Minuten vor der Frist; null = keine.
  erinnern_min       integer     check (erinnern_min is null or erinnern_min between 5 and 20160),
  -- 1 niedrig, 2 normal, 3 hoch; null = ohne.
  prioritaet         smallint    check (prioritaet is null or prioritaet between 1 and 3),
  erledigt_at        timestamptz,
  erledigt_von       uuid        references users(id) on delete set null,
  -- Für welche Frist Erinnerung/Überfällig schon gemeldet wurden: Wer die Frist
  -- verschiebt, bekommt beides erneut; unverändert nie doppelt (Beanspruchen
  -- in einer Anweisung, mehrere Instanzen dürfen laufen).
  erinnert_fuer      timestamptz,
  ueberfaellig_fuer  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index aufgaben_chat_idx on aufgaben (conversation_id, created_at desc);
create index aufgaben_event_idx on aufgaben (event_id) where event_id is not null;
create index aufgaben_message_idx on aufgaben (message_id) where message_id is not null;
-- Der Takt sucht nur offene Aufgaben mit Frist.
create index aufgaben_frist_offen_idx on aufgaben (frist) where erledigt_at is null and frist is not null;

create table aufgabe_zustaendige (
  aufgabe_id  uuid not null references aufgaben(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  primary key (aufgabe_id, user_id)
);
create index aufgabe_zustaendige_user_idx on aufgabe_zustaendige (user_id);

/* ---------- Mitfahrgelegenheiten ------------------------------------------ */

create table fahrten (
  id                uuid        primary key,
  event_id          uuid        not null references calendar_events(id) on delete cascade,
  user_id           uuid        not null references users(id) on delete cascade,
  -- `angebot`: „Ich fahre“; `gesuch`: „Suche Mitfahrt“.
  art               text        not null check (art in ('angebot', 'gesuch')),
  ort               text,
  abfahrt           timestamptz,
  plaetze           smallint    not null default 0,
  -- Bestätigte Mitfahrer; nie mehr als Plätze, nie negativ – auch die
  -- Datenbank sagt nein, falls der Code es je vergässe.
  belegt            smallint    not null default 0,
  auto_bestaetigen  boolean     not null default false,
  created_at        timestamptz not null default now(),
  check (belegt >= 0 and belegt <= plaetze),
  check (art = 'gesuch' or plaetze between 1 and 50),
  unique (event_id, user_id, art)
);
create index fahrten_event_idx on fahrten (event_id);

create table fahrt_anfragen (
  id          uuid        primary key,
  fahrt_id    uuid        not null references fahrten(id) on delete cascade,
  user_id     uuid        not null references users(id) on delete cascade,
  status      text        not null check (status in ('offen', 'bestaetigt', 'abgelehnt')),
  created_at  timestamptz not null default now(),
  unique (fahrt_id, user_id)
);
create index fahrt_anfragen_user_idx on fahrt_anfragen (user_id);
