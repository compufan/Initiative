-- WhatsApp-Import: „Ja, das bin ich“.
--
-- Die zugeordnete Person kann ihre Zuordnung bestätigen. Danach ändert sie
-- niemand mehr ausser ihr selbst – weder wer importiert hat noch die Admins
-- der Gruppe (geprüft in `whatsapp_import/zuordnung.rs`). Hebt sie sie auf,
-- ist der Name wieder offen und die Bestätigung weg; jede neue Zuordnung
-- beginnt unbestätigt.
--
-- Wiederholbar und schnell: eine leere Spalte.
alter table whatsapp_import_namen add column if not exists bestaetigt_at timestamptz;
