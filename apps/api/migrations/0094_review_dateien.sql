-- Review „Dateien“: Ein Besitzwechsel (WhatsApp-Zuordnung, Migration 0092)
-- lässt keine Freigabe der bisherigen Besitzerin zurück.
--
-- `whatsapp_besitz_setzen` schrieb nur `besitzer_id` um. Was die bisherige
-- Besitzerin ALS Besitzerin getan hatte, galt aber weiter als Freigabe der
-- neuen:
--
--   * Ihre Ablagen in Sammlungen blieben `freigegeben` – jede Person, die eine
--     solche Sammlung SPÄTER bekam, sah die Datei, obwohl die neue
--     Besitzerin sie dort nie hingelegt hat (bei ihrer Vorgabe „nur ich“
--     dürfte dort gar niemand sonst ablegen).
--   * Ihr Profilbild aus dieser Familie blieb stehen – sichtbar für alle
--     Angemeldeten, und zurücknehmen konnte es die neue Besitzerin nicht
--     (`entziehen` „profilbild“ betrifft nur das eigene Profil).
--
-- Jetzt, nur wenn sich der Besitz wirklich ändert: Einträge, die nicht die
-- neue Besitzerin abgelegt hat, gelten wie jeder fremde Eintrag nur noch für
-- die, die die Sammlung JETZT sehen (`collection_item_zugang`, wie 0068) –
-- niemand verliert etwas, das er schon sah, aber es kommt niemand dazu. Ein
-- Profilbild aus der Familie wird bei allen ausser der neuen Besitzerin
-- entfernt. Gruppenbilder, Termine und Kasse kann die neue Besitzerin in
-- „Wo ist diese Datei?“ selbst zurücknehmen; sie bleiben.
--
-- Sonst wie 0092 (Sperren und Ausschlüsse gehen mit, `gewaehrt` neu rechnen).

create or replace function whatsapp_besitz_setzen(wurzel uuid, neu uuid)
returns void
language sql
as $$
  insert into collection_item_zugang (item_id, user_id)
  select i.id, p
    from attachments f
    join collection_items i
      on i.attachment_id = f.id and i.deleted_at is null and i.freigegeben,
         lateral wer_sieht_sammlung(i.collection_id) as p
   where f.wurzel_id = wurzel and p is not null
     and i.added_by is distinct from neu
     and exists (select 1 from attachments w
                  where w.id = wurzel and w.besitzer_id is distinct from neu)
  on conflict do nothing;
  update collection_items i
     set freigegeben = false, updated_at = now()
    from attachments f
   where f.id = i.attachment_id and f.wurzel_id = wurzel and i.freigegeben
     and i.added_by is distinct from neu
     and exists (select 1 from attachments w
                  where w.id = wurzel and w.besitzer_id is distinct from neu);
  update users u
     set avatar_attachment_id = null
   where u.avatar_attachment_id in (select f.id from attachments f where f.wurzel_id = wurzel)
     and u.id is distinct from neu
     and exists (select 1 from attachments w
                  where w.id = wurzel and w.besitzer_id is distinct from neu);
  update attachments a
     set besitzer_id = neu,
         uploader_id = case when a.id = wurzel then neu else a.uploader_id end,
         geteilt     = case when a.id = wurzel then true
                            else a.uploader_id is not null and a.uploader_id = neu end
   where a.wurzel_id = wurzel;
  update datei_schutz s
     set besitzer_id = neu, geaendert_at = now()
   where s.wurzel_id = wurzel and s.besitzer_id is distinct from neu;
  select datei_gewaehrt_neu(wurzel);
$$;
