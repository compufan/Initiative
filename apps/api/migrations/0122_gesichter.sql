-- Inhaltssuche, Stufe 4: Personen auf Fotos und in Videos (`stufe = 'gesicht'`).
--
-- Biometrische Daten (Art. 9 DSGVO) gibt es hier NUR in `gesicht_vorlagen`,
-- und nur zu Personen in `gesicht_personen`:
--   * `konto`:  ein Mitglied, das zugestimmt hat – die Zeile IST die Einwilligung.
--               Widerruf = Zeile löschen; Vorlagen und Funde gehen per Kaskade.
--   * `privat`: nur, wenn der Admin „private Gesichtergruppen“ erlaubt; sieht
--               nur, wer sie angelegt hat.
-- Alle anderen Gesichter vergleicht die API nur im Arbeitsspeicher und verwirft
-- sie; an der Datei bleibt bloss, WIE VIELE Gesichter zu sehen waren
-- (`inhalt_auftraege.gesichter`), damit leere Fotos nie wieder gelesen werden.
--
-- `personen_markierungen` sind Angaben von Hand („Anna ist auf diesem Bild“) –
-- ganz ohne Biometrie, immer möglich.
--
-- Wird eine Datei gelöscht, verschlüsselt, in den Tresor gelegt oder von der
-- Kontextsuche ausgenommen, verschwinden die Gesichtsdaten in DERSELBEN
-- Transaktion – per Auslöser, damit kein Weg daran vorbeiführt.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

create table if not exists gesicht_einstellungen (
  id               boolean primary key default true check (id),
  private_gruppen  boolean not null default false,
  modell           text not null default 'sface' check (modell in ('sface', 'buffalo_l')),
  -- Wer den Lizenzhinweis zu buffalo_l bestätigt hat und wann.
  lizenz_von       uuid references users (id) on delete set null,
  lizenz_at        timestamptz,
  geaendert_at     timestamptz not null default now()
);
insert into gesicht_einstellungen (id) values (true) on conflict do nothing;

create table if not exists gesicht_personen (
  id          uuid primary key,
  art         text not null check (art in ('konto', 'privat')),
  -- `konto`: wer das ist. `privat`: wer die Gruppe angelegt hat.
  user_id     uuid not null references users (id) on delete cascade,
  name        text,
  -- Welcher Einwilligungstext galt.
  fassung     text,
  erstellt_at timestamptz not null default now(),
  check ((art = 'privat') = (name is not null))
);
create unique index if not exists gesicht_personen_konto_idx
  on gesicht_personen (user_id) where art = 'konto';
create index if not exists gesicht_personen_user_idx on gesicht_personen (user_id);

create table if not exists gesicht_vorlagen (
  id          uuid primary key,
  person_id   uuid not null references gesicht_personen (id) on delete cascade,
  -- Aus welcher Datei; leer: aus einem Foto, das nur dafür gezeigt und nicht
  -- aufgehoben wurde.
  wurzel_id   uuid,
  -- x, y, Breite, Höhe als Anteil am Bild.
  kasten      real[],
  modell      text not null,
  -- float32, Länge 1; leer: wird noch aus der Datei berechnet.
  vektor      bytea,
  versuche    int not null default 0,
  erstellt_at timestamptz not null default now(),
  check (vektor is not null or (wurzel_id is not null and kasten is not null))
);
create index if not exists gesicht_vorlagen_person_idx on gesicht_vorlagen (person_id);
create index if not exists gesicht_vorlagen_wurzel_idx on gesicht_vorlagen (wurzel_id);

-- Wer wo zu sehen ist – ohne Vektor, nur die Stelle.
create table if not exists gesicht_funde (
  id            uuid primary key,
  person_id     uuid not null references gesicht_personen (id) on delete cascade,
  wurzel_id     uuid not null,
  zustand       text not null default 'vorschlag'
                check (zustand in ('vorschlag', 'bestaetigt', 'abgelehnt')),
  -- Videos: wo im Film (ms).
  stelle_ms     int,
  kasten        real[] not null,
  aehnlichkeit  real,
  modell        text not null,
  erstellt_at   timestamptz not null default now(),
  entschieden_at timestamptz
);
-- Je Person und Datei höchstens ein Fund; Ablehnungen bleiben daneben stehen.
create unique index if not exists gesicht_funde_eins_idx
  on gesicht_funde (person_id, wurzel_id) where zustand <> 'abgelehnt';
create index if not exists gesicht_funde_wurzel_idx on gesicht_funde (wurzel_id);

create table if not exists personen_markierungen (
  id          uuid primary key,
  wurzel_id   uuid not null,
  -- Ein Mitglied oder ein freier Name.
  user_id     uuid references users (id) on delete cascade,
  name        text check (length(name) between 1 and 80),
  von_id      uuid references users (id) on delete set null,
  -- Das markierte Mitglied hat sich entfernt: Niemand sonst setzt es wieder.
  entfernt    boolean not null default false,
  erstellt_at timestamptz not null default now(),
  check ((user_id is null) <> (name is null))
);
create unique index if not exists personen_markierungen_user_idx
  on personen_markierungen (user_id, wurzel_id) where user_id is not null;
create unique index if not exists personen_markierungen_name_idx
  on personen_markierungen (wurzel_id, lower(name)) where name is not null;

-- Wie viele Gesichter zu sehen waren (leer: noch nie nachgesehen).
alter table inhalt_auftraege add column if not exists gesichter int;

/* ---------- Mit der Datei gehen die Gesichtsdaten --------------------------- */

create or replace function gesicht_schloss()
returns bigint
language sql
stable
as $$
  select hashtextextended('gesicht:' || current_schema(), 0);
$$;

create or replace function gesicht_daten_loeschen(wurzel uuid, auch_markierungen boolean)
returns void
language plpgsql
as $$
begin
  -- Gegen gleichzeitiges Schreiben: Wer hier löscht, hält das Schloss geteilt
  -- (Löschende behindern sich nicht); wer Gesichtsdaten schreibt, braucht es
  -- allein, wartet aber nie darauf (`gesicht::schreiben_beginnen`).
  perform pg_advisory_xact_lock_shared(gesicht_schloss());
  delete from gesicht_funde where wurzel_id = wurzel;
  delete from gesicht_vorlagen where wurzel_id = wurzel;
  -- Auch die Zahl der Gesichter; ein laufendes Erfassen gilt damit als überholt.
  delete from inhalt_auftraege where wurzel_id = wurzel and stufe = 'gesicht';
  if auch_markierungen then
    delete from personen_markierungen where wurzel_id = wurzel;
  end if;
end;
$$;

-- Die letzte Fassung einer Datei ist weg, oder sie liegt jetzt im Tresor.
create or replace function gesicht_anhang_weg()
returns trigger
language plpgsql
as $$
declare
  wurzel uuid := coalesce(old.wurzel_id, old.id);
begin
  if tg_op = 'UPDATE'
     or not exists (select 1 from attachments a where a.wurzel_id = wurzel or a.id = wurzel) then
    perform gesicht_daten_loeschen(wurzel, true);
  end if;
  return null;
end;
$$;

drop trigger if exists gesicht_anhang_weg on attachments;
create trigger gesicht_anhang_weg after delete on attachments
  for each row execute function gesicht_anhang_weg();
drop trigger if exists gesicht_anhang_tresor on attachments;
create trigger gesicht_anhang_tresor after update of im_tresor on attachments
  for each row when (new.im_tresor and not old.im_tresor)
  execute function gesicht_anhang_weg();

create or replace function gesicht_verschluesselt()
returns trigger
language plpgsql
as $$
begin
  perform gesicht_daten_loeschen(new.wurzel_id, true);
  return null;
end;
$$;

drop trigger if exists gesicht_verschluesselt on e2e_dateien;
create trigger gesicht_verschluesselt after insert or update of zustand on e2e_dateien
  for each row when (new.zustand = 'verschluesselt')
  execute function gesicht_verschluesselt();

-- Von der Kontextsuche ausgenommen: einzeln …
create or replace function gesicht_ausgenommen()
returns trigger
language plpgsql
as $$
begin
  perform gesicht_daten_loeschen(new.wurzel_id, false);
  return null;
end;
$$;

drop trigger if exists gesicht_ausgenommen on datei_suche_aus;
create trigger gesicht_ausgenommen after insert or update on datei_suche_aus
  for each row when (new.kontext)
  execute function gesicht_ausgenommen();

-- … oder „meine Dateien in dieser Sammlung“, auch wenn sie erst später
-- hineinkommen.
create or replace function gesicht_sammlung_ausgenommen()
returns trigger
language plpgsql
as $$
declare
  w uuid;
begin
  for w in
    select j.wurzel_id from inhalt_auftraege j
     where j.stufe = 'gesicht' and j.besitzer_id = new.user_id
    union
    select a.wurzel_id from attachments a
     where a.besitzer_id = new.user_id
       and (exists (select 1 from gesicht_funde f where f.wurzel_id = a.wurzel_id)
            or exists (select 1 from gesicht_vorlagen v where v.wurzel_id = a.wurzel_id))
  loop
    if not datei_inhalt_durchsuchbar(w, new.user_id) then
      perform gesicht_daten_loeschen(w, false);
    end if;
  end loop;
  return null;
end;
$$;

drop trigger if exists gesicht_sammlung_ausgenommen on sammlung_suche_aus;
create trigger gesicht_sammlung_ausgenommen after insert or update on sammlung_suche_aus
  for each row when (new.kontext)
  execute function gesicht_sammlung_ausgenommen();

create or replace function gesicht_abgelegt()
returns trigger
language plpgsql
as $$
declare
  a record;
begin
  if exists (select 1 from sammlung_suche_aus s
              where s.collection_id = new.collection_id and s.kontext) then
    select coalesce(x.wurzel_id, x.id) as wurzel, x.besitzer_id into a
      from attachments x where x.id = new.attachment_id;
    if a.wurzel is not null and not datei_inhalt_durchsuchbar(a.wurzel, a.besitzer_id) then
      perform gesicht_daten_loeschen(a.wurzel, false);
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists gesicht_abgelegt on collection_items;
create trigger gesicht_abgelegt
  after insert or update of collection_id, attachment_id, deleted_at on collection_items
  for each row execute function gesicht_abgelegt();
