-- Bearbeitete Fassungen: woher eine bearbeitete Datei stammt.
--
-- Bisher lud der Foto- und der Video-Editor sein Ergebnis als neue, mit
-- nichts verbundene Datei hoch. Jetzt merkt sich der Server die Herkunft:
--
--   * `attachments.bearbeitet_aus` – die Fassung, die im Editor aufging (eine
--     Anhangskennung, gern auch ein Verweis in einem Chat). Steht an JEDER
--     Zeile der Familie der bearbeiteten Datei: Teilen, Weiterleiten und
--     Ablegen legen neue Zeilen mit `quelle_id` an, und die erben sie
--     (Auslöser `anhang_bearbeitung_erben`). Kein Fremdschlüssel – die
--     Ausgangsdatei darf verschwinden, die Herkunft bleibt.
--   * `datei_bearbeitung` – dasselbe je Familie, samt dem Anfang der Kette
--     (`stamm`: wer eine bearbeitete Fassung weiter bearbeitet, landet in
--     derselben Gruppe), allen Vorfahren (`kette`), wer bearbeitet hat und in
--     welchem Chat der Editor aufging (`chat_id`: dort steht die Fassung in
--     der Sammlung des Chats – nur für die Bearbeiterin, bis sie sie im Chat
--     teilt).
--
-- Die bearbeitete Fassung GEHÖRT der Person, die bearbeitet hat (sie hat sie
-- hochgeladen). Wer sie sieht, hängt an ihren eigenen Wegen (Chat, Sammlung …).
-- Die Besitzerin der Ausgangsdatei behält trotzdem die Hand darauf:
--
--   * Hat sie der Person das Weitergeben verboten, nimmt der Server keine
--     bearbeitete Fassung an (Rust, `services::bearbeitung::pruefen`) – eine
--     Bearbeitung wäre sonst der Weg an der Sperre vorbei.
--   * Sperrt sie ihre Datei überall – oder löscht sie überall –, sind die
--     bearbeiteten Fassungen ANDERER mitgesperrt (`datei_fremd_gesperrt`):
--     Sie enthalten ihr Bild. Wie bei jeder Sperre sieht die Besitzerin der
--     gesperrten Datei – hier die Bearbeiterin – sie weiter, sonst niemand.
--     Die eigenen Originale der Bearbeiterin berührt das nicht.
--
-- Ende-zu-Ende: Eine bearbeitete Fassung einer verschlüsselten Datei geht
-- verschlüsselt hoch (wie jede verschlüsselte Datei). Die Herkunft selbst ist
-- Klartext – der Server weiss also, DASS eine Datei aus einer anderen
-- entstand (und wer, wann, in welchem Chat), aber nichts über den Inhalt.
-- Das ist eine kleine, bewusste Lücke: ohne sie gäbe es weder die Gruppen in
-- „Bearbeitete Dateien“ noch die Mitsperre.
--
-- Dazu eine dritte feste Sammlung je Person: „Bearbeitete Dateien“
-- (`collections.art = 'bearbeitet'`) – abgeleitet wie „Meine Uploads“, von
-- Hand nichts hinein, nichts heraus.
--
-- Wiederholbar und schnell: eine neue Spalte ohne Vorgabewert (kein Umbau),
-- eine neue, leere Tabelle, Funktionen.

alter table attachments add column if not exists bearbeitet_aus uuid;

create table if not exists datei_bearbeitung (
  wurzel_id   uuid primary key,
  aus_anhang  uuid not null,
  aus_wurzel  uuid not null,
  stamm       uuid not null,
  kette       uuid[] not null,
  bearbeiter  uuid references users (id) on delete cascade,
  chat_id     uuid references conversations (id) on delete set null,
  erstellt_at timestamptz not null default now()
);
create index if not exists datei_bearbeitung_bearbeiter_idx on datei_bearbeitung (bearbeiter, stamm);
create index if not exists datei_bearbeitung_kette_idx on datei_bearbeitung using gin (kette);
create index if not exists datei_bearbeitung_chat_idx
  on datei_bearbeitung (chat_id, bearbeiter) where chat_id is not null;

/* ---------- Fassungen erben die Herkunft ----------------------------------- */

create or replace function anhang_bearbeitung_erben()
returns trigger
language plpgsql
as $$
begin
  if new.quelle_id is not null and new.bearbeitet_aus is null then
    select q.bearbeitet_aus into new.bearbeitet_aus from attachments q where q.id = new.quelle_id;
  end if;
  return new;
end;
$$;

drop trigger if exists anhang_bearbeitung_erben on attachments;
create trigger anhang_bearbeitung_erben
  before insert on attachments
  for each row execute function anhang_bearbeitung_erben();

/* ---------- Mitsperre ------------------------------------------------------ */

-- Ist ein Vorfahr dieser Familie von SEINER Besitzerin gesperrt (oder
-- überall gelöscht – dann bleibt nur der Sperreintrag, siehe Rust
-- `dateischutz::ueberall_loeschen`) – und ist das jemand anderes als die
-- Person, die bearbeitet hat? Ein Nachschlag über den Primärschlüssel; ohne
-- Herkunft kostet das nichts weiter.
create or replace function datei_fremd_gesperrt(wurzel uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from datei_bearbeitung b
                   join datei_schutz s on s.wurzel_id = any (b.kette)
                  where b.wurzel_id = wurzel
                    and s.gesperrt
                    and s.besitzer_id is distinct from b.bearbeiter);
$$;

-- Wie 0090, dazu die Mitsperre.
create or replace function datei_sichtschutz(wurzel uuid)
returns boolean
language sql
stable
as $$
  select exists (select 1 from datei_schutz s
                  where s.wurzel_id = wurzel
                    and (s.gesperrt
                         or exists (select 1 from datei_schutz_personen p
                                     where p.wurzel_id = wurzel and p.sehen_verwehrt)))
      or datei_fremd_gesperrt(wurzel);
$$;

-- Wie 0090, dazu die Mitsperre. Die Besitzerin (der bearbeiteten Fassung)
-- nie – wie bei jeder Sperre.
create or replace function datei_verwehrt(wurzel uuid, besitzer uuid, betrachter uuid)
returns boolean
language sql
stable
as $$
  select betrachter is distinct from besitzer
     and (exists (select 1 from datei_schutz s
                   where s.wurzel_id = wurzel
                     and (s.gesperrt
                          or exists (select 1 from datei_schutz_personen p
                                      where p.wurzel_id = wurzel and p.user_id = betrachter
                                        and p.sehen_verwehrt)))
          or datei_fremd_gesperrt(wurzel));
$$;

-- Wie 0090: `gewaehrt` neu rechnen – jetzt auch für alle Familien, die aus
-- dieser bearbeitet wurden.
create or replace function datei_schutz_geaendert()
returns trigger
language plpgsql
as $$
declare
  w uuid;
begin
  if tg_op = 'DELETE' then
    w := old.wurzel_id;
  else
    w := new.wurzel_id;
  end if;
  perform datei_gewaehrt_neu(w);
  perform datei_gewaehrt_neu(b.wurzel_id) from datei_bearbeitung b where b.kette @> array[w];
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Kommt die Herkunft dazu, gilt eine schon bestehende Sperre eines Vorfahren
-- sofort.
create or replace function datei_bearbeitung_angelegt()
returns trigger
language plpgsql
as $$
begin
  perform datei_gewaehrt_neu(new.wurzel_id);
  return new;
end;
$$;

drop trigger if exists datei_bearbeitung_angelegt on datei_bearbeitung;
create trigger datei_bearbeitung_angelegt
  after insert on datei_bearbeitung
  for each row execute function datei_bearbeitung_angelegt();

/* ---------- „Bearbeitete Dateien“ ------------------------------------------ */

do $$
begin
  -- Nur die Regel DIESER Tabelle (`conrelid`): Jede Instanz hat ihr eigenes
  -- Schema, der Name allein trifft sonst die Regel einer anderen Instanz.
  if exists (select 1 from pg_constraint
              where conname = 'collections_art_check'
                and conrelid = 'collections'::regclass
                and pg_get_constraintdef(oid) not like '%bearbeitet%') then
    alter table collections drop constraint collections_art_check;
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'collections_art_check'
                    and conrelid = 'collections'::regclass) then
    alter table collections
      add constraint collections_art_check
      check (art in ('normal', 'chat', 'eigene', 'bearbeitet'));
  end if;
end;
$$;

create unique index if not exists collections_bearbeitet_uidx
  on collections (created_by) where art = 'bearbeitet' and deleted_at is null;

-- Wie 0074: Geht ein Konto, gehen seine festen Sammlungen mit.
create or replace function eigene_sammlung_entfernen()
returns trigger
language plpgsql
as $$
begin
  delete from collections where art in ('eigene', 'bearbeitet') and created_by = old.id;
  return old;
end;
$$;
