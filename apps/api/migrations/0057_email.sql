-- E-Mail-Adresse, Bestätigung, Passwort-Reset und Mail-Warteschlange.
--
-- # Warum
--
-- Bisher gab es keine Adresse und damit keinen Weg zurück ins Konto ausser
-- über den Admin. Jetzt hat jedes Konto eine Adresse (bei der Registrierung
-- Pflicht, Bestandskonten werden gefragt). Nur eine BESTÄTIGTE Adresse taugt
-- für den Reset: Ein Tippfehler darf das Konto nicht später unrettbar machen
-- oder Reset-Links an Fremde schicken.
--
-- # `users`
--
-- * `email`: die aktive Adresse, getrimmt und klein geschrieben gespeichert –
--   so reicht ein gewöhnlicher eindeutiger Index für „case-insensitiv
--   eindeutig“.
-- * `email_bestaetigt_at`: leer = noch nicht bestätigt.
-- * `email_neu`: eine beantragte neue Adresse; aktiv wird sie erst mit der
--   Bestätigung. Bis dahin bleibt die alte für den Reset zuständig – wer eine
--   Sitzung kapert, kann den Reset nicht einfach umleiten.
-- * `email_erinnern_ab`: „Später erinnern“ beim Nachfragen für Bestandskonten.
--
-- # `email_tokens`
--
-- Bestätigungs- und Reset-Links. Gespeichert wird nur der SHA-256 des Tokens.
-- Der Klartext entsteht erst beim Versand (`mail::dienst`) und steht in keiner
-- Tabelle – auch nicht in der Warteschlange. Einmalig (`verbraucht_at`).
--
-- # `mail_ausgang`
--
-- Die Warteschlange. Eingetragen in DERSELBEN Transaktion wie der Vorgang,
-- der die Mail auslöst: Gibt es das Konto nicht, gibt es auch die Mail nicht,
-- und umgekehrt geht keine verloren. Der Versanddienst beansprucht mit
-- `for update skip locked`, wiederholt mit Backoff und gibt nach einigen
-- Versuchen auf. `werte` enthält nur Anzeigewerte (Name, Ablauf), nie den
-- Token; nach dem Versand wird es geleert.
--
-- Wiederholbar: Jede Anweisung prüft selbst, ob es sie schon gibt.

alter table users add column if not exists email text;
alter table users add column if not exists email_bestaetigt_at timestamptz;
alter table users add column if not exists email_neu text;
alter table users add column if not exists email_erinnern_ab timestamptz;

create unique index if not exists users_email_eindeutig on users (email) where email is not null;

create table if not exists email_tokens (
  id            uuid primary key,
  user_id       uuid        not null references users (id) on delete cascade,
  zweck         text        not null check (zweck in ('bestaetigen', 'zuruecksetzen')),
  -- Für `bestaetigen`: die Adresse, die damit bestätigt wird.
  email         text        not null,
  token_hash    text        not null unique,
  gueltig_bis   timestamptz not null,
  verbraucht_at timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists email_tokens_user_idx on email_tokens (user_id, zweck);

create table if not exists mail_ausgang (
  id                  uuid primary key,
  user_id             uuid        references users (id) on delete cascade,
  empfaenger          text        not null,
  vorlage             text        not null,
  werte               jsonb       not null default '{}'::jsonb,
  -- Mit Link: der Token, dessen Klartext erst beim Versand entsteht.
  token_id            uuid        references email_tokens (id) on delete cascade,
  status              text        not null default 'offen'
                      check (status in ('offen', 'sendet', 'gesendet', 'fehlgeschlagen', 'verworfen')),
  versuche            integer     not null default 0,
  naechster_versuch_at timestamptz not null default now(),
  beansprucht_at      timestamptz,
  -- Nur Status und Fehlerklasse, nie Mail-Inhalt.
  fehler              text,
  anbieter_id         text,
  created_at          timestamptz not null default now(),
  erledigt_at         timestamptz
);
-- Anhänge, z. B. eine .ics-Einladung: [{"name","typ","inhalt" (base64)}].
-- Klein halten (Brevo-Grenze, Platz in der Tabelle); nach dem Versand geleert.
alter table mail_ausgang add column if not exists anhaenge jsonb not null default '[]'::jsonb;

create index if not exists mail_ausgang_faellig_idx on mail_ausgang (naechster_versuch_at)
  where status in ('offen', 'sendet');
create index if not exists mail_ausgang_empfaenger_idx on mail_ausgang (empfaenger, created_at);
create index if not exists mail_ausgang_user_idx on mail_ausgang (user_id);

-- Der Notfall-Code vom Admin braucht jetzt eine Begründung und die
-- Bestätigung, dass die Identität persönlich geprüft wurde (Protokoll).
alter table passwort_code_protokoll add column if not exists begruendung text;
alter table passwort_code_protokoll add column if not exists identitaet_geprueft boolean;
