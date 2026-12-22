-- Wiederholungen in der Zeitzone des Termins.
--
-- Serien wurden in UTC fortgeschrieben: „jeden Dienstag 19 Uhr“ in Berlin lag
-- nach der Zeitumstellung um 18 oder 20 Uhr, und BYDAY traf bei Terminen kurz
-- nach Mitternacht den Vortag. Jetzt läuft die Reihe in der Wanduhrzeit dieser
-- Zone (IANA-Name, siehe `recurrence.rs`). Die App schickt die Zone des
-- Geräts beim Anlegen und Ändern mit; alle bisherigen Termine gelten als
-- Berliner Zeit – so wie die App bisher ausschliesslich genutzt wurde.
--
-- Wiederholbar.

alter table calendar_events
  add column if not exists zeitzone text not null default 'Europe/Berlin';
