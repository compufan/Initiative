-- Ende-zu-Ende-Verschlüsselung, Stufe 1: Kontoschlüssel und Geräte.
--
-- Der Server kennt nur ÖFFENTLICHE Schlüssel. Die privaten liegen auf den
-- Geräten; `sicherung` ist der private Schlüssel, verschlüsselt mit dem
-- Wiederherstellungsschlüssel, den nur der Mensch kennt (AES-256-GCM,
-- 144 Bit Zufall) – für den Server ein undurchsichtiger Blob.
--
-- Neues Gerät ohne Wiederherstellungsschlüssel: Es legt eine Anfrage mit
-- einem Wegwerf-Schlüssel an, ein vorhandenes Gerät verpackt den
-- Kontoschlüssel dafür (`antwort`). Beide zeigen denselben sechsstelligen
-- Code aus dem Wegwerf-Schlüssel – so merkt man, wenn jemand dazwischen
-- eine eigene Anfrage untergeschoben hat.
--
-- Wiederholbar.

create table if not exists e2e_konten (
  user_id uuid primary key references users(id) on delete cascade,
  ecdh_public text not null,
  ecdsa_public text not null,
  -- SHA-256 über beide SPKI, hex – das, was Sicherheitsnummern vergleichen.
  fingerabdruck text not null,
  sicherung text,
  erstellt_at timestamptz not null default now(),
  -- Wann der Schlüssel zuletzt GEWECHSELT wurde (Warnung bei den anderen).
  geaendert_at timestamptz not null default now()
);

create table if not exists e2e_geraete_anfragen (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  oeffentlich text not null,
  geraet text,
  antwort text,
  erstellt_at timestamptz not null default now(),
  laeuft_ab timestamptz not null
);
create index if not exists e2e_geraete_anfragen_user_idx on e2e_geraete_anfragen (user_id);
