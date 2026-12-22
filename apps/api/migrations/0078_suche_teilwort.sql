-- Suche nach Wortteilen: „geh“ findet geh, gehe, gehen, geheim, Ausgehen.
--
-- Bisher suchte der Server mit `to_tsvector('simple')` nur ganze Wörter. Jetzt
-- liegt ein Trigramm-Index (pg_trgm, gehört zu Postgres) auf der SUCHFORM des
-- Textes: klein, Umlaute und ß gefaltet (ä→ae, ß→ss, beide Richtungen
-- finden sich), Akzente weg, Satzzeichen als Worttrenner. Dieselbe Regel
-- steht in `packages/shared/src/suche/token.ts` und `src/suche_token.rs`;
-- `tests/suche_teilwort.rs` prüft diese Funktion an denselben Testdaten.
--
-- Die Suchform liegt als berechnete Spalte (`suchtext`, `suchname`) neben dem
-- Text: Postgres hält sie bei jedem Einfügen und Bearbeiten selbst aktuell,
-- auch für Bots, Importe und Weiterleitungen. Als blosser Ausdrucksindex
-- müsste jede Suche die Suchform aller Kandidaten neu rechnen – auf 200 000
-- Nachrichten waren das Sekunden statt Millisekunden. Beim Anlegen rechnet
-- Postgres sie einmal für alle vorhandenen Zeilen (ca. 40 µs je Zeile).
--
-- Ändert sich `suchform()` später, rechnet `update messages set body = body`
-- die Spalte neu.
--
-- Fehlt pg_trgm (fremder Postgres-Anbieter ohne Erweiterungen), bleibt die
-- Suche richtig, nur ohne Index langsamer.
--
-- Wiederholbar.

do $$
begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm nicht verfügbar – Suche ohne Trigramm-Index';
end
$$;

-- Mit je einem Leerzeichen an den Rändern: So ist „Wortanfang“ einfach
-- `like '% geh%'` und „ganzes Wort“ `like '% geh %'`.
create or replace function suchform(t text)
returns text
language sql
immutable
strict
parallel safe
as $f$
  select ' ' || btrim(
    regexp_replace(
      regexp_replace(
        translate(
          replace(replace(replace(replace(replace(replace(replace(
          replace(replace(replace(
            lower(t),
            U&'a\0308', 'ae'), U&'o\0308', 'oe'), U&'u\0308', 'ue'),
            'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'þ', 'th'),
          'àáâãåāăąçćĉċčďđðèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõøōŏőŕŗřśŝşšșţťŧțùúûũūŭůűųŵýÿŷźżž',
          'aaaaaaaacccccdddeeeeeeeeegggghhiiiiiiiiijklllllnnnnoooooooorrrsssssttttuuuuuuuuuwyyyzzz'),
        '[\u0300-\u036f]', '', 'g'),
      '[^[:alnum:]]+', ' ', 'g')
  ) || ' '
$f$;

alter table messages
  add column if not exists suchtext text generated always as (suchform(body)) stored;
alter table attachments
  add column if not exists suchname text generated always as (suchform(file_name)) stored;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    execute 'create index if not exists messages_suchtext_trgm_idx
               on messages using gin (suchtext gin_trgm_ops)
               where deleted_at is null';
    execute 'create index if not exists attachments_suchname_trgm_idx
               on attachments using gin (suchname gin_trgm_ops)
               where suchname is not null';
  end if;
end
$$;

-- Der alte Ganzwort-Index wird von nichts anderem gelesen.
drop index if exists messages_body_fts_idx;
