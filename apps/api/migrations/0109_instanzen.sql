-- Instanzen: mehrere getrennte Gemeinschaften auf einem Server.
--
-- Nur Neues, nichts wird verschoben: Das bestehende Schema `public` IST die
-- erste Instanz. Die globalen Tabellen stehen in einem eigenen Schema
-- `konten` und sind überall voll ausgeschrieben (`konten.…`) – diese Datei
-- läuft auch in jedem Schema einer weiteren Instanz (dort mit
-- `search_path = instanz_<id>, public`), und dann muss sie dasselbe treffen
-- und darf nichts doppelt anlegen. Deshalb überall `if not exists`.
--
-- Solange `INSTANZEN` aus ist, liest und schreibt niemand diese Tabellen –
-- ausser dem Admin-Modus, der hier zusätzlich vermerkt, wer das
-- Admin-Passwort kennt (`konten.globale_admins`).

create schema if not exists konten;

create sequence if not exists konten.instanzen_id_seq start 2;

create table if not exists konten.instanzen (
  id integer primary key,
  slug text not null unique,
  name text not null,
  -- `public` für die erste, `instanz_<id>` für alle weiteren.
  schema_name text not null unique,
  aktiv boolean not null default true,
  -- Rückfall „eine Subdomain je Instanz“: Hostnamen, die direkt hierher
  -- führen (ohne `?instanz=`).
  hosts text[] not null default '{}',
  -- Name steht oben; hier Akzentfarbe und ob Logo/Hintergrund gesetzt sind.
  branding jsonb not null default '{}',
  erstellt_von uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into konten.instanzen (id, slug, name, schema_name)
values (1, 'haupt', 'Initiative', 'public')
on conflict (id) do nothing;

-- Logo und Hintergrundbild je Instanz – klein, als PNG/JPEG/WebP, deshalb
-- direkt hier und nicht in der Dateiablage einer Instanz.
create table if not exists konten.instanz_bilder (
  instanz_id integer not null references konten.instanzen (id) on delete cascade,
  art text not null check (art in ('logo', 'hintergrund')),
  mime text not null,
  daten bytea not null,
  updated_at timestamptz not null default now(),
  primary key (instanz_id, art)
);

-- Das Verzeichnis der Konten: wer heisst wie, und wo liegt seine Anmeldung
-- (Passwort, Passkeys, zweiter Faktor, Sitzungen) – die „Heimat“.
create table if not exists konten.konten (
  id uuid primary key,
  heimat integer not null references konten.instanzen (id),
  benutzername text not null unique,
  email text unique,
  created_at timestamptz not null default now()
);

-- Wer ist wo Mitglied. `admin` heisst: Admin dieser einen Instanz, ohne die
-- sicherheitskritischen Bereiche.
create table if not exists konten.mitglieder (
  konto_id uuid not null references konten.konten (id) on delete cascade,
  instanz_id integer not null references konten.instanzen (id) on delete cascade,
  rolle text not null default 'mitglied' check (rolle in ('mitglied', 'admin')),
  created_at timestamptz not null default now(),
  zuletzt_at timestamptz,
  primary key (konto_id, instanz_id)
);

create index if not exists konten_mitglieder_instanz_idx
  on konten.mitglieder (instanz_id);

-- Wer das Admin-Passwort kennt – Zugriff auf alles, auch auf das
-- Sicherheitskritische. Bewusst ohne Fremdschlüssel: Der Eintrag entsteht
-- schon beim Freischalten mit ausgeschaltetem Schalter, bevor es ein
-- Verzeichnis gibt.
create table if not exists konten.globale_admins (
  konto_id uuid primary key,
  seit timestamptz not null default now()
);

-- Die heutigen Admins sind globale Admins (und bleiben Admins der ersten
-- Instanz, `users.is_admin` bleibt unberührt). Nur im Schema `public`: In
-- einer weiteren Instanz wäre `users` deren eigene, leere Tabelle – und ein
-- dort ernannter Instanz-Admin darf nie zum globalen werden.
do $$
begin
  if current_schema() = 'public' then
    insert into konten.globale_admins (konto_id)
    select id from public.users where is_admin
    on conflict (konto_id) do nothing;
  end if;
end
$$;
