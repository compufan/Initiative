-- Zugriff je Bild: Besitzer, Familie, Verweis.
--
-- Bisher war jede weitergegebene Fassung (`quelle_id`) eine eigene Zeile mit
-- eigenem „Besitzer" – wer weitergab, wurde Hochladender der Kopie, und jeder
-- im Ziel-Chat sah sie. Damit konnte jemand, der ein Bild nur über eine
-- Sammlung sehen darf, es in einen beliebigen Chat stellen und so den Kreis
-- erweitern. Das soll nur die Person können, der das Bild gehört.
--
--   * `wurzel_id`   – die Familie: alle Fassungen desselben Bildes. Anders als
--                     `quelle_id` überlebt sie das Löschen des Originals.
--   * `besitzer_id` – wem das Bild gehört (wer es hochgeladen hat). Fassungen
--                     erben ihn vom Original.
--   * `gewaehrt`    – öffnet diese Fassung ihren Chat? Ja, wenn der Besitzer
--                     sie dort hineingestellt hat; nein bei einem blossen
--                     Verweis (jemand anderes stellt ein fremdes Bild ein).
--
-- Bestehende Zeilen behalten, was sie heute bedeuten: `gewaehrt = true`.

alter table attachments
  add column if not exists wurzel_id uuid,
  add column if not exists besitzer_id uuid references users (id) on delete set null,
  add column if not exists gewaehrt boolean not null default true;

update attachments set wurzel_id = coalesce(quelle_id, id) where wurzel_id is null;

update attachments a
   set besitzer_id = coalesce(
         (select r.uploader_id from attachments r where r.id = a.quelle_id),
         a.uploader_id)
 where a.besitzer_id is null;

create index if not exists attachments_wurzel_idx on attachments (wurzel_id);
create index if not exists attachments_verweis_idx on attachments (message_id) where not gewaehrt;

-- Herkunft beim Anlegen festhalten – an EINER Stelle für alle Wege
-- (Weiterleiten, Teilen, „Aus Sammlung"), damit kein Weg es vergessen kann.
create or replace function anhang_herkunft()
returns trigger
language plpgsql
as $$
declare
  quelle record;
begin
  if new.quelle_id is not null then
    select wurzel_id, besitzer_id into quelle from attachments where id = new.quelle_id;
    new.wurzel_id   := coalesce(quelle.wurzel_id, new.quelle_id);
    new.besitzer_id := quelle.besitzer_id;
    new.gewaehrt    := new.uploader_id is not null and new.uploader_id = quelle.besitzer_id;
  else
    new.wurzel_id   := new.id;
    new.besitzer_id := coalesce(new.besitzer_id, new.uploader_id);
    new.gewaehrt    := true;
  end if;
  return new;
end;
$$;

drop trigger if exists anhang_herkunft on attachments;
create trigger anhang_herkunft
  before insert on attachments
  for each row execute function anhang_herkunft();

-- Darf `betrachter` diesen Anhang sehen – und warum? Die EINE Regel.
--
-- Jede Zeile kommt mit Grund und Rang; die Rust-Seite nimmt die erste.
-- Gespräch, Sammlung und Einzelrecht gelten für die ganze Familie: Zugriff
-- ist eine Eigenschaft des Bildes, nicht der Zeile, an der man es gerade sieht.
-- Einmal ansehbare Medien liefert keiner dieser Wege aus.
create or replace function anhang_gruende(anhang uuid, betrachter uuid)
returns table (art text, bezug uuid, rang int)
language sql
stable
as $$
  with ziel as (
    select a.id, a.wurzel_id, a.besitzer_id
      from attachments a
     where a.id = anhang
       and not exists (select 1 from messages m
                        where m.id = a.message_id and m.metadata ->> 'einmalAnsehen' = 'true')
  ),
  familie as (
    select f.id, f.message_id, f.gewaehrt
      from attachments f join ziel z on f.wurzel_id = z.wurzel_id
  )
  select 'besitz', null::uuid, 0 from ziel z where z.besitzer_id = betrachter
  union all
  select 'gespraech', m.conversation_id, 1
    from familie f
    join messages m on m.id = f.message_id
    join conversation_members cm on cm.conversation_id = m.conversation_id
   where f.gewaehrt and cm.user_id = betrachter
     and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
  union all
  select 'profilbild', null::uuid, 2
    from ziel z join users u on u.avatar_attachment_id = z.id
  union all
  select 'gruppenbild', c.id, 3
    from ziel z
    join conversations c on c.avatar_attachment_id = z.id
    join conversation_members cm on cm.conversation_id = c.id
   where cm.user_id = betrachter
  union all
  select 'gruppenbild_link', c.id, 3
    from ziel z join conversations c on c.avatar_attachment_id = z.id
   where exists (select 1 from conversation_invites i
                  where i.conversation_id = c.id and i.revoked_at is null
                    and (i.expires_at is null or i.expires_at > now())
                    and (i.max_uses is null or i.uses < i.max_uses))
  union all
  select 'sticker_oeffentlich', null::uuid, 4
    from ziel z, stickers s join sticker_packs p on p.id = s.pack_id
   where z.id in (s.attachment_id, s.ton_attachment_id) and p.is_public
  union all
  select 'sticker_eigenes', null::uuid, 5
    from ziel z, stickers s join sticker_packs p on p.id = s.pack_id
   where z.id in (s.attachment_id, s.ton_attachment_id) and p.owner_id = betrachter
  union all
  select 'sticker_gespraech', m.conversation_id, 6
    from ziel z, stickers s
    join messages m on m.metadata ->> 'stickerId' = s.id::text
    join conversation_members cm on cm.conversation_id = m.conversation_id
   where z.id in (s.attachment_id, s.ton_attachment_id) and cm.user_id = betrachter
     and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
  union all
  select 'sammlung', i.collection_id, 7
    from familie f join collection_items i on i.attachment_id = f.id
   where i.deleted_at is null
     and i.collection_id in (select sichtbare_sammlungen(betrachter))
  union all
  select 'einzelrecht', null::uuid, 8
    from familie f
    join collection_items i on i.attachment_id = f.id
    join collection_grants g on g.item_id = i.id
   where i.deleted_at is null
     and (
       g.user_id = betrachter
       or (g.conversation_id is not null and exists (
             select 1 from conversation_members m
              where m.conversation_id = g.conversation_id and m.user_id = betrachter))
     )
  union all
  select 'termin', e.id, 9
    from ziel z
    join event_attachments ea on ea.attachment_id = z.id
    join calendar_events e on e.id = ea.event_id
   where e.created_by = betrachter
      or exists (select 1 from event_attendees t
                  where t.event_id = e.id and t.user_id = betrachter)
$$;

create or replace function darf_anhang_sehen(anhang uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from anhang_gruende(anhang, betrachter));
$$;
