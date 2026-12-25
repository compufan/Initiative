-- Klingel-App für Android (apps/klingel): Sie bekommt dieselben
-- Mitteilungen wie ein Browser, aber nur die zu Anrufen, und klingelt damit
-- wie ein Telefon. Läuft in jedem Schema einer Instanz.

alter table push_subscriptions
  add column if not exists klingel_app boolean not null default false,
  -- Zuletzt an die Klingel-App geschickter Anruf, und der, dessen Klingeln
  -- sie bestätigt hat. Solange sie klingelt, schweigt die Web-App daneben.
  add column if not exists klingel_versucht uuid,
  add column if not exists klingel_da uuid;

-- Einmal-Codes zum Koppeln (nur ihre Prüfsumme).
create table if not exists klingel_codes (
  code_hash  bytea primary key,
  user_id    uuid not null references users (id) on delete cascade,
  sitzung_id uuid,
  ablauf     timestamptz not null
);

-- Womit der Server die Klingel-App unterschreibt (`klingel_apk.rs`). Benutzt
-- wird nur die Zeile der ersten Instanz.
create table if not exists klingel_signatur (
  id         integer primary key check (id = 1),
  schluessel bytea not null,
  zertifikat bytea not null
);
