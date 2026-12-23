-- Antwortstränge (Threads) in Gruppen und Rundmails an die Mitglieder.
--
-- # Stränge
--
-- Jede Nachricht kann einen Strang beginnen. Eine Antwort darin trägt die
-- Wurzel in `strang_id`. `im_verlauf = false` heisst: nur im Strang – der
-- Hauptverlauf, die Vorschauzeile der Chatliste und der Ungelesen-Zähler des
-- Chats übergehen sie. Mit „Auch im Chat senden“ steht sie zusätzlich im
-- Verlauf (`im_verlauf = true`).
--
-- Der konstante Default schreibt die Tabelle nicht um (seit Postgres 11 nur
-- ein Eintrag im Katalog), und die neue Spalte ist überall leer – die
-- Migration läuft auch bei grossen Verläufen in Sekunden durch. Alles
-- Bestehende bleibt, wie es war: Verlauf, keine Wurzel.
--
-- `on delete cascade`: Räumt der Dienst eine Wurzel weg (selbstlöschende
-- Nachrichten, gelöschter Chat), gehen ihre Antworten mit. Das gewöhnliche
-- Löschen setzt nur `deleted_at` – der Strang bleibt dann lesbar, die Wurzel
-- zeigt „gelöscht“.
--
-- `strang_teilnahmen`: wer einem Strang folgt (Verfasser der Wurzel, wer
-- antwortet oder darin erwähnt wird, wer „Strang folgen“ wählt) und bis wohin
-- er ihn gelesen hat. „Nicht mehr folgen“ setzt `folgt = false` und bleibt
-- so, bis die Person selbst wieder antwortet oder folgt.

alter table messages add column if not exists strang_id uuid references messages (id) on delete cascade;
alter table messages add column if not exists im_verlauf boolean not null default true;
create index if not exists messages_strang_idx on messages (strang_id, id) where strang_id is not null;

create table if not exists strang_teilnahmen (
  strang_id    uuid        not null references messages (id) on delete cascade,
  user_id      uuid        not null references users (id) on delete cascade,
  folgt        boolean     not null default true,
  gelesen_bis  uuid,
  geaendert_at timestamptz not null default now(),
  primary key (strang_id, user_id)
);
create index if not exists strang_teilnahmen_user_idx on strang_teilnahmen (user_id);

-- # Rundmails
--
-- Chat-Admins einer Gruppe (und Server-Admins) schicken eine Ankündigung per
-- Mail an die Mitglieder mit bestätigter Adresse. `rundmails` ist das
-- Protokoll, das die Admins des Chats sehen, und zugleich die Bremse (höchstens
-- drei je Chat und Tag, gezählt hier). `klartext_bestaetigt`: In einem
-- verschlüsselten Chat hat der Admin ausdrücklich bestätigt, dass der Text im
-- Klartext an den Server und per Mail hinausgeht.
--
-- `rundmail_abmeldungen`: wer Rundmails dieses Chats nicht mehr will (über
-- den Link in der Mail oder die Mitteilungen des Chats). Das Abbestellen für
-- alle Chats steht als Schalter `settings.mail.rundmails` am Konto.

create table if not exists rundmails (
  id                  uuid        primary key,
  conversation_id     uuid        not null references conversations (id) on delete cascade,
  absender_id         uuid        references users (id) on delete set null,
  betreff             text        not null,
  text                text        not null,
  empfaenger          integer     not null default 0,
  message_id          uuid        references messages (id) on delete set null,
  klartext_bestaetigt boolean     not null default false,
  created_at          timestamptz not null default now()
);
create index if not exists rundmails_chat_idx on rundmails (conversation_id, created_at desc);

create table if not exists rundmail_abmeldungen (
  conversation_id uuid        not null references conversations (id) on delete cascade,
  user_id         uuid        not null references users (id) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists rundmail_abmeldungen_user_idx on rundmail_abmeldungen (user_id);
