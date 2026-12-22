-- Ende-zu-Ende-Verschlüsselung, Stufe 2: verschlüsselte Chats.
--
-- Je Chat Schlüssel in EPOCHEN. Ein Gerät eines Mitglieds erzeugt den
-- Schlüssel einer Epoche und verpackt ihn für jedes Mitglied mit dessen
-- öffentlichem Kontoschlüssel (`e2e_chat_schluessel`), unterschrieben mit
-- seinem eigenen Signaturschlüssel. Der Server sieht nur die Päckchen.
--
-- Kommt jemand dazu oder geht jemand, braucht der Chat eine neue Epoche
-- (`neu_noetig`, gesetzt vom Auslöser unten – egal auf welchem Weg die
-- Mitgliedschaft entsteht oder endet). Das nächste sendende Gerät legt sie
-- an; bis dahin nimmt der Server keine verschlüsselte Nachricht in der alten
-- Epoche mehr an. So kann ein Gegangener nichts Neues mehr lesen, und ein
-- Neuer bekommt nur Schlüssel ab seinem Beitritt – passend zu `sieht_ab`.
-- Gibt eine Verwaltung den Verlauf frei, verpacken die anderen die älteren
-- Epochen nach (der Server sagt, wem welche fehlt, und prüft `sieht_ab`).
--
-- Abschalten wirkt nur für NEUE Nachrichten; was verschlüsselt ist, bleibt es.
--
-- Wiederholbar.

create table if not exists e2e_chats (
  conversation_id uuid primary key references conversations(id) on delete cascade,
  an boolean not null default true,
  seit timestamptz not null default now(),
  aus_seit timestamptz,
  epoche integer not null default 1,
  neu_noetig boolean not null default false,
  geaendert_von uuid references users(id) on delete set null
);

create table if not exists e2e_epochen (
  conversation_id uuid not null references conversations(id) on delete cascade,
  epoche integer not null,
  beginn timestamptz not null default now(),
  von_user_id uuid references users(id) on delete set null,
  primary key (conversation_id, epoche)
);

create table if not exists e2e_chat_schluessel (
  conversation_id uuid not null,
  epoche integer not null,
  user_id uuid not null references users(id) on delete cascade,
  verpackt text not null,
  von_user_id uuid not null references users(id) on delete cascade,
  signatur text not null,
  erstellt_at timestamptz not null default now(),
  primary key (conversation_id, epoche, user_id),
  foreign key (conversation_id, epoche)
    references e2e_epochen (conversation_id, epoche) on delete cascade
);
create index if not exists e2e_chat_schluessel_user_idx on e2e_chat_schluessel (user_id);

create or replace function e2e_mitglieder_geaendert() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    update e2e_chats set neu_noetig = true
     where conversation_id = old.conversation_id and an;
    -- Wer geht, braucht seine Päckchen nicht mehr.
    delete from e2e_chat_schluessel
     where conversation_id = old.conversation_id and user_id = old.user_id;
    return old;
  end if;
  update e2e_chats set neu_noetig = true
   where conversation_id = new.conversation_id and an;
  return new;
end
$$;

drop trigger if exists e2e_mitglieder_geaendert on conversation_members;
create trigger e2e_mitglieder_geaendert
  after insert or delete on conversation_members
  for each row execute function e2e_mitglieder_geaendert();
