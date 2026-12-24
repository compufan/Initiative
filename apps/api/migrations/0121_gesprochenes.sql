-- Inhaltssuche, Stufe 3: Gesprochenes in Audiodateien, Sprachnachrichten und
-- Videos (`stufe = 'ton'`).
--
-- Je Stück Mitschrift eine Zeile in `inhalt_stuecke`: `stueck` = `von` =
-- Beginn, `bis` = Ende (Millisekunden), `text` für den Volltext, `vektor` als
-- i8 mit Massstab davor (wie Bilder, siehe `inhalt::vektoren`). Erfasst wird
-- abschnittsweise, `stand_ms` sagt, bis wohin.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

-- Was der Dienst als Sprache erkannt hat – gilt für die weiteren Abschnitte.
alter table inhalt_auftraege add column if not exists sprache text;
-- Nur der Anfang ist mitgeschrieben (Grenze je Aufnahme, siehe `inhalt::ton`).
alter table inhalt_auftraege add column if not exists gekuerzt boolean not null default false;
