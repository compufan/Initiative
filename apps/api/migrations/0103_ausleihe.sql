-- Ausleihe und Inventar je Chat: Gegenstände (Beamer, Bierbänke, Schlüssel)
-- mit Menge und Besitzer, Ausleihen mit Teilmengen, Reservierungen für einen
-- späteren Zeitraum, Rückgabe mit Bestätigung, Erinnerung und „überfällig“.
-- Neue Tabellen plus eine Fassung von `anhang_gruende` mit einem Zweig mehr:
-- läuft auf einem bestehenden Bestand sofort durch.

create table inventar_gegenstaende (
  id               uuid        primary key,
  conversation_id  uuid        not null references conversations(id) on delete cascade,
  name             text        not null check (char_length(name) between 1 and 120),
  beschreibung     text,
  kategorie        text,
  -- Wie viele gleiche Stücke (10 Bierbänke); ausgeliehen werden Teilmengen.
  menge            integer     not null default 1 check (menge between 1 and 9999),
  lagerort         text,
  -- Ein Mitglied – oder null: Der Gegenstand gehört der Gruppe, dann
  -- verwalten ihn die Admins. Wird das Konto gelöscht, fällt er an die Gruppe.
  besitzer_id      uuid        references users(id) on delete set null,
  zustand          text,
  -- Ein eigenes Bild dessen, der es setzt; sichtbar für die Mitglieder des
  -- Chats (Zweig „inventar“ in `anhang_gruende` unten).
  foto_id          uuid        references attachments(id) on delete set null,
  created_by       uuid        references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index inventar_gegenstaende_chat_idx on inventar_gegenstaende (conversation_id, name);
create index inventar_gegenstaende_foto_idx on inventar_gegenstaende (foto_id) where foto_id is not null;

create table inventar_ausleihen (
  id                     uuid        primary key,
  gegenstand_id          uuid        not null references inventar_gegenstaende(id) on delete cascade,
  entleiher_id           uuid        references users(id) on delete set null,
  menge                  integer     not null check (menge between 1 and 9999),
  -- angefragt → reserviert (Zeitraum in der Zukunft) → ausgeliehen →
  -- rueckgabe (gemeldet, wartet auf Bestätigung) → zurueck.
  -- abgelehnt / storniert schliessen eine Anfrage oder Reservierung.
  status                 text        not null check (status in
                           ('angefragt', 'reserviert', 'ausgeliehen', 'rueckgabe',
                            'zurueck', 'abgelehnt', 'storniert')),
  von                    timestamptz not null,
  -- Rückgabedatum; null = offen. Eine Reservierung hat immer eines.
  bis                    timestamptz,
  notiz                  text,
  rueckgabe_notiz        text,
  event_id               uuid        references calendar_events(id) on delete set null,
  angelegt_von           uuid        references users(id) on delete set null,
  bestaetigt_von         uuid        references users(id) on delete set null,
  bestaetigt_at          timestamptz,
  ausgegeben_at          timestamptz,
  rueckgabe_gemeldet_at  timestamptz,
  zurueck_at             timestamptz,
  zurueck_von            uuid        references users(id) on delete set null,
  zurueckgefordert_at    timestamptz,
  -- Für welches Rückgabedatum Erinnerung/Überfällig schon gemeldet wurden
  -- (wie bei den Aufgaben): genau einmal je Datum, auch mit mehreren Instanzen.
  erinnert_fuer          timestamptz,
  ueberfaellig_fuer      timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (bis is null or bis > von),
  check (status <> 'reserviert' or bis is not null)
);
create index inventar_ausleihen_gegenstand_idx on inventar_ausleihen (gegenstand_id, created_at desc);
create index inventar_ausleihen_offen_idx on inventar_ausleihen (gegenstand_id)
  where status in ('angefragt', 'reserviert', 'ausgeliehen', 'rueckgabe');
create index inventar_ausleihen_entleiher_idx on inventar_ausleihen (entleiher_id)
  where status in ('angefragt', 'reserviert', 'ausgeliehen', 'rueckgabe');
-- Der Takt sucht nur laufende Ausleihen mit Rückgabedatum.
create index inventar_ausleihen_bis_idx on inventar_ausleihen (bis)
  where status = 'ausgeliehen' and bis is not null;

-- Das Bild eines Gegenstands sehen die heutigen Mitglieder seines Chats (wie
-- den Beleg im Kassenbuch). Der Zweig steht in `anhang_gruende` (sonst wie
-- 0090) und nicht in `anhang_wege`: Die Wege-Funktion wird in den Reviews
-- der Dateien immer wieder neu gefasst, und jede Fassung ohne diesen Zweig
-- nähme den Mitgliedern das Bild still wieder weg. Sperre und Ausschluss
-- (`datei_verwehrt`) gelten auch hier.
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
$$;
