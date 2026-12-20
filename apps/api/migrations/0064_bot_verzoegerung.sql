-- Bots: „Verzögerung“ – ein später fortgesetzter Lauf. Wie „erinnern“ in
-- `bot_auftraege`, zusätzlich mit Regel, Fortsetzungspunkt (`nach:<id>`
-- bzw. nächster Knoten) und dem Ereignis (Person, Text, Argumente …).
alter table bot_auftraege add column if not exists regel_id text;
alter table bot_auftraege add column if not exists knoten_id text;
alter table bot_auftraege add column if not exists kontext jsonb;
