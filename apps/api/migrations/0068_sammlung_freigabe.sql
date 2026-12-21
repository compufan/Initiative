-- Wer darf meine Bilder in Sammlungen legen? Eine Einstellung je Besitzer.
--
-- `settings.privacy.bilderInSammlungen` des BESITZERS entscheidet:
--
--   * 'nurIch' (Vorgabe) – nur der Besitzer legt ab. Jeder neue Eintrag ist
--     damit freigegeben: Wer die Sammlung sieht, sieht das Bild, auch wenn sie
--     später weiteren Leuten oder Chats geöffnet wird.
--   * 'ohneErweitern' – andere dürfen ablegen, wenn heute schon jede Person
--     mit Zugriff auf die Sammlung das Bild sehen darf. Wer die Sammlung
--     SPÄTER bekommt, sieht solche Einträge nicht, bis der Besitzer sie
--     freigibt („Für alle in dieser Sammlung freigeben“).
--   * 'frei' – wer das Bild sieht, darf es überall ablegen, und die Sammlung
--     öffnet es (auch für später Hinzugekommene).
--
-- Umsetzung: Ein Eintrag ist entweder `freigegeben` (vom Besitzer abgelegt,
-- unter 'frei' abgelegt oder vom Besitzer freigegeben) – dann gilt er für alle
-- in der Sammlung –, oder er gilt nur für die Personen, die beim Ablegen
-- schon Zugriff hatten. Diese Personen hält `collection_item_zugang` fest.
-- Ein Vergleich von Zeitstempeln (Freigabe der Sammlung vs. Eintrag) wäre
-- zu brüchig: Zugriff auf eine Sammlung entsteht auch über Chat-Mitgliedschaft,
-- Elternordner und `member_level`, und keiner davon trägt ein Datum.
--
-- Steht der Besitzer HEUTE auf 'frei', gelten auch seine nicht freigegebenen
-- Einträge für alle (Umschalten auf 'frei' gibt sie frei). Umschalten auf
-- 'nurIch' nimmt bestehende Einträge anderer nicht weg; es verhindert neue.

alter table collection_items
  add column if not exists freigegeben boolean not null default true;

create table if not exists collection_item_zugang (
  item_id uuid not null references collection_items (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  primary key (item_id, user_id)
);
create index if not exists collection_item_zugang_user_idx on collection_item_zugang (user_id);

-- Bestehende Einträge anderer: Wer sie heute sieht, behält sie; wer die
-- Sammlung später bekommt, nicht. Erst festhalten (alles noch freigegeben),
-- dann sperren.
insert into collection_item_zugang (item_id, user_id)
select i.id, p
  from collection_items i
  join attachments a on a.id = i.attachment_id,
       lateral wer_sieht_sammlung(i.collection_id) as p
 where i.deleted_at is null
   and i.added_by is distinct from a.besitzer_id
   and darf_anhang_sehen(a.id, p)
on conflict do nothing;

update collection_items i
   set freigegeben = false
  from attachments a
 where a.id = i.attachment_id
   and i.added_by is distinct from a.besitzer_id;

-- Gilt dieser Sammlungseintrag für `betrachter`? (Dass er die Sammlung sieht,
-- prüft der Aufrufer.)
create or replace function sammlungseintrag_offen(eintrag uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select i.freigegeben
      or exists (select 1 from attachments a join users u on u.id = a.besitzer_id
                  where a.id = i.attachment_id
                    and u.settings -> 'privacy' ->> 'bilderInSammlungen' = 'frei')
      or exists (select 1 from collection_item_zugang z
                  where z.item_id = i.id and z.user_id = betrachter)
    from collection_items i
   where i.id = eintrag;
$$;

-- Die EINE Regel aus 0066, im Sammlungsweg um die Freigabe ergänzt.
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
     and sammlungseintrag_offen(i.id, betrachter)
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
