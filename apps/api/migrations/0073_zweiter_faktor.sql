-- Zweiter Faktor per Authenticator-App (TOTP, RFC 6238) – freiwillig.
--
-- # `zweiter_faktor`
--
-- Eine Zeile je Konto. `geheimnis` ist das 160-Bit-Geheimnis, mit AES-GCM
-- verschlüsselt (Schlüssel aus dem Server-Geheimnis abgeleitet, siehe
-- `modules::zweiter_faktor`). Solange `aktiv_seit` leer ist, läuft die
-- Einrichtung noch: Erst ein gültiger Code schaltet ihn an.
--
-- `letzter_schritt` ist der Zeitschritt (30 s) des zuletzt angenommenen Codes.
-- Ein Code gilt nur, wenn sein Schritt danach liegt – so lässt sich kein
-- mitgelesener Code ein zweites Mal verwenden.
--
-- # `zweiter_faktor_ersatzcodes`
--
-- Zehn Einmal-Codes für den Fall, dass das Handy weg ist. Gespeichert ist nur
-- ein Argon2-Hash; `vorne` (die ersten drei Zeichen) dient allein dem
-- Nachschlagen, damit nicht zehn Argon2-Prüfungen je Versuch laufen.
--
-- # `zweiter_faktor_anfragen`
--
-- Zwischen Passwort und Code: eine kurzlebige Anfrage (5 Minuten, höchstens
-- 5 Versuche). Sie ist kein Zugang – erst der Code macht daraus eine Sitzung.
--
-- # `sicherheit_einstellungen`
--
-- Eine einzige Zeile mit Schaltern der Instanz. `zwei_faktor_admins`: Admins
-- ohne zweiten Faktor werden nach der Anmeldung zur Einrichtung gebeten.
--
-- Wiederholbar: Jede Anweisung prüft selbst, ob es sie schon gibt.

create table if not exists zweiter_faktor (
  user_id uuid primary key references users (id) on delete cascade,
  geheimnis bytea not null,
  aktiv_seit timestamptz,
  letzter_schritt bigint,
  angelegt_at timestamptz not null default now()
);

create table if not exists zweiter_faktor_ersatzcodes (
  id uuid primary key,
  user_id uuid not null references users (id) on delete cascade,
  vorne text not null,
  code_hash text not null,
  benutzt_at timestamptz,
  angelegt_at timestamptz not null default now()
);

create index if not exists zweiter_faktor_ersatzcodes_user_idx
  on zweiter_faktor_ersatzcodes (user_id, vorne);

create table if not exists zweiter_faktor_anfragen (
  id uuid primary key,
  user_id uuid not null references users (id) on delete cascade,
  versuche integer not null default 0,
  gueltig_bis timestamptz not null
);

create index if not exists zweiter_faktor_anfragen_ablauf_idx
  on zweiter_faktor_anfragen (gueltig_bis);

create table if not exists sicherheit_einstellungen (
  id boolean primary key default true check (id),
  zwei_faktor_admins boolean not null default false
);

insert into sicherheit_einstellungen (id) values (true) on conflict (id) do nothing;
