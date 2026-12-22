-- „Fehler melden“ aus der App.
--
-- Eine Meldung trägt die Beschreibung des Meldenden, die Gerätedaten, die er
-- vor dem Absenden gesehen hat (`diagnose`, nie Nachrichteninhalte oder
-- Tokens), und auf Wunsch ein Bildschirmfoto. Das Foto ist ein gewöhnlicher
-- Anhang, der dem Meldenden gehört; die Verwaltung sieht es nur über
-- `/fehlermeldungen/{id}/bildschirmfoto` (geprüft in `modules/fehlermeldungen.rs`),
-- nicht über eine Ausnahme in `anhang_gruende`.
--
-- Lesen dürfen nur Admins – und der Meldende seine eigenen. Mit dem Konto
-- gehen auch seine Meldungen.
--
-- Wiederholbar und schnell: eine neue, leere Tabelle.
create table if not exists fehlermeldungen (
    id uuid primary key,
    reporter_id uuid not null references users (id) on delete cascade,
    beschreibung text not null,
    diagnose jsonb not null default '{}'::jsonb,
    bildschirmfoto_id uuid references attachments (id) on delete set null,
    status text not null default 'offen' check (status in ('offen', 'erledigt')),
    antwort text,
    bearbeitet_von uuid references users (id) on delete set null,
    bearbeitet_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists fehlermeldungen_status_idx
    on fehlermeldungen (status, created_at desc);
create index if not exists fehlermeldungen_reporter_idx
    on fehlermeldungen (reporter_id, created_at desc);
-- Für die Fremdschlüssel: Ein gelöschter Anhang oder ein gelöschtes Konto
-- soll nicht die ganze Tabelle durchsuchen.
create index if not exists fehlermeldungen_foto_idx
    on fehlermeldungen (bildschirmfoto_id) where bildschirmfoto_id is not null;
create index if not exists fehlermeldungen_bearbeiter_idx
    on fehlermeldungen (bearbeitet_von) where bearbeitet_von is not null;
