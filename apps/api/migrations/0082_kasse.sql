-- Mitgliedsbeiträge und Kasse – je Gruppenchat, neben den Ausgaben.
--
-- Nur neue Tabellen und eine neu gefasste Funktion (`anhang_gruende`): läuft
-- auf einem bestehenden Bestand sofort durch, ohne Daten umzuschreiben.
--
-- Beträge in Cent (bigint), wie bei den Ausgaben. Welche Zeiträume jemand
-- schuldet und was eine Zahlung abdeckt, steht NICHT in der Datenbank: Das
-- rechnet `services::kasse` beim Lesen aus Regel, Ausnahmen und Zahlungen.
-- Ändert der Kassenwart eine Regel, stimmt damit sofort jedes Konto, ohne
-- dass gespeicherte Soll-Zeilen nachgetragen werden müssten.

/* ---------- Einstellungen und Kassenwarte ---------------------------------- */

create table if not exists kasse_einstellungen (
  conversation_id          uuid        primary key references conversations(id) on delete cascade,
  -- Sehen Mitglieder, wer bezahlt hat? Voreinstellung: nein – nur Kassenwart
  -- und Admins sehen fremde Konten, jedes Mitglied sein eigenes.
  mitglieder_sehen_status  boolean     not null default false,
  -- Sehen Mitglieder das Kassenbuch (Einnahmen, Ausgaben, Kassenstand)?
  -- Beitragszahlungen stehen dort ohne Namen, solange der Schalter oben aus ist.
  kassenbuch_fuer_mitglieder boolean   not null default true,
  -- Erinnern so viele Tage nach Fälligkeit; null = gar nicht.
  erinnern_tage            integer     check (erinnern_tage is null or erinnern_tage between 0 and 365),
  -- Zusätzlich zur Mitteilung eine Mail (nur bestätigte Adressen, und nur wer
  -- unter Einstellungen → E-Mails „Mitgliedsbeiträge“ an hat).
  erinnern_mail            boolean     not null default false,
  -- Wochenbericht an die Kassenwarte.
  wochenbericht            boolean     not null default false,
  -- Wann der nächste Wochenbericht frühestens geht (beansprucht im Takt).
  wochenbericht_ab         timestamptz,
  updated_at               timestamptz not null default now()
);

-- Wer die Kasse führt, ausser den Admins des Chats. Am Mitglied aufgehängt:
-- Wer den Chat verlässt, ist auch nicht mehr Kassenwart.
create table if not exists kasse_kassenwarte (
  conversation_id uuid        not null,
  user_id         uuid        not null,
  created_at      timestamptz not null default now(),
  primary key (conversation_id, user_id),
  foreign key (conversation_id, user_id)
    references conversation_members (conversation_id, user_id) on delete cascade
);

/* ---------- Beitragsregeln ------------------------------------------------- */

create table if not exists beitragsregeln (
  id              uuid        primary key,
  conversation_id uuid        not null references conversations(id) on delete cascade,
  name            text        not null,
  betrag_cents    bigint      not null check (betrag_cents > 0 and betrag_cents <= 1000000000000),
  currency        text        not null default 'EUR',
  -- monat, quartal, jahr: Zeiträume ab dem Monat von `beginn`;
  -- einmalig: ein einziger Betrag (Aufnahmegebühr).
  periode         text        not null check (periode in ('monat', 'quartal', 'jahr', 'einmalig')),
  beginn          date        not null,
  ende            date,
  -- Fällig am n-ten Tag des ersten Monats eines Zeitraums; der 31. heisst im
  -- Februar der 28. oder 29.
  faellig_tag     smallint    not null default 1 check (faellig_tag between 1 and 31),
  created_by      uuid        references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  archiviert_at   timestamptz,
  check (ende is null or ende >= beginn)
);
create index if not exists beitragsregeln_chat_idx on beitragsregeln (conversation_id);

-- Abweichungen je Mitglied: ermäßigt (eigener Betrag), befreit, anderer
-- Beginn/Ende (Eintritt, Austritt, Ruhen).
create table if not exists beitrag_mitglieder (
  regel_id     uuid        not null references beitragsregeln(id) on delete cascade,
  user_id      uuid        not null references users(id) on delete cascade,
  art          text        not null default 'normal' check (art in ('normal', 'ermaessigt', 'befreit')),
  betrag_cents bigint      check (betrag_cents is null or (betrag_cents > 0 and betrag_cents <= 1000000000000)),
  ab           date,
  bis          date,
  notiz        text,
  updated_at   timestamptz not null default now(),
  primary key (regel_id, user_id),
  check (art <> 'ermaessigt' or betrag_cents is not null)
);

/* ---------- Zahlungen ------------------------------------------------------ */

create table if not exists beitrag_zahlungen (
  id              uuid        primary key,
  conversation_id uuid        not null references conversations(id) on delete cascade,
  regel_id        uuid        not null references beitragsregeln(id) on delete cascade,
  -- Für wen gezahlt wurde.
  user_id         uuid        references users(id) on delete set null,
  betrag_cents    bigint      not null check (betrag_cents > 0 and betrag_cents <= 1000000000000),
  bezahlt_am      date        not null,
  methode         text        not null default 'bar'
                    check (methode in ('bar', 'ueberweisung', 'paypal', 'sonstiges')),
  notiz           text,
  -- Ausdrücklich genannte Zeiträume (Beginn des ersten und des letzten). Ohne:
  -- Die Zahlung deckt die ältesten offenen Zeiträume, ein Rest die nächsten.
  von_periode     date,
  bis_periode     date,
  -- bestaetigt: zählt. gemeldet: „Ich habe bezahlt“, wartet auf den
  -- Kassenwart. abgelehnt: zählt nicht, bleibt zur Nachvollziehbarkeit.
  status          text        not null default 'bestaetigt'
                    check (status in ('bestaetigt', 'gemeldet', 'abgelehnt')),
  erfasst_von     uuid        references users(id) on delete set null,
  bestaetigt_von  uuid        references users(id) on delete set null,
  bestaetigt_at   timestamptz,
  created_at      timestamptz not null default now(),
  check (bis_periode is null or (von_periode is not null and bis_periode >= von_periode))
);
create index if not exists beitrag_zahlungen_chat_idx on beitrag_zahlungen (conversation_id, user_id);
create index if not exists beitrag_zahlungen_regel_idx on beitrag_zahlungen (regel_id);

/* ---------- Kassenbuch ----------------------------------------------------- */

create table if not exists kasse_buchungen (
  id              uuid        primary key,
  conversation_id uuid        not null references conversations(id) on delete cascade,
  art             text        not null check (art in ('einnahme', 'ausgabe')),
  -- beitrag (nur über bestätigte Zahlungen), spende, einnahme (sonstige),
  -- ausgabe.
  kategorie       text        not null check (kategorie in ('beitrag', 'spende', 'einnahme', 'ausgabe')),
  betrag_cents    bigint      not null check (betrag_cents > 0 and betrag_cents <= 1000000000000),
  currency        text        not null default 'EUR',
  datum           date        not null,
  titel           text        not null,
  notiz           text,
  -- Von wem (Einnahme) bzw. an wen (Ausgabe), falls jemand aus dem Chat.
  person_id       uuid        references users(id) on delete set null,
  zahlung_id      uuid        unique references beitrag_zahlungen(id) on delete cascade,
  -- „Aus der Kasse bezahlt“: eine Ausgabe aus dem Ausgaben-Bereich.
  expense_id      uuid        references expenses(id) on delete set null,
  -- Beleg: ein hochgeladener Anhang. Sichtbar für die Mitglieder des Chats
  -- über `anhang_gruende` (Zweig „kasse“ unten).
  beleg_id        uuid        references attachments(id) on delete set null,
  erfasst_von     uuid        references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  check ((kategorie = 'ausgabe') = (art = 'ausgabe'))
);
create index if not exists kasse_buchungen_chat_idx on kasse_buchungen (conversation_id, datum);
create unique index if not exists kasse_buchungen_expense_uidx
  on kasse_buchungen (expense_id) where expense_id is not null;
create index if not exists kasse_buchungen_beleg_idx
  on kasse_buchungen (beleg_id) where beleg_id is not null;

/* ---------- Erinnert ------------------------------------------------------- */

-- Je Regel, Person, Zeitraum und Stufe höchstens eine Erinnerung – über alle
-- Instanzen (eingetragen wird, wer zuerst kommt).
create table if not exists beitrag_erinnert (
  regel_id   uuid        not null references beitragsregeln(id) on delete cascade,
  user_id    uuid        not null references users(id) on delete cascade,
  periode    date        not null,
  stufe      smallint    not null,
  at         timestamptz not null default now(),
  primary key (regel_id, user_id, periode, stufe)
);
create index if not exists beitrag_erinnert_at_idx on beitrag_erinnert (at);

/* ---------- Belege sehen --------------------------------------------------- */

-- Wie 0069, dazu ein Zweig: Ein Beleg im Kassenbuch ist für die Mitglieder
-- des Chats sichtbar, die das Kassenbuch sehen dürfen – heutige
-- Mitgliedschaft, genau dieser Anhang (wie beim Termin, nicht die Familie).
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
    select f.id, f.message_id,
           (f.gewaehrt or exists (select 1 from users u
                                   where u.id = f.besitzer_id
                                     and u.settings -> 'privacy' ->> 'bilderInSammlungen' = 'frei')) as gewaehrt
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
