-- HEIC-, HEIF- und AVIF-Fotos (iPhone): Aufnahmedatum und Ort liest die API
-- jetzt auch daraus. Was dafür schon als erledigt galt, kommt noch einmal
-- dran. Den Bildinhalt (`stufe = 'bild'`) merkt die API selbst wieder vor,
-- sobald der Inhaltsdienst meldet, dass er HEIC kann (`heif_nachholen`).
--
-- Läuft in jedem Schema einer Instanz.

update attachments
   set aufnahme_geprueft = null
 where aufnahme_geprueft and aufgenommen_at is null and status = 'ready'
   and mime ~* '^image/(heic|heif|avif)';

update inhalt_auftraege j
   set zustand = 'offen', versuche = 0, fehler = null, naechster_at = null, erledigt_at = null
 where j.stufe = 'text' and j.zustand = 'nicht_lesbar'
   and exists (select 1 from attachments a
                where (a.id = j.wurzel_id or a.wurzel_id = j.wurzel_id)
                  and a.kind = 'image' and a.mime ~* '^image/(heic|heif|avif)');
