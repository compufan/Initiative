import { useEffect, useState } from 'react';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { freigabeApi, useSpieleFreigabe, type FreigabeEintrag } from './freigabe.js';
import { tr } from '../../lib/sprache.js';

/**
 * Verwaltung → „Spiele dieser Instanz“: je Spiel ein Haken.
 *
 * Die Liste ist ausdrücklich – nie „alle“. Ein neues Spiel kommt also aus
 * und muss hier eingeschaltet werden, in jeder Instanz für sich.
 */
export function SpieleFreigabeCard() {
  const [eintraege, setEintraege] = useState<FreigabeEintrag[] | null>(null);
  const [auswahl, setAuswahl] = useState<Set<string>>(new Set());
  const [speichert, setSpeichert] = useState(false);

  function uebernehmen(liste: FreigabeEintrag[]) {
    setEintraege(liste);
    setAuswahl(new Set(liste.filter((e) => e.an).map((e) => e.key)));
  }

  useEffect(() => {
    void freigabeApi
      .lesen()
      .then(uebernehmen)
      .catch((error: unknown) =>
        toast(errorMessage(error, tr('Die Spiele konnten nicht geladen werden')), 'error'),
      );
  }, []);

  // Aus „Spiele einschalten“ (Spiele-Übersicht) kommend: gleich hierher.
  const geladen = eintraege != null;
  useEffect(() => {
    if (geladen && window.location.hash === '#spiele-freigabe') {
      document.getElementById('spiele-freigabe')?.scrollIntoView({ block: 'start' });
    }
  }, [geladen]);

  const geaendert =
    eintraege != null &&
    (eintraege.some((e) => e.an !== auswahl.has(e.key)) ||
      eintraege.filter((e) => e.an).length !== auswahl.size);

  async function speichern() {
    if (!eintraege) return;
    setSpeichert(true);
    try {
      const reihe = eintraege.map((e) => e.key).filter((key) => auswahl.has(key));
      uebernehmen(await freigabeApi.setzen(reihe));
      // Der eigene Katalog sofort – die Echtzeitmeldung kommt auch, aber später.
      void useSpieleFreigabe.getState().laden();
      toast(tr('Gespeichert'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setSpeichert(false);
    }
  }

  return (
    <section
      className="card stack"
      id="spiele-freigabe"
      aria-labelledby="adm-spiele-title"
      data-testid="spiele-freigabe"
    >
      <h2 className="prf-block-title" id="adm-spiele-title">
        {tr('Spiele dieser Instanz')}
      </h2>
      <p className="prf-hint">
        {tr(
          'Nur angehakte Spiele stehen den Mitgliedern zur Verfügung. Neue Spiele sind zunächst aus und müssen hier eingeschaltet werden.',
        )}
      </p>
      {eintraege == null ? (
        <p className="muted">{tr('Wird geladen …')}</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {eintraege.map((spiel) => (
            <label key={spiel.key} className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
              <input
                type="checkbox"
                checked={auswahl.has(spiel.key)}
                data-testid={`spiel-freigabe-${spiel.key}`}
                onChange={(event) => {
                  const neu = new Set(auswahl);
                  if (event.target.checked) neu.add(spiel.key);
                  else neu.delete(spiel.key);
                  setAuswahl(neu);
                }}
              />
              <span>
                <strong>
                  <span aria-hidden="true">{spiel.emoji}</span>
                  {spiel.name}
                </strong>
                <br />
                <span className="muted">{spiel.description}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      <p className="prf-hint">
        {tr(
          'Ausgeschaltet heisst: keine neuen Partien, keine Züge in laufenden Partien (aufgeben geht weiter) und keine Statistik. Gespeichert bleibt alles – wieder eingeschaltet, geht es weiter.',
        )}
      </p>
      <div className="row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!geaendert || speichert}
          onClick={() => void speichern()}
          data-testid="spiele-freigabe-speichern"
        >
          {speichert ? tr('Wird gespeichert …') : tr('Speichern')}
        </button>
      </div>
    </section>
  );
}
