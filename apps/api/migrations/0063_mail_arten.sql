-- Weitere E-Mail-Arten: Sicherheitshinweise, Termine, Zusammenfassung,
-- Ausgaben, Verwaltung, Datenexport.
--
-- # `bekannte_geraete`
--
-- Für „Neue Anmeldung auf einem unbekannten Gerät“. Ein Gerät ist hier nur
-- die grobe Kombination aus Browser und Plattform („Firefox auf Linux“), wie
-- sie die Geräteliste zeigt – bewusst kein Fingerabdruck: keine IP, keine
-- Bildschirmgrösse, keine Versionsnummer. Wer zum ersten Mal überhaupt Zeilen
-- bekommt (Registrierung, erstes Anmelden nach dieser Migration), lernt
-- still; erst ein weiteres, unbekanntes Gerät löst eine Mail aus.
--
-- # `mail_einmal`
--
-- „Genau einmal“ für Dienste (Wochen-Zusammenfassung, Monatsabrechnung):
-- Wer den Schlüssel (Art, Person, Zeitraum) zuerst einträgt, verschickt –
-- `on conflict do nothing`, über alle Instanzen.
--
-- # `mail_drossel`
--
-- Betriebsmeldungen an Admins (Platte fast voll, Sicherung gescheitert,
-- Storage Box weg) höchstens einmal je Frist. In der Datenbank statt im
-- Speicher, damit ein Neustart oder eine zweite Instanz nicht erneut meldet.
--
-- # `datenexporte`
--
-- Der Datenexport per Link: asynchron erzeugt, 24 Stunden gültig, einmal
-- abrufbar, und nur mit Anmeldung. Der Inhalt liegt hier nur bis zum Abruf
-- oder Ablauf; der Link-Token steht wie alle anderen nur als Hash in
-- `email_tokens` (neuer Zweck `datenexport`).
--
-- Wiederholbar: Jede Anweisung prüft selbst, ob es sie schon gibt.

create table if not exists bekannte_geraete (
  user_id    uuid        not null references users (id) on delete cascade,
  geraet     text        not null,
  zuerst_at  timestamptz not null default now(),
  zuletzt_at timestamptz not null default now(),
  primary key (user_id, geraet)
);

create table if not exists mail_einmal (
  art       text        not null,
  user_id   uuid        not null references users (id) on delete cascade,
  zeitraum  text        not null,
  created_at timestamptz not null default now(),
  primary key (art, user_id, zeitraum)
);

create table if not exists mail_drossel (
  schluessel text        primary key,
  zuletzt_at timestamptz not null default now()
);

create table if not exists datenexporte (
  id          uuid        primary key,
  user_id     uuid        not null references users (id) on delete cascade,
  status      text        not null default 'offen'
              check (status in ('offen', 'fertig', 'abgeholt', 'fehlgeschlagen')),
  inhalt      jsonb,
  token_id    uuid        references email_tokens (id) on delete set null,
  created_at  timestamptz not null default now(),
  fertig_at   timestamptz
);
create index if not exists datenexporte_offen_idx on datenexporte (created_at) where status = 'offen';
create index if not exists datenexporte_user_idx on datenexporte (user_id);

-- Neuer Link-Zweck für den Export. Den alten Check ersetzen; `do`-Block,
-- damit ein zweiter Lauf nichts doppelt anlegt.
do $$
begin
  if exists (select 1 from pg_constraint
              where conrelid = 'email_tokens'::regclass and conname = 'email_tokens_zweck_check'
                and pg_get_constraintdef(oid) not like '%datenexport%') then
    alter table email_tokens drop constraint email_tokens_zweck_check;
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'email_tokens'::regclass and conname = 'email_tokens_zweck_check') then
    alter table email_tokens add constraint email_tokens_zweck_check
      check (zweck in ('bestaetigen', 'zuruecksetzen', 'datenexport'));
  end if;
end $$;
