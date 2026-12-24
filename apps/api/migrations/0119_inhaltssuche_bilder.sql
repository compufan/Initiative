-- Inhaltssuche, Stufe 2: Fotos und Videos (`stufe = 'bild'`).
--
-- Je Foto ein Vektor (`stueck` 0) und der Text im Bild (`stueck` ab 1, nur
-- Volltext); je Video ein Vektor pro ausgewähltem Bild, `stueck` = `von` =
-- Stelle im Video in Millisekunden. Bildvektoren liegen als i8 mit einem
-- float32 Massstab davor (772 statt 3072 Bytes, siehe `inhalt::vektoren`).
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema, gelöst über
-- den search_path; keine Abfragen auf pg_constraint/pg_class.

-- Videos werden abschnittsweise erfasst: bis hierher (ms) ist alles
-- gespeichert – nach einem Neustart geht es dort weiter.
alter table inhalt_auftraege add column if not exists stand_ms int not null default 0;
alter table inhalt_auftraege add column if not exists medium_ms int;

-- Orte gibt es jetzt auch aus Videos (GPS in den MP4-Angaben).
alter table inhalt_orte drop constraint if exists inhalt_orte_stufe_check;
alter table inhalt_orte add constraint inhalt_orte_stufe_check check (stufe in ('text', 'bild'));

-- Texte und Bilder haben verschiedene Vektoren und werden getrennt geladen.
create index if not exists inhalt_stuecke_stufe_nr_idx
  on inhalt_stuecke (stufe, nr) where vektor is not null;
