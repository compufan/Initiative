-- „Passt“ und „Passt nicht“ (0128) gibt es nicht mehr: Gemessen verbesserte es
-- andere Suchen nicht, und das Merken von Suchwörtern ohne Nutzen ist zu viel.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

create or replace function gesicht_daten_loeschen(wurzel uuid, auch_markierungen boolean)
returns void
language plpgsql
as $$
begin
  perform pg_advisory_xact_lock_shared(gesicht_schloss());
  delete from gesicht_funde where wurzel_id = wurzel;
  delete from gesicht_vorlagen where wurzel_id = wurzel;
  delete from inhalt_auftraege where wurzel_id = wurzel and stufe = 'gesicht';
  if auch_markierungen then
    delete from personen_markierungen where wurzel_id = wurzel;
  end if;
end;
$$;

drop table if exists suche_urteile;
