-- Der Tresor: eine feste, immer verschlüsselte Sammlung je Person.
--
-- `collections.art = 'tresor'`, angelegt wie „Meine Uploads“. Nur die
-- Besitzerin sieht ihn – Admins weder Inhalt noch Dateinamen (die stehen
-- ohnehin nur im verschlüsselten Päckchen).
--
--   * Immer Ende-zu-Ende: Der Server nimmt hier nur Dateien an, die das Gerät
--     verschlüsselt hat (undurchsichtig, ohne Vorschau). Der Tresorschlüssel
--     ist der Schlüssel der (einzigen) Epoche der Sammlung. Ohne Schloss liegt
--     er wie jeder Sammlungsschlüssel für das Konto verpackt da
--     (`e2e_sammlung_schluessel`); MIT Schloss nur in den Hüllen hier
--     (Passwort, Passkeys, auf Wunsch Wiederherstellungsschlüssel).
--   * Nicht teilbar: `attachments.im_tresor` markiert die Familie, sobald sie
--     im Tresor liegt. Auslöser lehnen jeden Weg nach draussen ab – andere
--     Sammlung, Nachricht, Weiterleiten (`quelle_id`), Termin, Rechte,
--     bearbeitete Fassung, Sticker, Profil- und Chatbilder.
--   * Nie durchsuchbar: `datei_durchsuchbar` und `datei_inhalt_durchsuchbar`
--     sagen für Tresordateien immer nein; blinde Token und Kontopäckchen für
--     Tresordateien nimmt die Datenbank gar nicht erst an.
--   * Verwaltung: Admins können einen Tresor mit Begründung sperren (kein
--     Hoch- und Herunterladen) oder löschen – sehen aber nie hinein. Eine
--     Grenze je Instanz ist möglich (`tresor_grenze`, Vorgabe: keine).
--
-- Läuft in jedem Schema einer Instanz: `if not exists`, keine Schemanamen.
-- Schnell: eine Spalte mit konstantem Vorgabewert (kein Umbau), neue Tabellen.

alter table attachments add column if not exists im_tresor boolean not null default false;
create index if not exists attachments_im_tresor_idx
  on attachments (besitzer_id) where im_tresor;

do $$
begin
  -- Nur die Regel DIESER Tabelle (`conrelid`): Jede Instanz hat ihr eigenes
  -- Schema, der Name allein trifft sonst die Regel einer anderen Instanz.
  if exists (select 1 from pg_constraint
              where conname = 'collections_art_check'
                and conrelid = 'collections'::regclass
                and pg_get_constraintdef(oid) not like '%tresor%') then
    alter table collections drop constraint collections_art_check;
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'collections_art_check'
                    and conrelid = 'collections'::regclass) then
    alter table collections
      add constraint collections_art_check
      check (art in ('normal', 'chat', 'eigene', 'bearbeitet', 'tresor'));
  end if;
end;
$$;

create unique index if not exists collections_tresor_uidx
  on collections (created_by) where art = 'tresor' and deleted_at is null;

create or replace function eigene_sammlung_entfernen()
returns trigger
language plpgsql
as $$
begin
  delete from collections where art in ('eigene', 'bearbeitet', 'tresor') and created_by = old.id;
  return old;
end;
$$;

-- Je Person: Schloss (Hüllen), automatische Sperre, Admin-Sperre.
create table if not exists tresor_sammlungen (
  user_id          uuid primary key references users (id) on delete cascade,
  collection_id    uuid references collections (id) on delete set null,
  eingerichtet_at  timestamptz,
  -- Passwort: PBKDF2-HMAC-SHA256 (Salz, Runden) → AES-GCM-Hülle des Schlüssels.
  pw_salz          text,
  pw_iterationen   integer,
  pw_huelle        text,
  -- Mit dem E2E-Wiederherstellungsschlüssel zurückholbar (optional) – samt
  -- Fingerabdruck der Kontosicherung, für die er galt (neue Sicherung = alt).
  wh_huelle        text,
  wh_sicherung     text,
  auto_sperre_min  integer not null default 5 check (auto_sperre_min between 1 and 60),
  gesperrt_at      timestamptz,
  gesperrt_grund   text,
  gesperrt_von     uuid,
  geaendert_at     timestamptz not null default now()
);

create table if not exists tresor_passkeys (
  id             uuid primary key,
  user_id        uuid not null references users (id) on delete cascade,
  credential_id  text not null,
  prf_salz       text not null,
  huelle         text not null,
  name           text not null,
  erstellt_at    timestamptz not null default now(),
  unique (user_id, credential_id)
);

-- Jede herausgegebene Hülle ist ein Versuch – der Server zählt je Minute.
create table if not exists tresor_abrufe (
  user_id  uuid not null references users (id) on delete cascade,
  zeit     timestamptz not null default now()
);
create index if not exists tresor_abrufe_idx on tresor_abrufe (user_id, zeit);

-- „Tresor je Person höchstens … GB“ – eine Zeile oder keine (= unbegrenzt).
create table if not exists tresor_grenze (
  id               boolean primary key default true check (id),
  hoechstens_bytes bigint check (hoechstens_bytes is null or hoechstens_bytes > 0),
  geaendert_von    uuid,
  geaendert_at     timestamptz not null default now()
);

-- Was die Verwaltung an einem Tresor getan hat – mit Pflichtbegründung.
create table if not exists tresor_protokoll (
  id        uuid primary key,
  user_id   uuid references users (id) on delete set null,
  aktion    text not null check (aktion in ('gesperrt', 'entsperrt', 'geloescht', 'grenze')),
  grund     text not null,
  von       uuid,
  zeit      timestamptz not null default now()
);
create index if not exists tresor_protokoll_user_idx on tresor_protokoll (user_id, zeit desc);

/* ---------- Regeln ---------------------------------------------------------- */

create or replace function datei_im_tresor(wurzel uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from attachments a
                  where (a.id = wurzel or a.wurzel_id = wurzel) and a.im_tresor);
$$;

-- Tresordateien sieht nur die Besitzerin – und auch sie nicht, solange ein
-- Admin den Tresor gesperrt hat.
create or replace function tresor_verwehrt(anhang uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from attachments a
                  where a.id = anhang and a.im_tresor
                    and (a.besitzer_id is distinct from betrachter
                         or exists (select 1 from tresor_sammlungen t
                                     where t.user_id = a.besitzer_id
                                       and t.gesperrt_at is not null)));
$$;

create or replace function darf_anhang_sehen(anhang uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from anhang_gruende(anhang, betrachter))
     and not tresor_verwehrt(anhang, betrachter);
$$;

-- Wie 0114, dazu: nie etwas aus dem Tresor.
create or replace function datei_durchsuchbar(wurzel uuid, besitzer uuid)
returns boolean
language sql
stable
as $$
  select not datei_ausgenommen(wurzel, besitzer, false) and not datei_im_tresor(wurzel);
$$;

create or replace function datei_inhalt_durchsuchbar(wurzel uuid, besitzer uuid)
returns boolean
language sql
stable
as $$
  select not datei_ausgenommen(wurzel, besitzer, true) and not datei_im_tresor(wurzel);
$$;

/* ---------- Riegel ---------------------------------------------------------- */

create or replace function tresor_raus_verboten()
returns void
language plpgsql
as $$
begin
  raise exception using errcode = 'IW403',
    message = 'Dateien aus dem Tresor lassen sich nicht teilen, weitergeben oder anderswo ablegen.';
end;
$$;

-- Hinein in den Tresor nur Eigenes, Verschlüsseltes, sonst nirgends Liegendes;
-- aus dem Tresor heraus nichts.
create or replace function tresor_ablage_pruefen()
returns trigger
language plpgsql
as $$
declare
  ziel_art text;
  ziel_von uuid;
  a record;
  familie uuid;
  grenze bigint;
  belegt bigint;
begin
  if tg_op = 'UPDATE'
     and new.collection_id = old.collection_id and new.attachment_id = old.attachment_id then
    return new;
  end if;
  select c.art, c.created_by into ziel_art, ziel_von from collections c where c.id = new.collection_id;
  select x.id, x.wurzel_id, x.besitzer_id, x.im_tresor, x.mime, x.file_name, x.kind,
         x.preview_data_url, x.message_id, x.quelle_id, x.size
    into a from attachments x where x.id = new.attachment_id;
  if a.id is null then
    return new;
  end if;
  familie := coalesce(a.wurzel_id, a.id);
  if ziel_art = 'tresor' then
    if a.besitzer_id is distinct from ziel_von then
      raise exception using errcode = 'IW403',
        message = 'In deinen Tresor kommen nur Dateien, die du selbst hineinlädst.';
    end if;
    if exists (select 1 from tresor_sammlungen t
                where t.user_id = ziel_von and t.gesperrt_at is not null) then
      raise exception using errcode = 'IW403',
        message = 'Dein Tresor ist von der Verwaltung gesperrt – Hochladen geht gerade nicht.';
    end if;
    if a.kind <> 'file' or a.mime <> 'application/octet-stream'
       or a.file_name is distinct from 'verschluesselt.bin' or a.preview_data_url is not null then
      raise exception using errcode = 'IW403',
        message = 'In den Tresor kommt nur, was dein Gerät verschlüsselt hat.';
    end if;
    if not a.im_tresor
       and (a.message_id is not null or a.quelle_id is not null
            or exists (select 1 from attachments f where f.wurzel_id = familie and f.id <> a.id)
            or exists (select 1 from collection_items i
                         join attachments f on f.id = i.attachment_id
                        where f.wurzel_id = familie and i.collection_id <> new.collection_id
                          and i.deleted_at is null)
            or exists (select 1 from event_attachments ea
                         join attachments f on f.id = ea.attachment_id
                        where f.wurzel_id = familie)) then
      raise exception using errcode = 'IW403',
        message = 'Eine Datei, die schon anderswo liegt, kommt nicht in den Tresor – lade sie direkt hinein.';
    end if;
    select g.hoechstens_bytes into grenze from tresor_grenze g where g.id;
    if grenze is not null and not a.im_tresor then
      select coalesce(sum(f.size), 0) into belegt
        from attachments f where f.besitzer_id = ziel_von and f.im_tresor;
      if belegt + a.size > grenze then
        raise exception using errcode = 'IW403',
          message = 'Dein Tresor ist voll – lösche etwas oder frag die Verwaltung nach mehr Platz.';
      end if;
    end if;
    update attachments set im_tresor = true where wurzel_id = familie and not im_tresor;
  elsif a.im_tresor then
    perform tresor_raus_verboten();
  end if;
  return new;
end;
$$;

drop trigger if exists tresor_ablage_pruefen on collection_items;
create trigger tresor_ablage_pruefen
  before insert or update of collection_id, attachment_id on collection_items
  for each row execute function tresor_ablage_pruefen();

-- Neue Fassungen (Weiterleiten, Teilen, Bearbeiten) und Nachrichten.
create or replace function tresor_anhang_pruefen()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.im_tresor := false;
    if (new.quelle_id is not null
        and exists (select 1 from attachments q where q.id = new.quelle_id and q.im_tresor))
       or (new.bearbeitet_aus is not null
           and exists (select 1 from attachments q where q.id = new.bearbeitet_aus and q.im_tresor)) then
      perform tresor_raus_verboten();
    end if;
    return new;
  end if;
  if new.im_tresor and new.message_id is not null
     and new.message_id is distinct from old.message_id then
    perform tresor_raus_verboten();
  end if;
  if new.bearbeitet_aus is not null and new.bearbeitet_aus is distinct from old.bearbeitet_aus
     and exists (select 1 from attachments q where q.id = new.bearbeitet_aus and q.im_tresor) then
    perform tresor_raus_verboten();
  end if;
  return new;
end;
$$;

drop trigger if exists tresor_anhang_pruefen on attachments;
create trigger tresor_anhang_pruefen
  before insert or update of message_id, bearbeitet_aus on attachments
  for each row execute function tresor_anhang_pruefen();

-- Eine Spalte, die auf einen Anhang zeigt (Name als Argument).
create or replace function tresor_riegel()
returns trigger
language plpgsql
as $$
declare
  anhang uuid;
begin
  anhang := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid;
  if anhang is not null
     and exists (select 1 from attachments a where a.id = anhang and a.im_tresor) then
    perform tresor_raus_verboten();
  end if;
  return new;
end;
$$;

drop trigger if exists tresor_riegel on event_attachments;
create trigger tresor_riegel before insert or update of attachment_id on event_attachments
  for each row execute function tresor_riegel('attachment_id');
drop trigger if exists tresor_riegel on stickers;
create trigger tresor_riegel before insert or update of attachment_id on stickers
  for each row execute function tresor_riegel('attachment_id');
drop trigger if exists tresor_riegel on kasse_buchungen;
create trigger tresor_riegel before insert or update of beleg_id on kasse_buchungen
  for each row execute function tresor_riegel('beleg_id');
drop trigger if exists tresor_riegel on inventar_gegenstaende;
create trigger tresor_riegel before insert or update of foto_id on inventar_gegenstaende
  for each row execute function tresor_riegel('foto_id');
drop trigger if exists tresor_riegel on users;
create trigger tresor_riegel before update of avatar_attachment_id on users
  for each row execute function tresor_riegel('avatar_attachment_id');
drop trigger if exists tresor_riegel on conversations;
create trigger tresor_riegel before update of avatar_attachment_id on conversations
  for each row execute function tresor_riegel('avatar_attachment_id');
drop trigger if exists tresor_riegel_hintergrund on conversations;
create trigger tresor_riegel_hintergrund before update of hintergrund_anhang on conversations
  for each row execute function tresor_riegel('hintergrund_anhang');
drop trigger if exists tresor_riegel on datei_bearbeitung;
create trigger tresor_riegel before insert on datei_bearbeitung
  for each row execute function tresor_riegel('aus_anhang');

-- Rechte an der Tresorsammlung oder an einem Eintrag darin: nie.
create or replace function tresor_recht_pruefen()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from collections c where c.id = new.collection_id and c.art = 'tresor')
     or exists (select 1 from collection_items i join collections c on c.id = i.collection_id
                 where i.id = new.item_id and c.art = 'tresor') then
    perform tresor_raus_verboten();
  end if;
  return new;
end;
$$;

drop trigger if exists tresor_recht_pruefen on collection_grants;
create trigger tresor_recht_pruefen before insert or update on collection_grants
  for each row execute function tresor_recht_pruefen();

-- Schlüssel und Suchindex: Für Tresordateien gibt es kein Kontopäckchen (es
-- ginge am Schloss vorbei) und keine blinden Token; den Tresorschlüssel
-- bekommt nur die Besitzerin, und mit Schloss gar nicht kontoverpackt.
create or replace function tresor_schluessel_pruefen()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'e2e_datei_schluessel' then
    if datei_im_tresor(new.wurzel_id) then
      raise exception using errcode = 'IW403',
        message = 'Tresordateien haben nur den Tresorschlüssel.';
    end if;
  elsif tg_table_name = 'e2e_datei_suchindex' then
    if exists (select 1 from collections c where c.id = new.collection_id and c.art = 'tresor') then
      raise exception using errcode = 'IW403', message = 'Der Tresor wird nie durchsucht.';
    end if;
  elsif tg_table_name = 'e2e_sammlung_schluessel' then
    if exists (select 1 from collections c
                where c.id = new.collection_id and c.art = 'tresor'
                  and (new.user_id is distinct from c.created_by
                       or exists (select 1 from tresor_sammlungen t
                                   where t.user_id = c.created_by
                                     and (t.pw_huelle is not null
                                          or exists (select 1 from tresor_passkeys p
                                                      where p.user_id = t.user_id))))) then
      raise exception using errcode = 'IW403',
        message = 'Der Schlüssel eines verschlossenen Tresors liegt nur hinter seinem Schloss.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists tresor_schluessel_pruefen on e2e_datei_schluessel;
create trigger tresor_schluessel_pruefen before insert or update on e2e_datei_schluessel
  for each row execute function tresor_schluessel_pruefen();
drop trigger if exists tresor_schluessel_pruefen on e2e_datei_suchindex;
create trigger tresor_schluessel_pruefen before insert on e2e_datei_suchindex
  for each row execute function tresor_schluessel_pruefen();
drop trigger if exists tresor_schluessel_pruefen on e2e_sammlung_schluessel;
create trigger tresor_schluessel_pruefen before insert or update on e2e_sammlung_schluessel
  for each row execute function tresor_schluessel_pruefen();
