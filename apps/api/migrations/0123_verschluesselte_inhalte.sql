-- Inhaltssuche für Ende-zu-Ende verschlüsselte Dateien: Erfassen auf den
-- Geräten der Mitglieder. Der Server führt nur Buch und verwahrt, was er
-- nicht lesen kann.
--
--   * `inhalt_auftraege` mit `zustand = 'geraet'` (0117): je Familie die
--     Stufen `text`, `bild`, `ton`. Zuständig ist das Gerät (die Sitzung,
--     `geraet_id`), das die Datei hochgeladen oder verschlüsselt hat; `null`:
--     jedes Gerät der Besitzerin. `lease_bis` ist der Anspruch (10 Minuten),
--     `erledigt_at` das Ende. Übernahme nach 7 Tagen ohne Fortschritt oder
--     wenn das Gerät abgemeldet ist (`services::inhalt::geraet`).
--   * `inhalt_stuecke.e2e_blob` (0117): Text, Stellen und Vektoren eines
--     Stücks, verschlüsselt mit einem Schlüssel aus dem Dateischlüssel.
--   * `e2e_inhalt_token`: blinde Such-Token (HMAC) je Stück und ORT – mit dem
--     Suchschlüssel der verschlüsselten Sammlung oder des Chats, in dem die
--     Datei liegt, also demselben wie für Dateinamen und Nachrichten.
--
-- Löschen: immer in derselben Transaktion wie der Anlass. Jeder Auslöser
-- nimmt zuerst die Zeile des Auftrags; wer ein Stück ablegt, hält dieselbe
-- Sperre und prüft danach, ob es noch erlaubt ist – so bleibt bei
-- gleichzeitigem Ausnehmen nichts liegen.
--
-- Läuft in jedem Schema einer Instanz: keine Schemanamen, nur neue Spalten
-- und Tabellen, kein Umschreiben des Bestands.

alter table inhalt_auftraege add column if not exists geraet_user uuid;
alter table inhalt_auftraege add column if not exists stuecke_gesamt int;

create index if not exists inhalt_auftraege_geraet_idx
  on inhalt_auftraege (besitzer_id, stufe) where zustand = 'geraet' and erledigt_at is null;

create table if not exists e2e_inhalt_token (
  wurzel_id uuid not null,
  stufe     text not null,
  stueck    int  not null,
  -- Verschlüsselte Sammlung oder verschlüsselter Chat, dessen Schlüssel gilt.
  ort_id    uuid not null,
  epoche    int  not null,
  token     text[] not null,
  primary key (wurzel_id, stufe, stueck, ort_id, epoche),
  foreign key (wurzel_id, stufe, stueck)
    references inhalt_stuecke (wurzel_id, stufe, stueck) on delete cascade
);

/* ---------- Löschen --------------------------------------------------------- */

-- Alles, was Geräte zu einer Familie erfasst haben, weg. `auch_auftrag`: die
-- Datei gibt es nicht mehr (oder sie liegt im Tresor); sonst beginnt der
-- Auftrag von vorn, sobald er wieder erlaubt ist.
create or replace function e2e_inhalt_loeschen(wurzel uuid, auch_auftrag boolean)
returns void
language plpgsql
as $$
begin
  if auch_auftrag then
    delete from inhalt_auftraege where wurzel_id = wurzel;
  else
    update inhalt_auftraege
       set erledigt_at = null, lease_bis = null, stuecke_gesamt = null, fehler = null,
           naechster_at = null
     where wurzel_id = wurzel and zustand = 'geraet';
    delete from inhalt_stuecke where wurzel_id = wurzel and e2e_blob is not null;
  end if;
end;
$$;

-- Token für Orte, an denen die Datei nicht mehr liegt.
create or replace function e2e_inhalt_ort_weg(wurzel uuid, ort uuid)
returns void
language plpgsql
as $$
begin
  if not exists (select 1 from e2e_inhalt_token where wurzel_id = wurzel and ort_id = ort) then
    return;
  end if;
  if exists (select 1 from e2e_sammlung_dateien sd
               join collection_items i on i.collection_id = sd.collection_id and i.deleted_at is null
               join attachments a on a.id = i.attachment_id and a.wurzel_id = wurzel
              where sd.collection_id = ort and sd.wurzel_id = wurzel)
     or exists (select 1 from attachments a join messages m on m.id = a.message_id and m.deleted_at is null
                 where a.wurzel_id = wurzel and m.conversation_id = ort) then
    return;
  end if;
  perform 1 from inhalt_auftraege where wurzel_id = wurzel order by stufe for update;
  delete from e2e_inhalt_token where wurzel_id = wurzel and ort_id = ort;
end;
$$;

create or replace function e2e_inhalt_anhang()
returns trigger
language plpgsql
as $$
declare
  wurzel uuid := coalesce(old.wurzel_id, old.id);
  ort uuid;
begin
  if tg_op = 'UPDATE' and new.im_tresor and not old.im_tresor then
    perform e2e_inhalt_loeschen(wurzel, true);
    return null;
  end if;
  -- „Einmal ansehen“ wird nie erfasst.
  if tg_op = 'UPDATE' and new.message_id is not null
     and exists (select 1 from messages m
                  where m.id = new.message_id and m.metadata ->> 'einmalAnsehen' = 'true') then
    perform e2e_inhalt_loeschen(wurzel, true);
    return null;
  end if;
  if tg_op = 'DELETE'
     and not exists (select 1 from attachments a where a.wurzel_id = wurzel or a.id = wurzel) then
    perform e2e_inhalt_loeschen(wurzel, true);
    return null;
  end if;
  if old.message_id is not null then
    -- Die Nachricht kann mit gelöscht sein: dann alle Orte dieser Datei prüfen.
    for ort in select distinct t.ort_id from e2e_inhalt_token t where t.wurzel_id = wurzel loop
      perform e2e_inhalt_ort_weg(wurzel, ort);
    end loop;
  end if;
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_anhang_weg on attachments;
create trigger e2e_inhalt_anhang_weg after delete on attachments
  for each row when (old.mime = 'application/octet-stream')
  execute function e2e_inhalt_anhang();
drop trigger if exists e2e_inhalt_anhang_neu on attachments;
create trigger e2e_inhalt_anhang_neu after update of im_tresor, message_id on attachments
  for each row when (new.mime = 'application/octet-stream'
                     and (new.im_tresor is distinct from old.im_tresor
                          or new.message_id is distinct from old.message_id))
  execute function e2e_inhalt_anhang();

-- Eine Nachricht wird nachträglich „einmal ansehen“ oder gelöscht.
create or replace function e2e_inhalt_nachricht()
returns trigger
language plpgsql
as $$
declare
  w uuid;
begin
  for w in select coalesce(a.wurzel_id, a.id) from attachments a
            where a.message_id = new.id and a.mime = 'application/octet-stream' loop
    if new.metadata ->> 'einmalAnsehen' = 'true' then
      perform e2e_inhalt_loeschen(w, true);
    else
      perform e2e_inhalt_ort_weg(w, new.conversation_id);
    end if;
  end loop;
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_nachricht on messages;
create trigger e2e_inhalt_nachricht after update of metadata, deleted_at on messages
  for each row when ((new.metadata ->> 'einmalAnsehen' = 'true'
                      and old.metadata ->> 'einmalAnsehen' is distinct from 'true')
                     or (new.deleted_at is not null and old.deleted_at is null))
  execute function e2e_inhalt_nachricht();

-- Der Dateischlüssel ist weg (oder die Datei soll neu verschlüsselt werden).
create or replace function e2e_inhalt_schluessel_weg()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' or new.zustand <> 'verschluesselt' then
    perform e2e_inhalt_loeschen(old.wurzel_id, false);
  end if;
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_schluessel_weg on e2e_dateien;
create trigger e2e_inhalt_schluessel_weg after delete or update of zustand on e2e_dateien
  for each row when (old.zustand = 'verschluesselt')
  execute function e2e_inhalt_schluessel_weg();

-- Das Päckchen einer Sammlung ist weg: Ihr Schlüssel gilt für die Datei nicht mehr.
create or replace function e2e_inhalt_paeckchen_weg()
returns trigger
language plpgsql
as $$
begin
  perform e2e_inhalt_ort_weg(old.wurzel_id, old.collection_id);
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_paeckchen_weg on e2e_sammlung_dateien;
create trigger e2e_inhalt_paeckchen_weg after delete on e2e_sammlung_dateien
  for each row execute function e2e_inhalt_paeckchen_weg();

-- Aus einer Sammlung genommen, verschoben – oder in eine gelegt, deren
-- Dateien die Besitzerin von der Kontextsuche ausgenommen hat.
create or replace function e2e_inhalt_eintrag()
returns trigger
language plpgsql
as $$
declare
  a record;
begin
  if tg_op <> 'INSERT' then
    select coalesce(x.wurzel_id, x.id) as wurzel into a
      from attachments x where x.id = old.attachment_id;
    if a.wurzel is not null then
      perform e2e_inhalt_ort_weg(a.wurzel, old.collection_id);
    end if;
  end if;
  if tg_op <> 'DELETE'
     and exists (select 1 from sammlung_suche_aus s
                  where s.collection_id = new.collection_id and s.kontext) then
    select coalesce(x.wurzel_id, x.id) as wurzel, x.besitzer_id into a
      from attachments x where x.id = new.attachment_id;
    if a.wurzel is not null and not datei_inhalt_durchsuchbar(a.wurzel, a.besitzer_id) then
      perform e2e_inhalt_loeschen(a.wurzel, false);
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_eintrag on collection_items;
create trigger e2e_inhalt_eintrag
  after insert or delete or update of collection_id, attachment_id, deleted_at on collection_items
  for each row execute function e2e_inhalt_eintrag();

-- Von der Kontextsuche ausgenommen: einzeln …
create or replace function e2e_inhalt_ausgenommen()
returns trigger
language plpgsql
as $$
begin
  perform e2e_inhalt_loeschen(new.wurzel_id, false);
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_ausgenommen on datei_suche_aus;
create trigger e2e_inhalt_ausgenommen after insert or update on datei_suche_aus
  for each row when (new.kontext)
  execute function e2e_inhalt_ausgenommen();

-- … oder „meine Dateien in dieser Sammlung“.
create or replace function e2e_inhalt_sammlung_ausgenommen()
returns trigger
language plpgsql
as $$
declare
  w uuid;
begin
  for w in
    select distinct j.wurzel_id
      from inhalt_auftraege j
      join attachments a on (a.wurzel_id = j.wurzel_id or a.id = j.wurzel_id)
     where j.zustand = 'geraet' and a.besitzer_id = new.user_id
  loop
    if not datei_inhalt_durchsuchbar(w, new.user_id) then
      perform e2e_inhalt_loeschen(w, false);
    end if;
  end loop;
  return null;
end;
$$;

drop trigger if exists e2e_inhalt_sammlung_ausgenommen on sammlung_suche_aus;
create trigger e2e_inhalt_sammlung_ausgenommen after insert or update on sammlung_suche_aus
  for each row when (new.kontext)
  execute function e2e_inhalt_sammlung_ausgenommen();
