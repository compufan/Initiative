-- Bots freier: Werte mit Ablaufdatum und Knöpfe unter Bot-Nachrichten.
--
-- * `bot_werte.ablauf` – „Wert merken … läuft ab nach“: Danach gilt der Wert
--   als nicht gesetzt (und wird beim nächsten Lauf des Bots gelöscht).
-- * `bot_knopf_klicks` – wer bei „nur einmal je Person“ schon gedrückt hat.
--   Der Primärschlüssel macht den Druck idempotent.
alter table bot_werte add column if not exists ablauf timestamptz;

create table if not exists bot_knopf_klicks (
  message_id uuid not null references messages(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  knopf int not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
