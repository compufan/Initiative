-- „Passt“ und „Passt nicht“ zu einem Treffer der Inhaltssuche.
--
-- Gilt nur für die Suche dessen, der es gesagt hat: „Passt nicht“ blendet die
-- Datei bei denselben Wörtern aus, „Passt“ holt sie nach oben. So kann
-- niemand anderen etwas verstecken. `woerter`: die Suchwörter in Suchform,
-- sortiert.
--
-- Läuft in jedem Schema einer Instanz: Tabellennamen ohne Schema.

create table if not exists suche_urteile (
  user_id     uuid not null references users (id) on delete cascade,
  wurzel_id   uuid not null,
  woerter     text[] not null check (cardinality(woerter) between 1 and 32),
  passt       boolean not null,
  erstellt_at timestamptz not null default now(),
  primary key (user_id, wurzel_id, woerter)
);
create index if not exists suche_urteile_wurzel_idx on suche_urteile (wurzel_id);

-- Wie in 0122, dazu die Urteile: Sie verschwinden mit der Datei, und wenn sie
-- verschlüsselt wird oder in den Tresor geht.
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
    delete from suche_urteile where wurzel_id = wurzel;
  end if;
end;
$$;
