-- Was aus den Mitteilungen einer Person wurde: verschickt, angekommen, gezeigt.
--
-- „Es kam keine Mitteilung“ liess sich bisher nicht nachprüfen: Nimmt der
-- Push-Dienst sie an, erfährt der Server nicht, ob das Gerät sie bekam. Der
-- Service Worker fragt vor dem Zeigen ohnehin nach (`/push/ungelesen`); diese
-- Frage ist zugleich die Empfangsbestätigung.
--
-- `bezug`: die Nachricht, sonst eine zufällige Kennung. Kein Inhalt. Nach
-- sieben Tagen gelöscht (`push::protokoll`). Wiederholbar.

create table if not exists push_protokoll (
  bezug          uuid not null,
  abo_id         uuid not null,
  person         uuid not null references users(id) on delete cascade,
  chat           uuid references conversations(id) on delete cascade,
  geraet         text,
  art            text not null,
  gesendet_at    timestamptz not null default now(),
  angenommen     boolean,
  grund          text,
  angekommen_at  timestamptz,
  gezeigt        boolean,
  primary key (bezug, abo_id)
);
create index if not exists push_protokoll_person_idx on push_protokoll (person, gesendet_at desc);
create index if not exists push_protokoll_chat_idx on push_protokoll (chat);
