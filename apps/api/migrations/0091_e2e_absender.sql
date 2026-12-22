-- Ende-zu-Ende-Verschlüsselung, Stufe 6: Unterschrift je Absender.
--
-- Bisher konnte jedes Mitglied mit dem Epochenschlüssel eine Nachricht so
-- verschlüsseln, als käme sie von jemand anderem – die Zusatzdaten nennen
-- den Absender, beweisen ihn aber nicht. Jetzt unterschreibt das sendende
-- Gerät jede verschlüsselte Nachricht mit dem ECDSA-Schlüssel des Kontos
-- (`e2e_konten.ecdsa_public`, steckt schon im Fingerabdruck und damit in der
-- Sicherheitsnummer). Die Unterschrift liegt im `e2e`-Feld der Nachricht
-- (`s`, dazu die Nachrichtenkennung `i`), der Server prüft nur das Format.
--
-- * `signiert_seit`: seit wann ein Gerät dieses Kontos unterschreibt. Fehlt
--   die Unterschrift an einer späteren Nachricht, warnen die anderen; ältere
--   Nachrichten bleiben ohne Warnung.
-- * `e2e_konten_frueher`: frühere Signaturschlüssel (nach einem Neuanfang
--   ohne Wiederherstellungsschlüssel) – ältere Nachrichten bleiben prüfbar.
-- * Bots unterschreiben mit einem eigenen Schlüssel, den der Server hält
--   (verschlüsselt wie `privat`).
--
-- Wiederholbar, schnell (nur neue Spalten ohne Vorgabewert, eine leere Tabelle).

alter table e2e_konten add column if not exists signiert_seit timestamptz;

create table if not exists e2e_konten_frueher (
  user_id uuid not null references users(id) on delete cascade,
  ecdsa_public text not null,
  fingerabdruck text not null,
  bis timestamptz not null default now(),
  primary key (user_id, fingerabdruck)
);

alter table e2e_bot_konten add column if not exists ecdsa_public text;
alter table e2e_bot_konten add column if not exists ecdsa_privat bytea;
