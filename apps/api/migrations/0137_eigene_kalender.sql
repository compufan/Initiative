-- Persönliche Kalender-Abos: Ein Abo gehört entweder einer Gruppe oder genau
-- einer Person, und dann sieht es nur sie. Wiederholbar.
alter table kalender_abos alter column conversation_id drop not null;
alter table kalender_abos
  add column if not exists user_id uuid references users(id) on delete cascade;
alter table kalender_abos drop constraint if exists kalender_abos_gehoert_check;
alter table kalender_abos add constraint kalender_abos_gehoert_check
  check (num_nonnulls(conversation_id, user_id) = 1);
create unique index if not exists kalender_abos_person_url_idx
  on kalender_abos (user_id, url) where user_id is not null;

-- Ohne Gruppe gilt der Fremdschlüssel auf die Mitgliedschaft nicht (er enthält
-- dann null); aufgeräumt wird über das Abo.
alter table kalender_abo_erinnerungen alter column conversation_id drop not null;
