-- Welche Spiele eine Instanz anbietet – eine ausdrückliche Liste.
--
-- Ein Admin der Instanz hakt unter Verwaltung → „Spiele dieser Instanz“ an,
-- was zur Verfügung steht. Es gibt kein „alle“: Steht ein Spiel nicht in
-- dieser Tabelle, ist es aus. Deshalb beginnt jede Instanz – auch die erste –
-- leer, und ein später hinzugekommenes Spiel muss in jeder Instanz eigens
-- eingeschaltet werden.
--
-- Laufende Partien und gespeicherte Statistiken bleiben liegen, wenn ein
-- Spiel ausgeschaltet wird; der Server nimmt nur keine Züge mehr an und zeigt
-- die Statistik nicht. Wieder eingeschaltet, ist alles wieder da.
--
-- Diese Datei läuft auch im Schema jeder weiteren Instanz (siehe 0109) –
-- deshalb `if not exists` und keine Schemanamen.

create table if not exists spiele_freigabe (
  spiel text primary key,
  seit timestamptz not null default now(),
  -- Wer es eingeschaltet hat (ohne Fremdschlüssel: ein globaler Admin hat
  -- nicht zwingend ein Profil, das bleibt).
  von uuid
);
