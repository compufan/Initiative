-- Ende-zu-Ende-Verschlüsselung, Stufe 3 (Rest): Sammlungen und einzelne Dateien.
--
-- # Sammlungen
--
-- Wie Chats: je Sammlung Schlüssel in EPOCHEN, verpackt für jeden mit
-- Zugriff (`wer_sieht_sammlung`) und unterschrieben vom Verteiler. Wer zu
-- einer Epoche gehört, steht in `kreis` (alle, die beim Anlegen Zugriff
-- hatten). Fehlt heute jemand aus dem Kreis, braucht die Sammlung eine neue
-- Epoche – für alles, was DANACH dazukommt. Neue Leute bekommen alle Epochen
-- nachgereicht (sie sehen ja auch alle Dateien der Sammlung).
--
-- # Dateien
--
-- Eine verschlüsselte Datei ist EIN Objekt auf der Platte – für die ganze
-- Familie (`wurzel_id`), egal in wie vielen Chats und Sammlungen sie liegt.
-- Ihr Schlüssel (samt echtem Namen, Typ, Maßen, Vorschau) liegt nie im
-- Klartext beim Server, sondern
--   * im Geheimtext einer Nachricht (verschlüsselte Chats, Stufe 3),
--   * verschlüsselt mit dem Schlüssel einer Sammlungs-Epoche
--     (`e2e_sammlung_dateien`) oder
--   * verpackt für das Konto einer Person (`e2e_datei_schluessel`) – für
--     unverschlüsselte Chats und Sammlungen, in denen die Datei auch liegt.
--
-- `e2e_dateien.zustand = 'ausstehend'`: Die Datei soll verschlüsselt werden
-- (in eine verschlüsselte Sammlung gelegt, einzeln eingeschaltet), liegt
-- aber noch im Klartext. Ein berechtigtes Gerät (Besitzer, oder – wenn der
-- Besitzer andere Bilder ablegen lässt – wer die verschlüsselte Sammlung
-- sieht) lädt sie, verschlüsselt sie einmal und tauscht das Objekt aus.
--
-- Wiederholbar.

create table if not exists e2e_sammlungen (
  collection_id uuid primary key references collections(id) on delete cascade,
  an boolean not null default true,
  seit timestamptz not null default now(),
  aus_seit timestamptz,
  epoche integer not null default 1,
  geaendert_von uuid references users(id) on delete set null
);

create table if not exists e2e_sammlung_epochen (
  collection_id uuid not null references collections(id) on delete cascade,
  epoche integer not null,
  beginn timestamptz not null default now(),
  von_user_id uuid references users(id) on delete set null,
  kreis uuid[] not null default '{}',
  primary key (collection_id, epoche)
);

create table if not exists e2e_sammlung_schluessel (
  collection_id uuid not null,
  epoche integer not null,
  user_id uuid not null references users(id) on delete cascade,
  verpackt text not null,
  von_user_id uuid not null references users(id) on delete cascade,
  signatur text not null,
  erstellt_at timestamptz not null default now(),
  primary key (collection_id, epoche, user_id),
  foreign key (collection_id, epoche)
    references e2e_sammlung_epochen (collection_id, epoche) on delete cascade
);
create index if not exists e2e_sammlung_schluessel_user_idx on e2e_sammlung_schluessel (user_id);

create table if not exists e2e_dateien (
  wurzel_id uuid primary key,
  zustand text not null check (zustand in ('ausstehend', 'verschluesselt')),
  seit timestamptz not null default now(),
  angefordert_von uuid references users(id) on delete set null
);

create table if not exists e2e_datei_schluessel (
  wurzel_id uuid not null references e2e_dateien(wurzel_id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  verpackt text not null,
  von_user_id uuid not null references users(id) on delete cascade,
  signatur text not null,
  erstellt_at timestamptz not null default now(),
  primary key (wurzel_id, user_id)
);
create index if not exists e2e_datei_schluessel_user_idx on e2e_datei_schluessel (user_id);

create table if not exists e2e_sammlung_dateien (
  collection_id uuid not null references collections(id) on delete cascade,
  wurzel_id uuid not null references e2e_dateien(wurzel_id) on delete cascade,
  epoche integer not null,
  verpackt text not null,
  von_user_id uuid references users(id) on delete set null,
  primary key (collection_id, wurzel_id),
  foreign key (collection_id, epoche)
    references e2e_sammlung_epochen (collection_id, epoche) on delete cascade
);
create index if not exists e2e_sammlung_dateien_wurzel_idx on e2e_sammlung_dateien (wurzel_id);

-- Blinder Suchindex der Dateinamen in verschlüsselten Sammlungen (HMAC mit
-- dem Suchschlüssel der Sammlungs-Epoche, wie `e2e_suchindex` für Nachrichten).
create table if not exists e2e_datei_suchindex (
  collection_id uuid not null references collections(id) on delete cascade,
  wurzel_id uuid not null references e2e_dateien(wurzel_id) on delete cascade,
  token text not null,
  primary key (collection_id, wurzel_id, token)
);
create index if not exists e2e_datei_suchindex_token_idx on e2e_datei_suchindex (token);

-- Was schon verschlüsselt in Chats liegt (Stufe 3, Chats), als verschlüsselt
-- vermerken – dann bekommt es niemand ein zweites Mal verschlüsselt.
insert into e2e_dateien (wurzel_id, zustand)
select distinct a.wurzel_id, 'verschluesselt'
  from attachments a
  join messages m on m.id = a.message_id
 where a.wurzel_id is not null
   and a.mime = 'application/octet-stream'
   and a.file_name = 'verschluesselt.bin'
   and m.metadata ? 'e2e'
on conflict (wurzel_id) do nothing;

-- Geht die letzte Fassung einer Familie, gehen ihre Schlüssel mit.
create or replace function e2e_datei_weg() returns trigger
language plpgsql as $$
begin
  if old.wurzel_id is not null
     and not exists (select 1 from attachments where wurzel_id = old.wurzel_id and id <> old.id) then
    delete from e2e_dateien where wurzel_id = old.wurzel_id;
  end if;
  return old;
end
$$;

drop trigger if exists e2e_datei_weg on attachments;
create trigger e2e_datei_weg
  after delete on attachments
  for each row execute function e2e_datei_weg();

-- Darf `wer` die Datei `anhang` (ihre Familie) verschlüsseln und das Objekt
-- austauschen? Der Besitzer immer. Sonst nur, wenn der Besitzer andere seine
-- Bilder ablegen lässt (Modus B/C: `ohneErweitern`, `frei` – Konto gelöscht
-- zählt wie B), die Person die Datei sehen darf UND eine verschlüsselte
-- Sammlung sieht, in der die Familie liegt. Austauschen erweitert nie den
-- Kreis – es schützt nur; aber Fremde sollen keine Bytes unterschieben.
create or replace function e2e_darf_verschluesseln(anhang uuid, wer uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1
      from attachments a
      left join users u on u.id = a.besitzer_id
     where a.id = anhang
       and (a.besitzer_id = wer
            or ((a.besitzer_id is null
                 or coalesce(u.settings -> 'privacy' ->> 'bilderInSammlungen', 'nurIch') <> 'nurIch')
                and darf_anhang_sehen(a.id, wer)
                and exists (
                  select 1
                    from attachments f
                    join collection_items i on i.attachment_id = f.id and i.deleted_at is null
                    join e2e_sammlungen s on s.collection_id = i.collection_id and s.an
                   where f.wurzel_id = a.wurzel_id
                     and i.collection_id in (select sichtbare_sammlungen(wer)))))
  );
$$;
