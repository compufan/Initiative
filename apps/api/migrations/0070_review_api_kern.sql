-- Indizes für Fremdschlüssel auf `messages` – gebraucht beim LÖSCHEN.
--
-- Wird eine Nachricht gelöscht (selbstlöschende Nachrichten: jede Minute ein
-- Stapel; ein ganzer Chat: alle seine Nachrichten in einer Kaskade), führt
-- Postgres für jeden Fremdschlüssel auf `messages` ein `on delete set null`
-- aus und sucht die betroffenen Zeilen über die Spalte des Fremdschlüssels.
-- Ohne Index liest es dafür die GANZE Tabelle – je gelöschter Nachricht.
-- Bei `messages.reply_to_id` ist das die grösste Tabelle überhaupt, und ein
-- Chat mit hunderttausend Nachrichten zu löschen hiess hunderttausendmal durch
-- alle Nachrichten aller Chats (quadratisch, unter Sperren).
--
-- Alle teilweise (`where … is not null`): Die Suche lautet `spalte = $1`, der
-- Planer nimmt den kleinen Index, und Zeilen ohne Bezug kosten beim Schreiben
-- nichts.
--
-- Bewusst NICHT `conversation_members.last_read_message_id`: Die Spalte
-- ändert sich bei jedem Lesen. Ein Index darauf verhinderte die
-- HOT-Aktualisierung genau des häufigsten Schreibvorgangs dieser Tabelle;
-- sie hat eine Zeile je Mitgliedschaft und ist im Vergleich klein.
--
-- Wie 0029/0031 ohne `concurrently` (sqlx: eine Transaktion je Migration).

create index if not exists messages_reply_to_idx
  on messages (reply_to_id) where reply_to_id is not null;
create index if not exists collection_items_message_idx
  on collection_items (message_id) where message_id is not null;
create index if not exists calendar_events_message_idx
  on calendar_events (message_id) where message_id is not null;
create index if not exists polls_message_idx
  on polls (message_id) where message_id is not null;
create index if not exists poll_placements_message_idx
  on poll_placements (message_id) where message_id is not null;
create index if not exists game_sessions_message_idx
  on game_sessions (message_id) where message_id is not null;
create index if not exists bierjunge_antworten_nachricht_idx
  on bierjunge_antworten (nachricht_id) where nachricht_id is not null;

-- Wem ein Bild gehört (0066): Beim Löschen eines Kontos setzt Postgres
-- `besitzer_id` auf null und suchte dafür ohne Index durch alle Anhänge.
create index if not exists attachments_besitzer_idx
  on attachments (besitzer_id) where besitzer_id is not null;

-- Doppelt: `storage_key` ist schon der Primärschlüssel der Müllliste (0013);
-- der Index aus 0019 kostet nur Schreibarbeit.
drop index if exists storage_muell_key_idx;
