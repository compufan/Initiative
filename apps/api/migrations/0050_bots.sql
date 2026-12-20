-- Bots: „Wenn – dann“-Regeln je Chat (Stufe 1 des Baukastens).
--
-- # Warum kein Benutzerkonto je Bot
--
-- Eine Nachricht braucht einen Absender – aber ein Bot ist keine Person: Er
-- darf sich nicht anmelden, nicht in der Suche auftauchen, nicht als Kontakt
-- gelten und nicht als Person blockiert werden. Ein `users`-Eintrag hätte
-- das an rund fünfzig Stellen ausschliessen müssen, die heute `from users`
-- lesen. Stattdessen schreibt ein Bot mit `sender_id = null` und trägt seine
-- Kennung in `messages.bot_id`. Leere Absender kennt der Bestand schon
-- (gelöschte Konten): Ungelesen, Push und Liste behandeln sie richtig. Den
-- Namen an der Blase liefert `metadata.bot`.
--
-- # Tabellen
--
-- * `bots` – ein Bot gehört genau einem Chat. `regeln` ist das geprüfte JSON
--   (`services::bots::regeln`), `arten` die darin vorkommenden Auslöser, damit
--   ein Ereignis nur die Bots lädt, die darauf hören. `fehler_in_folge`
--   schaltet den Bot nach zu vielen Fehlern ab (`aktiv = false`, Grund in
--   `pausiert_grund`). `webhook_geheimnis` steht im Klartext, weil die
--   Oberfläche die Adresse wieder anzeigen soll; verglichen wird in
--   konstanter Zeit, neu erzeugen macht die alte Adresse sofort ungültig.
-- * `bot_werte` – Variablen je Bot und Bereich (`chat` oder eine Person),
--   auch Zähler und Anmeldelisten.
-- * `bot_laeufe` – das Laufprotokoll (die letzten Ausführungen je Bot).
-- * `bot_zeitplan` – der nächste Zeitpunkt je zeitgesteuerter Regel. Der
--   Dienst beansprucht fällige Zeilen mit `for update skip locked` und rückt
--   sie in DERSELBEN Transaktion vor, in der er die Nachrichten schreibt:
--   genau einmal, auch mit zwei Instanzen.
-- * `bot_erledigt` – „schon angesagt“ für alles, was der Dienst durch
--   Nachsehen findet (Termin angelegt/naht, Umfrage beendet, Ausgabe, Spiel,
--   Geburtstag). Der Eintrag entsteht in derselben Transaktion wie die
--   Ansage; der Primärschlüssel verhindert die zweite.
-- * `bot_auftraege` – später fällige Bot-Nachrichten („erinnern“).
-- * `bot_warten` – ein offener Gesprächsschritt („auf Antwort warten“) je
--   Bot, Chat und Person, mit Frist.
--
-- `conversations.bot_langsam_*`: der kurzzeitige langsame Modus, den ein
-- Moderations-Bot bei Spam einschaltet – getrennt von der Einstellung der
-- Admins, damit er von selbst wieder ausgeht und nichts überschreibt.
--
-- `users.geburtstag`: freiwillig, nur Tag und Monat („MM-TT“), sichtbar für
-- Kontakte (`privatsphaere::maskieren`).
--
-- Wiederholbar: Jede Anweisung prüft selbst, ob es sie schon gibt.

create table if not exists bots (
  id                 uuid primary key,
  conversation_id    uuid        not null references conversations (id) on delete cascade,
  created_by         uuid        references users (id) on delete set null,
  name               text        not null,
  vorlage            text,
  regeln             jsonb       not null default '{}'::jsonb,
  arten              text[]      not null default '{}',
  aktiv              boolean     not null default true,
  pausiert_grund     text,
  fehler_in_folge    integer     not null default 0,
  webhook_geheimnis  text        not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists bots_chat_idx on bots (conversation_id);
create index if not exists bots_created_by_idx on bots (created_by);

create table if not exists bot_werte (
  bot_id     uuid        not null references bots (id) on delete cascade,
  bereich    text        not null,
  schluessel text        not null,
  wert       jsonb       not null,
  updated_at timestamptz not null default now(),
  primary key (bot_id, bereich, schluessel)
);

create table if not exists bot_laeufe (
  id         uuid primary key,
  bot_id     uuid        not null references bots (id) on delete cascade,
  regel_id   text,
  ausloeser  text        not null,
  ergebnis   text        not null check (ergebnis in ('ok', 'fehler', 'uebersprungen', 'test')),
  meldung    text,
  created_at timestamptz not null default now()
);
create index if not exists bot_laeufe_bot_idx on bot_laeufe (bot_id, created_at desc);

create table if not exists bot_zeitplan (
  bot_id         uuid        not null references bots (id) on delete cascade,
  regel_id       text        not null,
  naechster      timestamptz not null,
  primary key (bot_id, regel_id)
);
create index if not exists bot_zeitplan_faellig_idx on bot_zeitplan (naechster);

create table if not exists bot_erledigt (
  bot_id     uuid        not null references bots (id) on delete cascade,
  schluessel text        not null,
  created_at timestamptz not null default now(),
  primary key (bot_id, schluessel)
);

create table if not exists bot_auftraege (
  id              uuid primary key,
  bot_id          uuid        not null references bots (id) on delete cascade,
  conversation_id uuid        not null references conversations (id) on delete cascade,
  faellig         timestamptz not null,
  text            text        not null,
  created_at      timestamptz not null default now()
);
create index if not exists bot_auftraege_faellig_idx on bot_auftraege (faellig);
create index if not exists bot_auftraege_bot_idx on bot_auftraege (bot_id);
create index if not exists bot_auftraege_chat_idx on bot_auftraege (conversation_id);

create table if not exists bot_warten (
  bot_id          uuid        not null references bots (id) on delete cascade,
  conversation_id uuid        not null references conversations (id) on delete cascade,
  user_id         uuid        not null references users (id) on delete cascade,
  regel_id        text        not null,
  knoten_id       text        not null,
  variable        text        not null,
  bis             timestamptz not null,
  primary key (bot_id, conversation_id, user_id)
);
create index if not exists bot_warten_chat_idx on bot_warten (conversation_id, user_id);
create index if not exists bot_warten_user_idx on bot_warten (user_id);

alter table messages add column if not exists bot_id uuid references bots (id) on delete set null;
create index if not exists messages_bot_idx on messages (bot_id, created_at) where bot_id is not null;

alter table conversations add column if not exists bot_langsam_bis timestamptz;
alter table conversations add column if not exists bot_langsam_s integer;

alter table users add column if not exists geburtstag text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'users_geburtstag_form') then
    alter table users add constraint users_geburtstag_form
      check (geburtstag is null
             or geburtstag ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
  end if;
end $$;
