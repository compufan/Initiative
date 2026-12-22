-- Review „Dateien 2“, Nachtrag 2: Auch wer über eine Terminfindung
-- hinzukommt, öffnet ein beschränktes Termin-Dokument nur, wenn ihn jemand
-- mit Weitergaberecht aufgenommen hat (Migration 0101).
--
-- Bestätigt ein Gruppen-Admin eine Terminabstimmung, nimmt er Abstimmende
-- ohne Teilnehmerzeile als Gäste auf (`confirm_event`). Bisher zählte für
-- beschränkte Dateien nur, ob der ERSTELLER weitergeben darf – ein Admin,
-- dem die Besitzerin das Weitergeben verboten hat, öffnete ihr Dokument so
-- für neue Leute. Jetzt merkt sich jede Teilnehmerzeile, wer sie angelegt
-- hat (`eingeladen_von`; leer heisst: wer den Termin angelegt hat – das
-- Einladen selbst darf nur er). Für eine beschränkte Datei gilt ein Gast nur,
-- wenn diese Person weitergeben darf, oder wenn er im festgehaltenen Kreis
-- steht. Die Bedingung aus 0101 (Ersteller darf nicht weitergeben → nur der
-- Kreis) ist darin enthalten.
--
-- Wiederholbar und schnell: eine leere Spalte, die Wege-Funktion mit dem
-- neuen Termin-Zweig (Nachschlag über den Primärschlüssel der Teilnehmer).

alter table event_attendees
  add column if not exists eingeladen_von uuid references users (id) on delete set null;

-- Wie 0101; im Termin-Zweig zählt für eine beschränkte Datei, wer den Gast
-- aufgenommen hat.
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
          or exists (select 1 from datei_termin_kreis k
                      where k.eintrag_id = ea.id and k.user_id = betrachter)
          or (e.created_by = betrachter
              and not datei_weitergabe_verboten(z.wurzel_id, z.besitzer_id, e.created_by))
          or exists (select 1 from event_attendees t
                      where t.event_id = e.id and t.user_id = betrachter
                        and not datei_weitergabe_verboten(z.wurzel_id, z.besitzer_id,
                                                          coalesce(t.eingeladen_von, e.created_by))))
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
