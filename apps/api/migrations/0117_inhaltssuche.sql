-- Inhaltssuche („Nach Inhalt suchen“), Stufe 1: Text aus PDFs/Dokumenten
-- (OCR für Scans), Bedeutung (Text-Vektoren), Orte aus GPS-Daten von Fotos.
--
-- Gebaut für alle vier Stufen (`stufe`): `text` (jetzt), `bild` (Bilder und
-- Videobilder), `ton` (Sprache in Videos), `gesicht` (später). Je Familie
-- (`wurzel_id`) und Stufe EIN Auftrag, Ergebnisse je Stück (PDF-Seiten,
-- OCR-Seiten, Videobild-Bereiche, Tonabschnitte, Gesichtsstapel) – idempotent
-- per Upsert auf (wurzel_id, stufe, stueck), damit ein abgebrochener Lauf
-- beim nächsten fehlenden Stück weitermacht.
--
-- Verschlüsselte Dateien (Ende-zu-Ende) erfasst NIE der Server: Ihr Auftrag
-- steht auf `geraet` und wartet auf ein Gerät (spätere Stufe). Dafür liegen
-- `geraet_id` (das zuständige Gerät), `lease_bis` (Anspruch, jede Minute
-- verlängert, nach 10 Minuten frei) und `fortschritt_at` (für die Übernahme
-- nach 7 Tagen ohne Fortschritt) schon hier; `e2e_blob` nimmt dann die mit
-- dem Dateischlüssel verschlüsselten Vektoren auf.
--
-- Die Suche liest NUR diese Tabellen – nie die Dateien.
--
-- Läuft in jedem Schema einer Instanz: `if not exists`, keine Schemanamen,
-- keine Nachschlagen in pg_constraint/pg_class. Schnell: nur neue Tabellen.

create table if not exists inhalt_auftraege (
  wurzel_id       uuid not null,
  stufe           text not null check (stufe in ('text', 'bild', 'ton', 'gesicht')),
  besitzer_id     uuid references users (id) on delete cascade,
  zustand         text not null default 'offen'
                  check (zustand in ('offen', 'fertig', 'fehler', 'ausgenommen',
                                     'nicht_lesbar', 'geraet')),
  versuche        int not null default 0,
  fehler          text,
  modell          text,
  -- Lag die Datei beim Erfassen auf der Storage Box?
  kalt            boolean not null default false,
  -- Spätere Stufen (Geräte für verschlüsselte Dateien): wer zuständig ist,
  -- bis wann ein Anspruch gilt, wann es zuletzt voranging.
  geraet_id       uuid,
  lease_bis       timestamptz,
  fortschritt_at  timestamptz,
  angelegt_at     timestamptz not null default now(),
  naechster_at    timestamptz,
  erledigt_at     timestamptz,
  dauer_ms        int,
  primary key (wurzel_id, stufe)
);
create index if not exists inhalt_auftraege_offen_idx
  on inhalt_auftraege (stufe, angelegt_at desc) where zustand = 'offen';
create index if not exists inhalt_auftraege_erledigt_idx
  on inhalt_auftraege (erledigt_at) where zustand = 'fertig';

create table if not exists inhalt_stuecke (
  wurzel_id   uuid not null,
  stufe       text not null,
  stueck      int not null,
  -- Seiten-, Bild- oder Zeitbereich des Stücks.
  von         int,
  bis         int,
  text        text,
  -- Deutscher Volltext (Wortstämme: „Rechnungen“ findet „Rechnung“).
  tsv         tsvector generated always as
                (to_tsvector('german'::regconfig, coalesce(text, ''))) stored,
  -- Bedeutung: float32 little-endian, auf Länge 1 normiert. Gesucht wird
  -- im Speicher der API (siehe `services::inhalt::vektoren`).
  vektor      bytea,
  -- Spätere Stufe: mit dem Dateischlüssel verschlüsselt (undurchsichtig).
  e2e_blob    bytea,
  modell      text,
  nr          bigserial,
  erstellt_at timestamptz not null default now(),
  primary key (wurzel_id, stufe, stueck),
  foreign key (wurzel_id, stufe) references inhalt_auftraege (wurzel_id, stufe)
    on delete cascade
);
create index if not exists inhalt_stuecke_tsv_idx on inhalt_stuecke using gin (tsv);
create index if not exists inhalt_stuecke_nr_idx on inhalt_stuecke (nr) where vektor is not null;

-- Wo ein Foto entstand (GPS aus EXIF, offline zum nächsten Ort aufgelöst).
-- `woerter` in Suchform: Name und lateinische Varianten („muenchen“, „munich“).
create table if not exists inhalt_orte (
  wurzel_id uuid primary key,
  lat       double precision not null,
  lon       double precision not null,
  name      text not null,
  land      text not null default '',
  woerter   text[] not null default '{}',
  foreign key (wurzel_id, stufe) references inhalt_auftraege (wurzel_id, stufe)
    on delete cascade,
  stufe     text not null default 'text' check (stufe = 'text')
);
create index if not exists inhalt_orte_woerter_idx on inhalt_orte using gin (woerter);

-- Darf ein Anhang auf die kalte Ablage? Erst, wenn sein Inhalt erfasst ist
-- (die Box wird sonst eigens dafür gelesen) – längstens 7 Tage nach dem
-- Anlegen des Auftrags, damit ein abgeschalteter Dienst die Platte nicht
-- volllaufen lässt. Ob überhaupt gewartet wird, entscheidet die API (nur,
-- wenn der Dienst eingerichtet ist).
create or replace function inhalt_wartet(anhang uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from attachments a
      join inhalt_auftraege j on j.wurzel_id = coalesce(a.wurzel_id, a.id)
     where a.id = anhang
       and j.zustand = 'offen'
       and j.angelegt_at > now() - interval '7 days');
$$;
