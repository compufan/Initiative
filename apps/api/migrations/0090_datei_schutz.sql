-- Besitz und Leihe, zu Ende gedacht: Die Besitzerin einer Datei sieht, wo sie
-- überall liegt und wer sie sieht – und kann jede Leihe zurücknehmen.
--
-- Wie in Rust: Eine Datei hat genau eine Besitzerin. Alle anderen haben sie
-- nur geliehen (über einen Chat, eine Sammlung, ein Einzelrecht, einen
-- Termin, die Kasse). Die Besitzerin kann
--
--   * die Datei ÜBERALL SPERREN (`datei_schutz.gesperrt`): niemand ausser ihr
--     sieht sie mehr, die Datei bleibt liegen und lässt sich entsperren;
--   * einzelnen Personen den Zugriff VERWEHREN (`datei_schutz_personen.
--     sehen_verwehrt`) – das schlägt JEDEN Weg, auch „frei“ (Modus C),
--     Chat-Sammlungen, Kasse, Termin, Profil- und Gruppenbild;
--   * die Freigabe in EINEM Chat zurückziehen (`attachments.zurueckgezogen_at`):
--     die Nachricht bleibt, zeigt aber „Freigabe zurückgezogen“;
--   * das WEITERGEBEN verbieten (`datei_schutz.weitergabe`): 'niemand' (ausser
--     ihr) oder 'liste' (nur die Personen mit `weitergabe_verboten`). Wer
--     davon betroffen ist, kann die Datei nicht in Chats stellen, nicht
--     weiterleiten, nicht in Sammlungen legen; teilt er eine Sammlung, in der
--     sie liegt, sehen sie die NEU Hinzugekommenen nicht
--     (`datei_weitergabe_kreis` hält fest, wer sie zu dem Zeitpunkt sah).
--
-- Alles gilt je Familie (`wurzel_id`) – Zugriff ist eine Eigenschaft der
-- Datei, nicht der Zeile, an der man sie gerade sieht.
--
-- # `gewaehrt` wird zum Zwischenspeicher
--
-- Bisher hiess `gewaehrt`: „die Besitzerin hat diese Fassung hier geteilt“ –
-- und jede Liste nahm das als Abkürzung: Eine gewährte Fassung sieht jeder im
-- Chat, ohne `darf_anhang_sehen` zu fragen (Verlauf, Medienübersicht, Suche,
-- Chat-Sammlung, Export, Ereignisse). Diese Abkürzungen bleiben, und damit
-- Sperre, Verweigerung und Zurückziehen an ihnen nicht vorbeilaufen, heisst
-- `gewaehrt` ab jetzt: „öffnet den Chat OHNE weitere Prüfung“ =
--   geteilt  UND  nicht zurückgezogen  UND  Familie ohne Sicht-Schutz.
-- Die alte Bedeutung steht in der neuen Spalte `geteilt`. Gepflegt wird
-- `gewaehrt` ausschliesslich hier in SQL (Auslöser), nie von Hand.
--
-- Wiederholbar und schnell: neue Spalten mit festem Vorgabewert (kein Umbau),
-- ein `update` nur über die Verweise (`not gewaehrt`, mit Index), neue leere
-- Tabellen.

alter table attachments
  add column if not exists geteilt boolean not null default true,
  add column if not exists zurueckgezogen_at timestamptz;

create table if not exists datei_schutz (
  wurzel_id   uuid primary key,
  besitzer_id uuid references users (id) on delete cascade,
  gesperrt    boolean not null default false,
  weitergabe  text not null default 'alle' check (weitergabe in ('alle', 'niemand', 'liste')),
  geaendert_at timestamptz not null default now()
);

create table if not exists datei_schutz_personen (
  wurzel_id           uuid not null references datei_schutz (wurzel_id) on delete cascade,
  user_id             uuid not null references users (id) on delete cascade,
  sehen_verwehrt      boolean not null default false,
  weitergabe_verboten boolean not null default false,
  geaendert_at        timestamptz not null default now(),
  primary key (wurzel_id, user_id)
);
create index if not exists datei_schutz_personen_user_idx on datei_schutz_personen (user_id);

-- Wer einen Sammlungseintrag einer weitergabe-beschränkten Datei sah, als er
-- „eingefroren“ wurde (siehe `datei_eintrag_eingefroren`).
create table if not exists datei_weitergabe_kreis (
  item_id uuid not null references collection_items (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  primary key (item_id, user_id)
);
create index if not exists datei_weitergabe_kreis_user_idx on datei_weitergabe_kreis (user_id);

-- Bestehende Verweise: `geteilt` = altes `gewaehrt` (nur diese Zeilen sind falsch).
update attachments a
   set geteilt = false
 where not a.gewaehrt and a.geteilt and a.zurueckgezogen_at is null
   and not exists (select 1 from datei_schutz s where s.wurzel_id = a.wurzel_id);

create index if not exists attachments_zurueckgezogen_idx
  on attachments (wurzel_id) where zurueckgezogen_at is not null;

/* ---------- Bausteine ------------------------------------------------------ */

-- Hat die Familie einen Sicht-Schutz (gesperrt oder jemand ausgeschlossen)?
-- Dann prüft jede Liste je Betrachter (`gewaehrt = false`).
create or replace function datei_sichtschutz(wurzel uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from datei_schutz s
                  where s.wurzel_id = wurzel
                    and (s.gesperrt
                         or exists (select 1 from datei_schutz_personen p
                                     where p.wurzel_id = wurzel and p.sehen_verwehrt)));
$$;

-- Ist `betrachter` von dieser Datei ausgeschlossen (Sperre oder Verweigerung)?
-- Die Besitzerin nie. Zwei Nachschläge über Primärschlüssel.
create or replace function datei_verwehrt(wurzel uuid, besitzer uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select betrachter is distinct from besitzer
     and exists (select 1 from datei_schutz s
                  where s.wurzel_id = wurzel
                    and (s.gesperrt
                         or exists (select 1 from datei_schutz_personen p
                                     where p.wurzel_id = wurzel and p.user_id = betrachter
                                       and p.sehen_verwehrt)));
$$;

-- Darf `wer` diese Datei NICHT an Dritte weitergeben?
create or replace function datei_weitergabe_verboten(wurzel uuid, besitzer uuid, wer uuid)
returns boolean
language sql
stable
as $$
  select wer is distinct from besitzer
     and exists (select 1 from datei_schutz s
                  where s.wurzel_id = wurzel
                    and (s.weitergabe = 'niemand'
                         or (s.weitergabe = 'liste'
                             and exists (select 1 from datei_schutz_personen p
                                          where p.wurzel_id = wurzel and p.user_id = wer
                                            and p.weitergabe_verboten))));
$$;

-- Die Sammlung und alle Elternordner – wer sie angelegt hat.
create or replace function sammlung_kette(sammlung uuid)
returns table (id uuid, created_by uuid)
language sql
stable
as $$
  with recursive kette as (
    select c.id, c.parent_id, c.created_by from collections c where c.id = sammlung
    union all
    select c.id, c.parent_id, c.created_by from collections c join kette k on c.id = k.parent_id
  )
  select id, created_by from kette;
$$;

-- Ist dieser Sammlungseintrag eingefroren? Ja, wenn ihn eine Person, die die
-- Datei nicht weitergeben darf, abgelegt hat – oder wenn die Sammlung (oder
-- ein Elternordner) so einer Person gehört: Sie bestimmt, wer die Sammlung
-- sieht, und könnte die Datei sonst über das Teilen der Sammlung weitergeben.
-- Ein eingefrorener Eintrag gilt nur noch für `datei_weitergabe_kreis`.
create or replace function datei_eintrag_eingefroren(eintrag uuid)
returns boolean
language sql
stable
as $$
  select (i.added_by is distinct from a.besitzer_id
          and datei_weitergabe_verboten(a.wurzel_id, a.besitzer_id, i.added_by))
      or exists (select 1 from sammlung_kette(i.collection_id) k
                  where k.created_by is distinct from a.besitzer_id
                    and datei_weitergabe_verboten(a.wurzel_id, a.besitzer_id, k.created_by))
    from collection_items i join attachments a on a.id = i.attachment_id
   where i.id = eintrag;
$$;

-- `gewaehrt` einer Familie neu rechnen (nur Zeilen, die sich ändern).
create or replace function datei_gewaehrt_neu(wurzel uuid)
returns void
language sql
as $$
  update attachments a
     set gewaehrt = (a.geteilt and a.zurueckgezogen_at is null and not datei_sichtschutz(wurzel))
   where a.wurzel_id = wurzel
     and a.gewaehrt is distinct from
         (a.geteilt and a.zurueckgezogen_at is null and not datei_sichtschutz(wurzel));
$$;

create or replace function datei_schutz_geaendert()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform datei_gewaehrt_neu(old.wurzel_id);
    return old;
  end if;
  perform datei_gewaehrt_neu(new.wurzel_id);
  return new;
end;
$$;

drop trigger if exists datei_schutz_geaendert on datei_schutz;
create trigger datei_schutz_geaendert
  after insert or update or delete on datei_schutz
  for each row execute function datei_schutz_geaendert();

drop trigger if exists datei_schutz_personen_geaendert on datei_schutz_personen;
create trigger datei_schutz_personen_geaendert
  after insert or update or delete on datei_schutz_personen
  for each row execute function datei_schutz_geaendert();

/* ---------- Herkunft: an EINER Stelle für alle Wege ------------------------ */

-- Wie 0066, dazu:
--   * `geteilt` bekommt die alte Bedeutung von `gewaehrt`;
--   * eine neue Fassung einer geschützten Familie öffnet nichts ungeprüft;
--   * wer die Datei nicht weitergeben darf, legt keine neue Fassung an –
--     das deckt Teilen, Weiterleiten, „Aus Sammlung“ und jeden künftigen Weg,
--     der eine Fassung mit `quelle_id` anlegt (SQLSTATE IW403 → 403).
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
    new.geteilt     := new.uploader_id is not null and new.uploader_id = quelle.besitzer_id;
    if not new.geteilt
       and datei_weitergabe_verboten(new.wurzel_id, new.besitzer_id, new.uploader_id) then
      raise exception using
        errcode = 'IW403',
        message = 'Die Person, der diese Datei gehört, hat das Weitergeben gesperrt.';
    end if;
  else
    new.wurzel_id   := new.id;
    new.besitzer_id := coalesce(new.besitzer_id, new.uploader_id);
    new.geteilt     := true;
  end if;
  new.zurueckgezogen_at := null;
  new.gewaehrt := new.geteilt and not datei_sichtschutz(new.wurzel_id);
  return new;
end;
$$;

drop trigger if exists anhang_herkunft on attachments;
create trigger anhang_herkunft
  before insert on attachments
  for each row execute function anhang_herkunft();

/* ---------- Sammlungen: Weitergabe-Sperre ---------------------------------- */

-- Ablegen durch jemanden, der nicht weitergeben darf: abgewiesen. Wird ein
-- Eintrag einer beschränkten Datei angelegt, verschoben oder wiederbelebt,
-- hält der Kreis fest, wer die Sammlung JETZT sieht – nur diese Personen
-- sehen ihn, falls er eingefroren ist.
create or replace function datei_ablage_pruefen()
returns trigger
language plpgsql
as $$
declare
  datei record;
begin
  select a.wurzel_id, a.besitzer_id into datei from attachments a where a.id = new.attachment_id;
  if tg_op = 'INSERT'
     and new.added_by is distinct from datei.besitzer_id
     and datei_weitergabe_verboten(datei.wurzel_id, datei.besitzer_id, new.added_by) then
    raise exception using
      errcode = 'IW403',
      message = 'Die Person, der diese Datei gehört, hat das Weitergeben gesperrt.';
  end if;
  return new;
end;
$$;

drop trigger if exists datei_ablage_pruefen on collection_items;
create trigger datei_ablage_pruefen
  before insert on collection_items
  for each row execute function datei_ablage_pruefen();

create or replace function datei_ablage_kreis()
returns trigger
language plpgsql
as $$
begin
  if new.deleted_at is null
     and (tg_op = 'INSERT'
          or old.collection_id is distinct from new.collection_id
          or old.deleted_at is not null)
     and exists (select 1 from attachments a join datei_schutz s on s.wurzel_id = a.wurzel_id
                  where a.id = new.attachment_id and s.weitergabe <> 'alle') then
    insert into datei_weitergabe_kreis (item_id, user_id)
    select new.id, p from wer_sieht_sammlung(new.collection_id) p where p is not null
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists datei_ablage_kreis on collection_items;
create trigger datei_ablage_kreis
  after insert or update of collection_id, deleted_at on collection_items
  for each row execute function datei_ablage_kreis();

/* ---------- Die EINE Regel ------------------------------------------------- */

-- Alle Wege, auf denen `betrachter` die Datei bekäme – OHNE Besitz und ohne
-- Sperre/Verweigerung (die prüft `anhang_gruende`). Die Übersicht der
-- Besitzerin braucht genau das: „Anna käme über den Chat X dran, ist aber
-- ausgeschlossen.“
--
-- Zweige und Ränge wie 0082 (inkl. „frei“ und „kasse“). Neu:
--   * eine zurückgezogene Fassung öffnet ihren Chat nicht mehr;
--   * „frei“ öffnet einen Verweis nur, wenn dessen Urheber weitergeben darf;
--   * ein eingefrorener Sammlungseintrag gilt nur für seinen festgehaltenen
--     Kreis; ein Termin-Dokument nur, wenn es nicht von jemandem angehängt
--     wurde, der nicht weitergeben darf.
-- Ohne Schutzeintrag kostet das je Aufruf einen Primärschlüssel-Nachschlag.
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
          or not datei_eintrag_eingefroren(i.id))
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

-- Darf `betrachter` diesen Anhang sehen – und warum? Die EINE Regel (wie
-- 0066/0082, gleiche Arten und Ränge): Besitz, sonst jeder Weg aus
-- `anhang_wege` – es sei denn, die Besitzerin hat die Datei gesperrt oder
-- diese Person ausgeschlossen. Für die Besitzerin wird `anhang_wege` gar
-- nicht erst gerechnet.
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
$$;
