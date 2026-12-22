-- WhatsApp-Import: Absender zuordnen – beim Import und jederzeit später.
--
-- Bisher stand die Zuordnung „WhatsApp-Name → Mitglied“ nur in den
-- Nachrichten (`sender_id`), entschieden einmal beim Import. Jetzt hat jeder
-- Name eines Imports eine Zeile in `whatsapp_import_namen`; sie ist die
-- Wahrheit, die Nachrichten und Dateien folgen ihr:
--
--   * zugeordnet  → `messages.sender_id` = die Person, die Dateien der
--                   Nachrichten GEHÖREN ihr (`besitzer_id`, „Meine Uploads“,
--                   Sperren, Modus A/B/C – als hätte sie sie hochgeladen);
--   * offen       → Absender leer, `importiert.gast`, die Dateien gehören
--                   niemandem und liegen nur in der Chat-Sammlung.
--
-- Ein Name höchstens einer Person, eine Person höchstens einem Namen je
-- Import. Wer zugeordnet wurde und „Das bin ich nicht“ sagt, steht in
-- `whatsapp_import_abgelehnt` – andere ordnen ihn diesem Namen nicht wieder
-- zu (er selbst darf es, falls er sich vertan hat und es darf).
--
-- Die Dateien liegen dabei nie doppelt auf der Platte: Umgeschrieben wird nur,
-- wem die Zeilen der Familie gehören (`whatsapp_besitz_setzen`).
--
-- Wiederholbar und schnell: zwei neue Tabellen; das Nachtragen läuft nur über
-- importierte Nachrichten (Teilindex aus 0076).

create table if not exists whatsapp_import_namen (
  import_id      uuid        not null references whatsapp_importe (id) on delete cascade,
  name           text        not null,
  user_id        uuid        references users (id) on delete set null,
  zugeordnet_von uuid        references users (id) on delete set null,
  zugeordnet_at  timestamptz,
  primary key (import_id, name)
);
create unique index if not exists whatsapp_import_namen_person_uidx
  on whatsapp_import_namen (import_id, user_id) where user_id is not null;

create table if not exists whatsapp_import_abgelehnt (
  import_id    uuid        not null references whatsapp_importe (id) on delete cascade,
  name         text        not null,
  user_id      uuid        not null references users (id) on delete cascade,
  abgelehnt_at timestamptz not null default now(),
  primary key (import_id, name, user_id)
);

-- Wem eine Datei-Familie gehört, neu setzen (`neu` darf leer sein: niemand).
--
-- Die Wurzel (die beim Import hochgeladene Zeile) gilt danach als von `neu`
-- hochgeladen und geteilt. Alle anderen Fassungen – Weiterleitungen, Ablagen
-- in Sammlungen – sind genau dann „von der Besitzerin geteilt“, wenn `neu`
-- sie angelegt hat (dieselbe Regel wie `anhang_herkunft`). Sperren und
-- Ausschlüsse bleiben stehen und gehen an `neu` über: Ein Wechsel öffnet nie
-- etwas, das jemand geschlossen hat. Was nur die Besitzerin darf (Übersicht,
-- Sperre, Ausschluss, Weitergabe-Sperre – Migration 0090), hängt überall an
-- `besitzer_id` und folgt damit von selbst. Die Weitergabe-Auslöser aus 0090
-- prüfen nur neu angelegte Zeilen; dieses Umschreiben legt keine an.
create or replace function whatsapp_besitz_setzen(wurzel uuid, neu uuid)
returns void
language sql
as $$
  update attachments a
     set besitzer_id = neu,
         uploader_id = case when a.id = wurzel then neu else a.uploader_id end,
         geteilt     = case when a.id = wurzel then true
                            else a.uploader_id is not null and a.uploader_id = neu end
   where a.wurzel_id = wurzel;
  update datei_schutz s
     set besitzer_id = neu, geaendert_at = now()
   where s.wurzel_id = wurzel and s.besitzer_id is distinct from neu;
  -- `gewaehrt` ist der Zwischenspeicher aus 0090 – neu rechnen, weil sich
  -- `geteilt` geändert haben kann.
  select datei_gewaehrt_neu(wurzel);
$$;

/* ---------- Bestehende Importe nachtragen ---------------------------------- */

-- Die Namen samt der Zuordnung, die der Import damals getroffen hat. Ordnete
-- er eine Person mehreren Namen zu, behält sie den ersten; die übrigen
-- Namen sind danach offen.
insert into whatsapp_import_namen (import_id, name, user_id, zugeordnet_von, zugeordnet_at)
select x.import_id, x.name,
       case when x.user_id is not null
                 and row_number() over (partition by x.import_id, x.user_id order by x.name) = 1
            then x.user_id end,
       case when x.user_id is not null then x.importer_id end,
       case when x.user_id is not null then x.created_at end
  from (
    select distinct on (i.id, m.metadata -> 'importiert' ->> 'name')
           i.id as import_id, m.metadata -> 'importiert' ->> 'name' as name,
           m.sender_id as user_id, i.importer_id, i.created_at
      from whatsapp_importe i
      join messages m
        on m.conversation_id = i.conversation_id
       and m.metadata ? 'importiert'
       and m.metadata -> 'importiert' ->> 'id' = i.id::text
     where m.type <> 'system'
       and coalesce(m.metadata -> 'importiert' ->> 'name', '') <> ''
     order by i.id, m.metadata -> 'importiert' ->> 'name', m.sender_id nulls last
  ) x
on conflict do nothing;

-- Nachrichten folgen der Tabelle (nur die, bei denen etwas abweicht).
update messages m
   set sender_id = n.user_id,
       metadata = case when n.user_id is null
                       then jsonb_set(m.metadata, '{importiert,gast}', 'true'::jsonb)
                       else m.metadata #- '{importiert,gast}' end
  from whatsapp_importe i
  join whatsapp_import_namen n on n.import_id = i.id
 where m.conversation_id = i.conversation_id
   and m.metadata ? 'importiert'
   and m.metadata -> 'importiert' ->> 'id' = i.id::text
   and m.metadata -> 'importiert' ->> 'name' = n.name
   and m.type <> 'system'
   and m.sender_id is distinct from n.user_id;

-- Dateien gehören, wem die Nachricht zugeordnet ist – bisher immer der
-- Person, die importiert hat.
do $$
declare
  zeile record;
begin
  for zeile in
    select a.id, m.sender_id
      from messages m
      join attachments a on a.message_id = m.id and a.id = a.wurzel_id
     where m.metadata ? 'importiert'
       and m.type <> 'system'
       and m.deleted_at is null
       and a.besitzer_id is distinct from m.sender_id
  loop
    perform whatsapp_besitz_setzen(zeile.id, zeile.sender_id);
  end loop;
end;
$$;
