-- Jeder Chat ist zugleich eine Sammlung, und jede Person hat „Meine Uploads“.
--
-- Zwei neue Arten von Sammlungen neben den selbst angelegten (`art = 'normal'`):
--
--   * 'chat'   – genau eine je Gespräch (`conversation_id`). Wer im Chat ist,
--                sieht sie (`member_level = 'view'`, kein Besitzer). Ihr Inhalt
--                wird NICHT als Zeilen in `collection_items` geführt, sondern
--                beim Lesen aus den Nachrichten des Chats abgeleitet – mit
--                derselben Regel wie Verlauf und Medienübersicht
--                (`services::anhaenge::SICHTBAR`: Verlaufsgrenze `sieht_ab`,
--                gelöscht, abgelaufen, einmal ansehbar). Zugriff auf ein Bild
--                darin entsteht also ausschliesslich über den Chat-Weg von
--                `anhang_gruende` – die Sammlung öffnet nichts, was der Chat
--                nicht schon öffnet. Kopierte Rechte, die beim Beitritt
--                nachgetragen und beim Austritt eingesammelt werden müssten,
--                gibt es nicht.
--   * 'eigene' – „Meine Uploads“, genau eine je Person (`created_by`), nur für
--                sie sichtbar (`member_level = 'none'`). Inhalt ebenfalls
--                abgeleitet: alle Bilder/Dateien, deren Besitzerin sie ist
--                und die noch irgendwo liegen (Nachricht, Sammlung, Termin).
--
-- Die Dateien selbst liegen dabei nur einmal auf der Platte: Alles zeigt auf
-- dieselbe Anhangsfamilie (`wurzel_id`) und denselben `storage_key`.
--
-- Wiederholbar und ohne Umbau der Tabelle (die Spalte hat einen festen
-- Vorgabewert; Postgres schreibt dafür keine Zeile neu). Das Nachtragen ist
-- je eine Anweisung über Gespräche bzw. Konten – keine Schleife über Anhänge.

alter table collections
  add column if not exists art text not null default 'normal';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'collections_art_check') then
    alter table collections
      add constraint collections_art_check check (art in ('normal', 'chat', 'eigene'));
  end if;
end;
$$;

create unique index if not exists collections_chat_uidx
  on collections (conversation_id) where art = 'chat' and deleted_at is null;
create unique index if not exists collections_eigene_uidx
  on collections (created_by) where art = 'eigene' and deleted_at is null;

-- „Meine Uploads“ sucht nach Besitzerin; ohne Index wäre das ein Lauf über
-- alle Anhänge.
create index if not exists attachments_besitzer_idx on attachments (besitzer_id);

-- Anlegen an EINER Stelle für alle Wege (Gruppe, Direktchat, Einladung,
-- Seed), damit keiner es vergisst.
create or replace function chat_sammlung_anlegen()
returns trigger
language plpgsql
as $$
begin
  insert into collections (id, conversation_id, name, member_level, created_by, art)
  values (gen_random_uuid(), new.id, coalesce(nullif(new.title, ''), 'Chat'), 'view', null, 'chat')
  on conflict (conversation_id) where art = 'chat' and deleted_at is null do nothing;
  return new;
end;
$$;

drop trigger if exists chat_sammlung_anlegen on conversations;
create trigger chat_sammlung_anlegen
  after insert on conversations
  for each row execute function chat_sammlung_anlegen();

-- Verschwindet ein Chat, verschwindet seine Sammlung. VOR dem Löschen: Der
-- Fremdschlüssel setzte `conversation_id` sonst auf null, und übrig bliebe
-- eine Chat-Sammlung ohne Chat.
create or replace function chat_sammlung_entfernen()
returns trigger
language plpgsql
as $$
begin
  delete from collections where art = 'chat' and conversation_id = old.id;
  return old;
end;
$$;

drop trigger if exists chat_sammlung_entfernen on conversations;
create trigger chat_sammlung_entfernen
  before delete on conversations
  for each row execute function chat_sammlung_entfernen();

create or replace function eigene_sammlung_anlegen()
returns trigger
language plpgsql
as $$
begin
  insert into collections (id, name, member_level, created_by, art)
  values (gen_random_uuid(), 'Meine Uploads', 'none', new.id, 'eigene')
  on conflict (created_by) where art = 'eigene' and deleted_at is null do nothing;
  return new;
end;
$$;

drop trigger if exists eigene_sammlung_anlegen on users;
create trigger eigene_sammlung_anlegen
  after insert on users
  for each row execute function eigene_sammlung_anlegen();

-- Wird ein Konto gelöscht, geht „Meine Uploads“ mit (sonst bliebe eine
-- Sammlung ohne Besitzerin zurück, die niemand mehr sieht).
create or replace function eigene_sammlung_entfernen()
returns trigger
language plpgsql
as $$
begin
  delete from collections where art = 'eigene' and created_by = old.id;
  return old;
end;
$$;

drop trigger if exists eigene_sammlung_entfernen on users;
create trigger eigene_sammlung_entfernen
  before delete on users
  for each row execute function eigene_sammlung_entfernen();

-- Nachtragen für das, was es schon gibt.
insert into collections (id, conversation_id, name, member_level, created_by, art)
select gen_random_uuid(), c.id, coalesce(nullif(c.title, ''), 'Chat'), 'view', null, 'chat'
  from conversations c
 where not exists (select 1 from collections s
                    where s.art = 'chat' and s.conversation_id = c.id and s.deleted_at is null)
on conflict (conversation_id) where art = 'chat' and deleted_at is null do nothing;

insert into collections (id, name, member_level, created_by, art)
select gen_random_uuid(), 'Meine Uploads', 'none', u.id, 'eigene'
  from users u
 where not exists (select 1 from collections s
                    where s.art = 'eigene' and s.created_by = u.id and s.deleted_at is null)
on conflict (created_by) where art = 'eigene' and deleted_at is null do nothing;
