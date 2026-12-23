-- Von der Suche ausnehmen: ZWEI unabhängige Schalter (Migration 0112 kannte
-- nur einen).
--
--   * `normal`  – „Von der normalen Suche ausnehmen“: Name, Titel, Datum …
--                 (`/dateien/suche`, Regel `datei_durchsuchbar`).
--   * `kontext` – „Von der Kontextsuche ausnehmen“: Inhalte erschliessen und
--                 nach Bedeutung suchen (spätere Stufen, Regel
--                 `inhalt_durchsuchbar`). Was so markiert ist, wird gar nicht
--                 erst erfasst.
--
-- Je Datei-Familie (`datei_suche_aus`) und je Sammlung für die eigenen
-- Dateien der Person, die es einstellt (`sammlung_suche_aus`). Bestehende
-- Zeilen aus 0112 bedeuten „normal ausgenommen“. Eine Zeile ohne gesetzten
-- Schalter wird gelöscht.

alter table datei_suche_aus
  add column if not exists normal boolean not null default true,
  add column if not exists kontext boolean not null default false;

alter table sammlung_suche_aus
  add column if not exists normal boolean not null default true,
  add column if not exists kontext boolean not null default false;

-- Die Regel für einen Schalter: ausdrücklich an der Familie, oder über eine
-- Sammlung der Besitzerin, in der die Datei liegt („Meine Uploads“: alle).
create or replace function datei_ausgenommen(wurzel uuid, besitzer uuid, kontext_frage boolean)
returns boolean
language sql
stable
as $$
  select exists (select 1 from datei_suche_aus d
                  where d.wurzel_id = wurzel
                    and (case when kontext_frage then d.kontext else d.normal end))
      or (besitzer is not null
          and exists (
            select 1 from sammlung_suche_aus s
              join collections c on c.id = s.collection_id and c.deleted_at is null
             where s.user_id = besitzer
               and (case when kontext_frage then s.kontext else s.normal end)
               and (c.art = 'eigene'
                    or exists (select 1 from collection_items i
                                 join attachments f on f.id = i.attachment_id
                                where i.collection_id = s.collection_id
                                  and i.deleted_at is null
                                  and f.wurzel_id = wurzel))));
$$;

create or replace function datei_durchsuchbar(wurzel uuid, besitzer uuid)
returns boolean
language sql
stable
as $$
  select not datei_ausgenommen(wurzel, besitzer, false);
$$;

create or replace function datei_inhalt_durchsuchbar(wurzel uuid, besitzer uuid)
returns boolean
language sql
stable
as $$
  select not datei_ausgenommen(wurzel, besitzer, true);
$$;

create or replace function inhalt_durchsuchbar(anhang uuid)
returns boolean
language sql
stable
as $$
  select coalesce((select datei_inhalt_durchsuchbar(coalesce(a.wurzel_id, a.id), a.besitzer_id)
                     from attachments a where a.id = anhang), false);
$$;
