-- Abwesenheit („Im Urlaub bis 3.1.“), siehe `services::abwesenheit`.
--
-- `users.abwesend_*`: von/bis, der Text am Profil, die automatische Antwort
-- (leer = keine) und ob Mitteilungen gesammelt kommen (höchstens eine je
-- Chat und `abwesend_takt_stunden`). `abwesend_aktiv` merkt sich, ob der
-- Dienst den Beginn schon gemeldet hat – damit Beginn und Ende (mit der
-- Zusammenfassung) genau einmal ausgelöst werden.
--
-- `abwesenheit_antworten`: wem in DIESER Abwesenheit (erkannt an `von`)
-- schon automatisch geantwortet wurde – einmal je Absender.
--
-- `abwesenheit_sammlung`: je Chat der letzte Push und was seitdem
-- aufgelaufen ist (`offen`) bzw. insgesamt während der Abwesenheit kam.
--
-- Wiederholbar.

alter table users add column if not exists abwesend_von timestamptz;
alter table users add column if not exists abwesend_bis timestamptz;
alter table users add column if not exists abwesend_text text;
alter table users add column if not exists abwesend_antwort text;
alter table users add column if not exists abwesend_gesammelt boolean not null default false;
alter table users add column if not exists abwesend_takt_stunden smallint not null default 3;
alter table users add column if not exists abwesend_aktiv boolean not null default false;

create index if not exists users_abwesend_idx on users (abwesend_bis)
  where abwesend_bis is not null;

create table if not exists abwesenheit_antworten (
  user_id uuid not null references users (id) on delete cascade,
  absender_id uuid not null references users (id) on delete cascade,
  abwesend_von timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (user_id, absender_id, abwesend_von)
);

create table if not exists abwesenheit_sammlung (
  user_id uuid not null references users (id) on delete cascade,
  conversation_id uuid not null references conversations (id) on delete cascade,
  letzter_push_at timestamptz,
  offen integer not null default 0,
  gesamt integer not null default 0,
  primary key (user_id, conversation_id)
);
