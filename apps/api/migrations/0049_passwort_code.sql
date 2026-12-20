-- Passwort zurücksetzen über einen Einmal-Code vom Admin.
--
-- # Warum
--
-- Es gibt keine E-Mail-Adresse und damit keinen Rücksetz-Link. Wer sein
-- Passwort vergessen hat und keine andere Sitzung und keinen Passkey mehr
-- hat, war bisher ausgesperrt. Jetzt erzeugt ein Admin einen Code, gibt ihn
-- persönlich weiter, und das Mitglied setzt damit selbst ein neues Passwort.
-- Der Admin erfährt das neue Passwort nie.
--
-- # `passwort_codes`
--
-- Ein Code je Konto (Primärschlüssel `user_id`): Ein neuer ersetzt den alten.
-- Gespeichert wird nur der SHA-256 des Codes – wer die Datenbank liest, kann
-- ihn nicht einlösen. Der Code hat 60 Bit Zufall und gilt 24 Stunden; dafür
-- genügt ein schneller Hash, die Bremse an der Einlösung tut den Rest.
--
-- # `passwort_code_protokoll`
--
-- Wer hat wann für wen einen Code erzeugt, zurückgezogen oder eingelöst.
-- `admin_id` bleibt bei der Einlösung leer (das tut das Mitglied selbst).
--
-- # `users.passwort_code_hinweis`
--
-- Zeitpunkt der letzten Rücksetzung per Admin-Code, solange das Konto ihn
-- noch nicht gesehen hat. Die nächste Anmeldung liefert ihn einmal aus und
-- leert ihn.
--
-- Wiederholbar: Jede Anweisung prüft selbst, ob es sie schon gibt.

create table if not exists passwort_codes (
  user_id uuid primary key references users (id) on delete cascade,
  code_hash text not null,
  erstellt_von uuid references users (id) on delete set null,
  erstellt_at timestamptz not null default now(),
  gueltig_bis timestamptz not null
);

create table if not exists passwort_code_protokoll (
  id uuid primary key,
  user_id uuid references users (id) on delete cascade,
  admin_id uuid references users (id) on delete set null,
  aktion text not null check (aktion in ('erzeugt', 'zurueckgezogen', 'eingeloest')),
  at timestamptz not null default now()
);

create index if not exists passwort_code_protokoll_user_idx
  on passwort_code_protokoll (user_id, at desc);

alter table users add column if not exists passwort_code_hinweis timestamptz;
