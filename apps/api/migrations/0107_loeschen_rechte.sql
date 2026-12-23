-- Löschen mit Rangordnung, Gruppe für alle löschen, verwaiste Chats.
--
-- # Wer eine fremde Nachricht gelöscht hat
--
-- Steht nicht in einer eigenen Spalte, sondern in `messages.metadata`
-- (`geloeschtVon`, `geloeschtRolle`) – dort, wo eine gelöschte Nachricht
-- ohnehin nur noch einen leeren Gegenstand trägt. Das ist reine Angabe über
-- den Vorgang, kein Inhalt: Auch in einem Ende-zu-Ende-verschlüsselten Chat
-- steht damit kein Klartext auf dem Server. Deshalb braucht es dafür keine
-- Änderung an der Tabelle.
--
-- # Verwaiste Chats
--
-- Ein Chat, in dem niemand mehr Mitglied ist (alle ausgetreten, alle Konten
-- gelöscht), erreicht niemand mehr – samt Nachrichten, Dateien, Terminen,
-- Kasse. `verwaist_seit` hält fest, seit wann; der Aufräumdienst
-- (`services::loeschen`) löscht ihn nach einer Schonfrist ganz.
--
-- Gesetzt von einem Auslöser an `conversation_members`, damit JEDER Weg
-- (Austritt, Entfernen, Konto löschen über die Kaskade) es mitbekommt, ohne
-- dass ein Handler daran denken muss. Wer wieder hinzukommt, hebt es auf.
--
-- Die Spalte ist leer angelegt (kein Umschreiben der Tabelle); das Nachtragen
-- für schon verwaiste Chats ist eine Anweisung über die Gespräche ohne
-- Mitglied – sie beginnen ihre Schonfrist mit dieser Migration.

alter table conversations add column if not exists verwaist_seit timestamptz;

create index if not exists conversations_verwaist_idx
  on conversations (verwaist_seit) where verwaist_seit is not null;

create or replace function gespraech_verwaist_pruefen()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    update conversations set verwaist_seit = null
     where id = new.conversation_id and verwaist_seit is not null;
    return new;
  end if;
  -- Nach dem Löschen eines Mitglieds: War es das letzte? (Wird das Gespräch
  -- selbst gerade gelöscht, trifft die Anweisung keine Zeile mehr.)
  if not exists (select 1 from conversation_members where conversation_id = old.conversation_id) then
    update conversations set verwaist_seit = now()
     where id = old.conversation_id and verwaist_seit is null;
  end if;
  return old;
end;
$$;

drop trigger if exists gespraech_verwaist on conversation_members;
create trigger gespraech_verwaist
  after insert or delete on conversation_members
  for each row execute function gespraech_verwaist_pruefen();

update conversations c set verwaist_seit = now()
 where c.verwaist_seit is null
   and not exists (select 1 from conversation_members m where m.conversation_id = c.id);
