-- Profil und Namen je Chat.
--
-- `users.spitzname`: freiwilliger Spitzname im Profil. Wer ihn sieht, regelt
-- `settings.privacy.spitzname` (wie `bio` und `geburtstag`, siehe
-- `services::privatsphaere`).
--
-- `conversation_members.beiname` / `.titel`: gelten nur in diesem Chat.
-- Der Spitzname je Chat ist das bestehende `nickname`. Den Beinamen setzt
-- jeder nur für sich; den Titel in Gruppen Besitzer und Admins (für alle,
-- sich selbst eingeschlossen), im Direktchat jeder für beide.
-- Höchstens 32 Zeichen, geprüft im Server (`modules::conversations`).
--
-- Wiederholbar.

alter table users add column if not exists spitzname text;
alter table conversation_members add column if not exists beiname text;
alter table conversation_members add column if not exists titel text;
