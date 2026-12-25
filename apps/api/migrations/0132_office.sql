-- Word-, Excel- und PowerPoint-Dateien in der App bearbeiten (Collabora).
--
-- Bearbeitet wird die Datei selbst: Alle Fassungen einer Familie
-- (`wurzel_id`) zeigen danach auf den neuen Inhalt. `attachments.fassung`
-- zählt mit und steht in der Adresse, damit kein Gerät eine alte Fassung aus
-- seinem Zwischenspeicher zeigt.
--
-- `office_dateien`: ob andere mitbearbeiten dürfen (sonst nur die Besitzerin)
-- und wann zuletzt gespeichert wurde. `office_fassungen`: frühere Stände; ihr
-- Objekt kommt in den Müll, sobald die Zeile geht.
--
-- Wiederholbar; die neue Spalte hat einen festen Vorgabewert und schreibt
-- keine bestehende Zeile um.

alter table attachments add column if not exists fassung integer not null default 0;

create table if not exists office_dateien (
  wurzel_id        uuid primary key,
  mitbearbeiten    boolean not null default false,
  bearbeitet_at    timestamptz,
  bearbeitet_von   uuid references users(id) on delete set null
);

create table if not exists office_fassungen (
  id           uuid primary key,
  wurzel_id    uuid not null,
  storage_key  text not null,
  ablage       text not null,
  size         bigint not null,
  sha256       text,
  stand_at     timestamptz not null,
  person       uuid references users(id) on delete set null
);
create index if not exists office_fassungen_wurzel_idx on office_fassungen (wurzel_id, stand_at desc);
create index if not exists office_fassungen_key_idx on office_fassungen (storage_key);

create or replace function office_fassung_in_muell() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from attachments where storage_key = old.storage_key) then
    insert into storage_muell (storage_key, ablage) values (old.storage_key, old.ablage)
    on conflict (storage_key) do nothing;
  end if;
  return null;
end;
$$;
drop trigger if exists office_fassung_muell on office_fassungen;
create trigger office_fassung_muell after delete on office_fassungen
  for each row execute function office_fassung_in_muell();

-- Geht die letzte Fassung einer Datei, gehen ihre früheren Stände mit.
create or replace function office_familie_fort() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from office_dateien where wurzel_id = old.wurzel_id)
     and not exists (select 1 from attachments where wurzel_id = old.wurzel_id) then
    delete from office_fassungen where wurzel_id = old.wurzel_id;
    delete from office_dateien where wurzel_id = old.wurzel_id;
  end if;
  return null;
end;
$$;
drop trigger if exists attachments_office_fort on attachments;
create trigger attachments_office_fort after delete on attachments
  for each row when (old.wurzel_id is not null) execute function office_familie_fort();
