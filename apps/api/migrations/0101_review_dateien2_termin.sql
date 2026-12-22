-- Review „Dateien 2“, Nachtrag: Die Weitergabe-Sperre hält auch über einen
-- Termin (Migration 0090/0098).
--
-- Hängt die Besitzerin ihre Datei an einen Termin, den jemand angelegt hat,
-- der sie nicht weitergeben darf, konnte er danach neue Gäste einladen – und
-- die sahen die Datei. Einladen darf nur, wer den Termin angelegt hat
-- (`nur_ersteller`). Darum gilt wie bei einer Sammlung, die so jemandem
-- gehört: Das Termin-Dokument einer beschränkten Datei ist dann
-- eingefroren und gilt nur für die, die es sahen, als es angehängt oder die
-- Weitergabe beschränkt wurde (`datei_termin_kreis`). Neue Gäste sehen es
-- erst, wenn die Besitzerin dem Ersteller das Weitergeben wieder erlaubt.
--
-- Wiederholbar und schnell: eine neue leere Tabelle, ein Auslöser, die
-- Wege-Funktion mit einer zusätzlichen Bedingung im Termin-Zweig.

create table if not exists datei_termin_kreis (
  eintrag_id uuid not null references event_attachments (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  primary key (eintrag_id, user_id)
);
create index if not exists datei_termin_kreis_user_idx on datei_termin_kreis (user_id);

-- Wird eine beschränkte Datei an einen Termin gehängt: festhalten, wer den
-- Termin JETZT sieht (Ersteller und Gäste).
create or replace function datei_termin_kreis_anlegen()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from attachments a join datei_schutz s on s.wurzel_id = a.wurzel_id
              where a.id = new.attachment_id and s.weitergabe <> 'alle') then
    insert into datei_termin_kreis (eintrag_id, user_id)
    select new.id, p
      from (select e.created_by as p from calendar_events e where e.id = new.event_id
            union
            select t.user_id from event_attendees t where t.event_id = new.event_id) x
     where p is not null
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists datei_termin_kreis_anlegen on event_attachments;
create trigger datei_termin_kreis_anlegen
  after insert on event_attachments
  for each row execute function datei_termin_kreis_anlegen();

-- Wie 0098; im Termin-Zweig zusätzlich: Hat jemand den Termin angelegt, der
-- nicht weitergeben darf, gilt das Dokument nur für seinen Kreis.
create or replace function anhang_wege(anhang uuid, betrachter uuid)
returns table (art text, bezug uuid, rang int)
language sql
stable
as $$
  with ziel as (
    select a.id, a.wurzel_id, a.besitzer_id,
           exists (select 1 from datei_schutz s
                    where s.wurzel_id = a.wurzel_id and s.weitergabe <> 'alle') as beschraenkt
      from attachments a
     where a.id = anhang
       and not exists (select 1 from messages m
                        where m.id = a.message_id and m.metadata ->> 'einmalAnsehen' = 'true')
  ),
  familie as (
    select f.id, f.message_id, z.beschraenkt,
           f.zurueckgezogen_at is null
           and (f.geteilt
                or (exists (select 1 from users u
                             where u.id = f.besitzer_id
                               and u.settings -> 'privacy' ->> 'bilderInSammlungen' = 'frei')
                    and not (z.beschraenkt
                             and datei_weitergabe_verboten(z.wurzel_id, z.besitzer_id, f.uploader_id))))
             as gewaehrt
      from attachments f join ziel z on f.wurzel_id = z.wurzel_id
  )
  select 'gespraech'::text, m.conversation_id, 1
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
     and (not f.beschraenkt
          or exists (select 1 from datei_weitergabe_kreis k
                      where k.item_id = i.id and k.user_id = betrachter)
          or (not datei_eintrag_eingefroren(i.id)
              and datei_sammlungsweg_erlaubt(i.id, betrachter)))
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
   where (e.created_by = betrachter
          or exists (select 1 from event_attendees t
                      where t.event_id = e.id and t.user_id = betrachter))
     and (not z.beschraenkt
          or ea.added_by is not distinct from z.besitzer_id
          or not datei_weitergabe_verboten(z.wurzel_id, z.besitzer_id, ea.added_by))
     and (not z.beschraenkt
          or not datei_weitergabe_verboten(z.wurzel_id, z.besitzer_id, e.created_by)
          or exists (select 1 from datei_termin_kreis k
                      where k.eintrag_id = ea.id and k.user_id = betrachter))
  union all
  select 'kasse', b.conversation_id, 10
    from ziel z
    join kasse_buchungen b on b.beleg_id = z.id
    join conversation_members cm on cm.conversation_id = b.conversation_id
   where cm.user_id = betrachter
     and (cm.role <> 'member'
          or exists (select 1 from kasse_kassenwarte k
                      where k.conversation_id = b.conversation_id and k.user_id = betrachter)
          or coalesce((select e.kassenbuch_fuer_mitglieder from kasse_einstellungen e
                        where e.conversation_id = b.conversation_id), true))
$$;
