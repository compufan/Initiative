-- Mitteilungen zu Nachrichten, die noch hinausmüssen.
--
-- Bisher lebte eine Mitteilung nur im Arbeitsspeicher: Startete der Server in
-- den Sekunden bis zum Versand neu, war sie fort; antwortete der Push-Dienst
-- einmal nicht, gab es keinen zweiten Versuch; und wer die App eben erst
-- geschlossen hatte, galt noch als „hat den Chat offen“ und bekam nie eine.
--
-- Jetzt steht je Person und Nachricht eine Zeile hier, bis die Mitteilung
-- angenommen oder die Nachricht gelesen (oder gelöscht) ist. `geraete`: nur
-- noch diese Abos, bei den anderen kam sie an; leer heisst alle.
--
-- Wiederholbar; eine neue Tabelle, nichts Bestehendes wird angefasst.

create table if not exists push_warten (
  nachricht_id uuid not null references messages(id) on delete cascade,
  person       uuid not null references users(id) on delete cascade,
  chat         uuid not null references conversations(id) on delete cascade,
  payload      jsonb not null,
  geraete      uuid[],
  versuche     smallint not null default 0,
  faellig_at   timestamptz not null,
  erstellt_at  timestamptz not null default now(),
  primary key (nachricht_id, person)
);
create index if not exists push_warten_faellig_idx on push_warten (faellig_at);
create index if not exists push_warten_person_idx on push_warten (person);
create index if not exists push_warten_chat_idx on push_warten (chat);
