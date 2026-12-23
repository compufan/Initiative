-- Dateisuche über alle Sammlungen: Aufnahmedatum und Suchform der Einträge.
--
-- # Aufnahmedatum
--
-- `aufgenommen_at`: wann ein Foto oder Video entstand – aus EXIF
-- (`DateTimeOriginal`) bzw. aus dem `mvhd`-Kasten eines MP4/MOV, oder vom
-- Gerät beim Hochladen mitgeschickt (es liest das Original, bevor das Bild
-- für den Versand neu gerechnet wird und EXIF dabei verliert). Fehlt es,
-- sucht die Dateisuche nach dem Hochladedatum.
--
-- `aufnahme_geprueft`: schon nachgesehen (auch ohne Ergebnis). Der Dienst
-- `services::aufnahme` holt sich Dateien, bei denen das noch fehlt – neue
-- gleich nach dem Hochladen, ältere nach und nach. Nur, was auf der warmen
-- Ablage liegt: Eine Datei vom kalten Speicher zu holen, nur um ihr Datum zu
-- lesen, wäre teurer als das Datum wert ist.
--
-- Beide Spalten ohne Vorgabe, die geschrieben werden müsste – das Anlegen
-- ist auch bei vielen Anhängen sofort fertig. Der Teilindex enthält nur, was
-- noch zu prüfen ist; er schrumpft mit jeder Runde.
--
-- # Suchform der Einträge
--
-- Titel und Notiz eines Sammlungseintrags als Suchform (`suchform()` aus
-- Migration 0078: klein, Umlaute und ß gefaltet, Akzente weg) – berechnet
-- und gespeichert, damit die Suche sie nicht für jede Zeile neu rechnet.
--
-- Wiederholbar.

alter table attachments add column if not exists aufgenommen_at timestamptz;
alter table attachments add column if not exists aufnahme_geprueft boolean;

create index if not exists attachments_aufnahme_offen_idx
  on attachments (id desc)
  where aufnahme_geprueft is null and status = 'ready' and ablage = 'lokal'
    and kind in ('image', 'video', 'file');

alter table collection_items
  add column if not exists suchtext text
  generated always as (suchform(coalesce(title, '') || ' ' || coalesce(note, ''))) stored;

-- # Von der Suche ausnehmen
--
-- Wem eine Datei gehört, kann sie von jeder Suche ausnehmen – für alle,
-- sich selbst eingeschlossen (`datei_suche_aus`, je Familie: alle Fassungen
-- derselben Bytes). Wem eine Sammlung gehört, kann „meine Dateien in dieser
-- Sammlung“ ausnehmen (`sammlung_suche_aus`): Das gilt NUR für Dateien, die
-- der Person gehört, die es einstellt – nie für die anderer in derselben
-- Sammlung. In „Meine Uploads“ heisst das: alle eigenen Dateien. Ansehen und
-- Blättern ändert sich dadurch nicht; beides lässt sich zurücknehmen.
--
-- `datei_durchsuchbar(wurzel, besitzer)` ist die EINE Regel dafür – auch
-- für spätere Stufen (Inhaltssuche, Volltext), die Ausgenommenes gar nicht
-- erst erschliessen sollen. `durchsuchbar(anhang)` dasselbe für eine Fassung.

create table if not exists datei_suche_aus (
  wurzel_id   uuid primary key,
  besitzer_id uuid references users (id) on delete cascade,
  gesetzt_at  timestamptz not null default now()
);

create table if not exists sammlung_suche_aus (
  collection_id uuid not null references collections (id) on delete cascade,
  user_id       uuid not null references users (id) on delete cascade,
  gesetzt_at    timestamptz not null default now(),
  primary key (collection_id, user_id)
);
create index if not exists sammlung_suche_aus_user_idx on sammlung_suche_aus (user_id);

create or replace function datei_durchsuchbar(wurzel uuid, besitzer uuid)
returns boolean
language sql
stable
as $$
  select not exists (select 1 from datei_suche_aus d where d.wurzel_id = wurzel)
     and (besitzer is null
          or not exists (
            select 1 from sammlung_suche_aus s
              join collections c on c.id = s.collection_id and c.deleted_at is null
             where s.user_id = besitzer
               and (c.art = 'eigene'
                    or exists (select 1 from collection_items i
                                 join attachments f on f.id = i.attachment_id
                                where i.collection_id = s.collection_id
                                  and i.deleted_at is null
                                  and f.wurzel_id = wurzel))));
$$;

create or replace function durchsuchbar(anhang uuid)
returns boolean
language sql
stable
as $$
  select coalesce((select datei_durchsuchbar(coalesce(a.wurzel_id, a.id), a.besitzer_id)
                     from attachments a where a.id = anhang), false);
$$;
