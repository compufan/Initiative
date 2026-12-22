-- Ende-zu-Ende-Verschlüsselung, Stufe 5: Bots in verschlüsselten Chats.
--
-- Ein Bot bekommt ein eigenes Schlüsselpaar. Den privaten Schlüssel hält
-- der Server – verschlüsselt mit einem aus MEDIA_KEY (sonst JWT_SECRET)
-- abgeleiteten Schlüssel. Die Geräte verpacken jeden neuen Epochenschlüssel
-- auch für die aktiven Bots des Chats; der Bot liest damit eingehende
-- Nachrichten und schreibt verschlüsselt zurück. Kommt ein Bot dazu oder
-- geht, beginnt eine neue Epoche (wie bei Mitgliedern).

create table if not exists e2e_bot_konten (
  bot_id uuid primary key references bots(id) on delete cascade,
  ecdh_public text not null,
  privat bytea not null,
  erstellt_at timestamptz not null default now()
);

create table if not exists e2e_bot_chat_schluessel (
  conversation_id uuid not null,
  epoche integer not null,
  bot_id uuid not null references bots(id) on delete cascade,
  verpackt text not null,
  von_user_id uuid references users(id) on delete set null,
  erstellt_at timestamptz not null default now(),
  primary key (conversation_id, epoche, bot_id),
  foreign key (conversation_id, epoche)
    references e2e_epochen (conversation_id, epoche) on delete cascade
);

create or replace function e2e_bots_geaendert() returns trigger
language plpgsql as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    if tg_op = 'DELETE' or not new.aktiv
       or new.conversation_id is distinct from old.conversation_id then
      update e2e_chats set neu_noetig = true
       where conversation_id = old.conversation_id and an;
      delete from e2e_bot_chat_schluessel
       where bot_id = old.id and conversation_id = old.conversation_id;
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if new.aktiv and (tg_op = 'INSERT' or not old.aktiv
       or new.conversation_id is distinct from old.conversation_id) then
      update e2e_chats set neu_noetig = true
       where conversation_id = new.conversation_id and an;
    end if;
    return new;
  end if;
  return old;
end
$$;

drop trigger if exists e2e_bots_geaendert on bots;
create trigger e2e_bots_geaendert
  after insert or delete or update of aktiv, conversation_id on bots
  for each row execute function e2e_bots_geaendert();
