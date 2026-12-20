-- Bots, Aktion „E-Mail senden“: Buchführung für die Bremse.
--
-- WARUM eine eigene Tabelle statt `mail_ausgang` zu zählen: Die Warteschlange
-- weiss nicht, welcher Bot eine Mail eingereiht hat, und wird nach dem
-- Versand aufgeräumt. Hier steht je eingereihter Bot-Mail eine Zeile –
-- höchstens 10 je Bot und Tag, höchstens 3 je Empfänger und Tag (über alle
-- Bots), zusätzlich zur allgemeinen Mail-Bremse.
create table if not exists bot_mails (
  id          uuid        primary key,
  bot_id      uuid        not null references bots (id) on delete cascade,
  user_id     uuid        not null references users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists bot_mails_bot_idx on bot_mails (bot_id, created_at);
create index if not exists bot_mails_user_idx on bot_mails (user_id, created_at);
