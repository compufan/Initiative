-- Vermutungen des Servers dürfen auch andere beurteilen, die das Bild sehen.
--
-- `entschieden_von`: Ein anderes Mitglied (nicht die Person selbst) hat
-- „stimmt nicht“ gesagt. Dann schlägt der Server dieses Gesicht nicht mehr
-- vor; wer es war, kann es zurücknehmen, und die Person selbst entscheidet
-- weiterhin endgültig. Leer: Die Person selbst hat entschieden.
--
-- Biometrisches entsteht dabei nichts: Eine Vorlage gibt es nur, wenn die
-- Person selbst bestätigt.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

alter table gesicht_funde
  add column if not exists entschieden_von uuid references users (id) on delete set null;
create index if not exists gesicht_funde_entschieden_idx
  on gesicht_funde (entschieden_von) where entschieden_von is not null;
