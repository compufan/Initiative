-- Abwesenheit in Ende-zu-Ende-verschlüsselten Chats.
--
-- Die automatische Antwort darf dort nicht im Klartext stehen, und der
-- Server kann sie nicht verschlüsseln (er hat keine Chat-Schlüssel). Deshalb
-- merkt er sich nur, WEM geantwortet werden soll; das Gerät der abwesenden
-- Person schickt die Antwort verschlüsselt, sobald es online ist. Bis dahin
-- steht im Chat nichts – auch kein Klartext-Hinweis, keine Mitteilung.
--
-- Wiederholbar.

create table if not exists abwesenheit_e2e_offen (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  message_id uuid not null references messages(id) on delete cascade,
  absender_id uuid references users(id) on delete cascade,
  erstellt_at timestamptz not null default now()
);
create index if not exists abwesenheit_e2e_offen_user_idx on abwesenheit_e2e_offen (user_id);
