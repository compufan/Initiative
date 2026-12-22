-- Review „Dateien 2“: Die Weitergabe-Sperre und das Zurückziehen halten auf
-- jedem Weg (Migration 0090).
--
-- # 1. Teilen einer Sammlung durch Mitbesitzer
--
-- Ein Sammlungseintrag galt nur dann als eingefroren, wenn ihn jemand, der
-- die Datei nicht weitergeben darf, abgelegt hatte oder wenn so jemandem die
-- Sammlung (ein Elternordner) gehörte. Wer aber nur MITBESITZT (Stufe „own“
-- über ein Recht), konnte die Sammlung neuen Leuten freigeben – und die sahen
-- die Datei, obwohl die Besitzerin ihm das Weitergeben verboten hatte. Ebenso
-- über Umwege: Er hängte die Sammlung unter einen weit geteilten Ordner, er
-- öffnete sie für alle im Chat (`member_level`), oder er gab einer dritten
-- Person „own“, die dann weiterteilte.
--
-- Jetzt zählt für eine beschränkte Datei (wer nicht im festgehaltenen Kreis
-- steht) nur ein Zugang zur Sammlung, den jemand eröffnet hat, der
-- weitergeben DARF und selbst rechtmässig dran ist (`datei_sammlungsweg_
-- erlaubt`): die Besitzerin, wer eine Sammlung der Kette angelegt hat, wer im
-- Kreis steht – und, Schritt für Schritt, wem so jemand „own“ gegeben hat.
-- Damit das für Umhängen und Chat-Öffnen geht, merkt sich eine Sammlung, wer
-- sie zuletzt umgehängt (`umgehaengt_von`) und wer sie für den Chat geöffnet
-- hat (`chatrecht_von`); leer heisst: wer sie angelegt hat.
--
-- # 2. Erneutes Weiterleiten in einen Chat, in dem zurückgezogen wurde
--
-- Unter „frei“ öffnet ein Verweis seinen Chat. Hatte die Besitzerin die
-- Freigabe in einem Chat zurückgezogen und stellte jemand anderes die Datei
-- dort erneut ein, war sie wieder für alle offen: Die Kopie entsteht ohne
-- Nachricht und kennt ihren Chat erst, wenn sie an die Nachricht gebunden
-- wird. Jetzt erbt sie dabei den Rückzug (`anhang_rueckzug_erben`), solange
-- im Chat keine offene Fassung der Besitzerin liegt. Die Besitzerin selbst
-- stellt neu ein oder gibt wieder frei, wie gehabt.
--
-- Wiederholbar und schnell: zwei leere Spalten, Funktionen, ein Auslöser.

alter table collections
  add column if not exists umgehaengt_von uuid references users (id) on delete set null,
  add column if not exists chatrecht_von uuid references users (id) on delete set null;

-- Gilt der Zugang von `betrachter` zur Sammlung dieses Eintrags für eine
-- weitergabe-beschränkte Datei? (Ob er im Kreis steht oder der Eintrag
-- eingefroren ist, prüft der Aufrufer.)
--
-- * Die Kette der Elternordner reisst an einem Glied ab, das jemand
--   umgehängt hat, der nicht weitergeben darf – was darüber liegt, öffnet
--   nichts.
-- * `berechtigt` sind die, die die Datei rechtmässig weitergeben: die
--   Besitzerin, wer eine Sammlung der Kette angelegt hat oder im Kreis steht,
--   und wem eine berechtigte Person „own“ an der Kette gegeben hat (selbst
--   oder über einen Chat) – jeweils nur, wenn diese Person weitergeben darf.
-- * Offen ist der Weg über die eigene Sammlung, über ein Recht, das eine
--   berechtigte Person vergeben hat, oder über den Chat der Sammlung, wenn
--   eine berechtigte Person ihn geöffnet hat.
--
-- Gerechnet wird das nur für Dateien mit Weitergabe-Sperre und nur für
-- Personen ausserhalb des Kreises; die Kette ist kurz (höchstens zehn
-- Ebenen), die Rechte hängen am Index `collection_grants_collection_idx`.
create or replace function datei_sammlungsweg_erlaubt(eintrag uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  with recursive datei as (
    select i.id as item_id, i.collection_id, a.wurzel_id, a.besitzer_id
      from collection_items i join attachments a on a.id = i.attachment_id
     where i.id = eintrag
  ),
  kette as (
    select c.id, c.parent_id, c.created_by, c.conversation_id, c.member_level,
           coalesce(c.umgehaengt_von, c.created_by) as umgehaengt_von,
           coalesce(c.chatrecht_von, c.created_by) as chatrecht_von
      from collections c join datei d on c.id = d.collection_id
     where c.deleted_at is null
    union all
    select c.id, c.parent_id, c.created_by, c.conversation_id, c.member_level,
           coalesce(c.umgehaengt_von, c.created_by),
           coalesce(c.chatrecht_von, c.created_by)
      from kette k
      join collections c on c.id = k.parent_id
      cross join datei d
     where c.deleted_at is null
       and not datei_weitergabe_verboten(d.wurzel_id, d.besitzer_id, k.umgehaengt_von)
  ),
  berechtigt (uid) as (
    select d.besitzer_id from datei d where d.besitzer_id is not null
    union
    select k.created_by
      from kette k cross join datei d
     where k.created_by is not null
       and not datei_weitergabe_verboten(d.wurzel_id, d.besitzer_id, k.created_by)
    union
    select z.user_id
      from datei d join datei_weitergabe_kreis z on z.item_id = d.item_id
     where not datei_weitergabe_verboten(d.wurzel_id, d.besitzer_id, z.user_id)
    union
    select coalesce(g.user_id, m.user_id)
      from berechtigt b
      join collection_grants g on g.granted_by = b.uid and g.level = 'own'
      join kette k on k.id = g.collection_id
      left join conversation_members m on m.conversation_id = g.conversation_id
      cross join datei d
     where coalesce(g.user_id, m.user_id) is not null
       and not datei_weitergabe_verboten(d.wurzel_id, d.besitzer_id, coalesce(g.user_id, m.user_id))
  )
  select exists (select 1 from kette k where k.created_by = betrachter)
      or exists (select 1
                   from kette k join collection_grants g on g.collection_id = k.id
                  where g.granted_by in (select uid from berechtigt)
                    and (g.user_id = betrachter
                         or (g.conversation_id is not null
                             and exists (select 1 from conversation_members m
                                          where m.conversation_id = g.conversation_id
                                            and m.user_id = betrachter))))
      or exists (select 1
                   from kette k
                   join conversation_members m
                     on m.conversation_id = k.conversation_id and m.user_id = betrachter
                  where k.member_level <> 'none'
                    and k.chatrecht_von in (select uid from berechtigt));
$$;

-- Wie 0090, nur der Sammlungsweg einer beschränkten Datei verlangt zusätzlich
-- einen erlaubten Zugang (siehe oben). Alle anderen Zweige unverändert.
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

-- Eine Fassung, die jemand anderes als die Besitzerin in einen Chat stellt,
-- in dem die Besitzerin die Freigabe zurückgezogen hat, ist dort ebenfalls
-- zurückgezogen – solange im Chat keine offene Fassung der Besitzerin liegt
-- (stellt sie selbst neu ein, gilt ihr neuer Entschluss). Greift, sobald die
-- Fassung an ihre Nachricht gebunden wird (Teilen, Weiterleiten) oder gleich
-- mit Nachricht angelegt wird. Läuft nach `anhang_herkunft` (Name), die beim
-- Anlegen `besitzer_id` und `wurzel_id` setzt. Zwei Nachschläge über die
-- Familie (`attachments_zurueckgezogen_idx`, `attachments_wurzel_idx`).
create or replace function anhang_rueckzug_erben()
returns trigger
language plpgsql
as $$
declare
  chat uuid;
  rueckzug timestamptz;
begin
  if new.message_id is null
     or new.id = new.wurzel_id
     or new.zurueckgezogen_at is not null
     or (new.uploader_id is not null and new.uploader_id = new.besitzer_id)
     or (tg_op = 'UPDATE' and old.message_id is not distinct from new.message_id) then
    return new;
  end if;
  select m.conversation_id into chat from messages m where m.id = new.message_id;
  if chat is null then
    return new;
  end if;
  select max(f.zurueckgezogen_at) into rueckzug
    from attachments f join messages n on n.id = f.message_id
   where f.wurzel_id = new.wurzel_id and f.zurueckgezogen_at is not null
     and f.id <> new.id and n.conversation_id = chat;
  if rueckzug is not null
     and not exists (select 1 from attachments f join messages n on n.id = f.message_id
                      where f.wurzel_id = new.wurzel_id and f.id <> new.id
                        and f.geteilt and f.zurueckgezogen_at is null
                        and n.conversation_id = chat) then
    new.zurueckgezogen_at := rueckzug;
    new.gewaehrt := false;
  end if;
  return new;
end;
$$;

drop trigger if exists anhang_rueckzug_erben on attachments;
create trigger anhang_rueckzug_erben
  before insert or update of message_id on attachments
  for each row execute function anhang_rueckzug_erben();
