-- Text aus Bildern: quer liegende Fotos richtet der Inhaltsdienst jetzt auf und
-- liest Unsicheres ein zweites Mal. Schon Gelesenes kommt dafür nachts noch
-- einmal dran (`handschrift_nachholen`).
--
-- `gelesen`: Der Text stammt aus einem Bild (Texterkennung), nicht aus der
-- Datei selbst – dort verzeiht die Suche kleine Lesefehler.
--
-- Wiederholbar.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = current_schema()
                    and table_name = 'inhalt_auftraege' and column_name = 'gelesen') then
    alter table inhalt_auftraege add column gelesen boolean not null default false;
    update inhalt_auftraege set handschrift = false where handschrift;
  end if;
end
$$;
