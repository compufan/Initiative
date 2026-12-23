-- Der Hintergrund eines Chats – für alle im Chat gleich, mit eigenem Bild.
--
-- # Vorher und jetzt
--
-- Bis hierher war der Hintergrund eine persönliche Wahl je Mitglied
-- (`conversation_members.settings ->> 'hintergrund'`, nur eine Vorlage). Jetzt
-- gehört er dem Chat: Wer die Gruppeninfo ändern darf (im Direktchat beide),
-- stellt ihn für alle ein – eine Vorlage ODER ein eigenes Bild. Ohne beides
-- zeigt der Chat das Hintergrundbild aus der Verwaltung, wie bisher.
--
-- Die alten persönlichen Werte gehen: Wer sich „Salbei“ für sich gewählt hat,
-- hat nicht für alle entschieden. Die Chats beginnen also bei „Standard“.
--
-- # Das eigene Bild
--
-- Ein gewöhnlicher Anhang (eine Datei auf der Platte, keine Kopie) – meist
-- eigens dafür hochgeladen und im Editor zugeschnitten. Er gehört dann dem
-- Chat: Ersetzt oder zurückgesetzt wird nur DIESES Bild weggeräumt, und auch
-- das nur, wenn es nirgends sonst gebraucht wird (`anhang_anderswo_verwendet`).
-- Ein Bild aus einer Sammlung, das Profilbild, ein Bild eines anderen Chats –
-- das bleibt, der Chat lässt es nur los. Das Hintergrundbild der Verwaltung
-- liegt ohnehin nicht hier, sondern in `konten.instanz_bilder`.
--
-- Diese Datei läuft auch im Schema jeder weiteren Instanz (siehe 0109) –
-- deshalb überall `if not exists` und keine Schemanamen.

alter table conversations
  add column if not exists hintergrund text,
  add column if not exists hintergrund_anhang uuid references attachments (id) on delete set null,
  -- Wie stark das Bild abgedunkelt wird (Lesbarkeit), in Prozent.
  add column if not exists hintergrund_abdunkeln smallint not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'conversations_hintergrund_abdunkeln_bereich'
                    and conrelid = to_regclass('conversations')) then
    alter table conversations add constraint conversations_hintergrund_abdunkeln_bereich
      check (hintergrund_abdunkeln between 0 and 80);
  end if;
end;
$$;

comment on column conversations.hintergrund is
  'Vorlage des Chat-Hintergrunds (sand, salbei …) – für alle im Chat; null heisst Standard.';
comment on column conversations.hintergrund_anhang is
  'Eigenes Hintergrundbild des Chats; schliesst eine Vorlage aus.';

-- Vor jeder Auslieferung fragt `anhang_gruende` danach.
create index if not exists conversations_hintergrund_anhang_idx
  on conversations (hintergrund_anhang)
  where hintergrund_anhang is not null;

update conversation_members
   set settings = settings - 'hintergrund'
 where settings ? 'hintergrund';

-- Wird dieser Anhang noch irgendwo gebraucht?
--
-- Nicht als Liste von Hand: Die Fremdschlüssel auf `attachments` sagen es
-- selbst – Sammlungen, Profil- und Gruppenbilder, Sticker, Termine, Kasse,
-- Inventar, Fassungen (`quelle_id`), andere Chat-Hintergründe. Kommt
-- morgen eine Tabelle dazu, zählt sie hier mit, ohne dass jemand an diese
-- Stelle denken muss. Eine vergessene Zeile in einer Liste hiesse sonst: Ein
-- Sammlungsbild verschwindet, weil ein Chat seinen Hintergrund wechselt.
--
-- Dazu, was kein Fremdschlüssel ist: die Nachricht (`message_id` an der
-- Zeile selbst) und die Familie (`wurzel_id`, Migration 0066). Nicht dazu
-- zählt reine Buchführung über die Datei – wie oft sie aus der fernen Ablage
-- gelesen wurde (`anhang_lesen`, 0036) und wie sie hochkam
-- (`upload_sitzungen`, 0033): Das ist kein Gebrauch, und ein Bild bliebe
-- sonst für immer liegen, nur weil es einmal gelesen wurde.
create or replace function anhang_anderswo_verwendet(anhang uuid) returns boolean
language plpgsql
stable
as $$
declare
  verweis record;
  benutzt boolean;
begin
  if exists (select 1 from attachments
              where (id = anhang and message_id is not null)
                 or (wurzel_id = anhang and id <> anhang)) then
    return true;
  end if;
  for verweis in
    select c.conrelid::regclass as tabelle, a.attname as spalte
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.confrelid = to_regclass('attachments')
       and cardinality(c.conkey) = 1
       and c.conrelid is distinct from to_regclass('anhang_lesen')
       and c.conrelid is distinct from to_regclass('upload_sitzungen')
  loop
    execute format('select exists (select 1 from %s where %I = $1)', verweis.tabelle, verweis.spalte)
       into benutzt
      using anhang;
    if benutzt then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

-- Räumt das bisherige Bild eines Chats weg, wenn er es nicht mehr zeigt –
-- beim Ersetzen, beim Zurücksetzen und wenn der Chat selbst gelöscht wird.
-- Als Auslöser, damit kein Weg (API, Aufräumdienst, Löschen einer Instanz)
-- daran vorbeikommt. Die Bytes gehen über den Müll-Auslöser (0013/0020):
-- nur, wenn keine andere Zeile dieselbe Datei hält.
create or replace function chat_hintergrund_aufraeumen() returns trigger
language plpgsql
as $$
begin
  if old.hintergrund_anhang is not null
     and (tg_op = 'DELETE' or new.hintergrund_anhang is distinct from old.hintergrund_anhang)
     and not anhang_anderswo_verwendet(old.hintergrund_anhang) then
    delete from attachments where id = old.hintergrund_anhang;
  end if;
  return null;
end;
$$;

drop trigger if exists chat_hintergrund_aufraeumen on conversations;
create trigger chat_hintergrund_aufraeumen
  after update of hintergrund_anhang or delete on conversations
  for each row execute function chat_hintergrund_aufraeumen();

-- Wer das Bild sehen darf: wer heute im Chat ist. Dieselbe Regel wie das
-- Inventar (0103) – samt Sperre des Besitzers (`datei_verwehrt`, 0090).
-- Der Rest der Funktion ist unverändert aus 0103.
create or replace function anhang_gruende(anhang uuid, betrachter uuid)
returns table (art text, bezug uuid, rang int)
language sql
stable
as $$
  select 'besitz'::text, null::uuid, 0
    from attachments a
   where a.id = anhang and a.besitzer_id = betrachter
     and not exists (select 1 from messages m
                      where m.id = a.message_id and m.metadata ->> 'einmalAnsehen' = 'true')
  union all
  select w.art, w.bezug, w.rang
    from attachments a
    cross join lateral anhang_wege(a.id, betrachter) w
   where a.id = anhang
     and a.besitzer_id is distinct from betrachter
     and not datei_verwehrt(a.wurzel_id, a.besitzer_id, betrachter)
  union all
  select 'inventar', g.conversation_id, 11
    from attachments a
    join inventar_gegenstaende g on g.foto_id = a.id
    join conversation_members cm on cm.conversation_id = g.conversation_id
   where a.id = anhang
     and cm.user_id = betrachter
     and a.besitzer_id is distinct from betrachter
     and not datei_verwehrt(a.wurzel_id, a.besitzer_id, betrachter)
  union all
  select 'chathintergrund', c.id, 12
    from attachments a
    join conversations c on c.hintergrund_anhang = a.id
    join conversation_members cm on cm.conversation_id = c.id
   where a.id = anhang
     and cm.user_id = betrachter
     and a.besitzer_id is distinct from betrachter
     and not datei_verwehrt(a.wurzel_id, a.besitzer_id, betrachter)
$$;
