-- Handschrift in Fotos und Scans: Welche Aufträge hat der Inhaltsdienst schon
-- mit dem Handschrift-Modell gelesen? Ältere kommen nachts noch einmal dran,
-- sobald der Dienst es kann (`handschrift_nachholen`).
alter table inhalt_auftraege add column handschrift boolean not null default false;
