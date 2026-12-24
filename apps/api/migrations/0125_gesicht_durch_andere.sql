-- „Andere dürfen mich zuordnen“: eine zweite, eigene Einwilligung.
--
-- Sie hängt an der ersten (gleiche Zeile): Ohne Einwilligung in die
-- Gesichtserkennung gibt es sie nicht, und mit deren Widerruf ist sie weg.
--
-- Was andere zuordnen, bleibt ein Vorschlag, bis die Person ihn bestätigt.
-- Erst dann entsteht eine Vorlage (biometrische Daten) – sonst landete mit
-- einem Irrtum das Gesicht von jemandem, der nie zugestimmt hat, in ihrem Konto.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

alter table gesicht_personen
  add column if not exists durch_andere_at timestamptz,
  add column if not exists durch_andere_fassung text;

-- Wer es zugeordnet hat; leer: der Server vermutet es oder die Person selbst.
alter table gesicht_funde
  add column if not exists von_id uuid references users (id) on delete set null;
create index if not exists gesicht_funde_von_idx on gesicht_funde (von_id) where von_id is not null;
