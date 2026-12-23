import { useEffect, useState } from 'react';
import { useHilfe, hilfeOeffnen } from './hilfeStore.js';
import { alleNeuigkeiten, bandAusblenden, bandEintrag, datumText } from './neuigkeiten.js';
import './hilfe.css';

/**
 * Band oben in der Chatliste: „✨ Neu: …“ – zwei Wochen lang für den neuesten
 * Eintrag, bis er gelesen oder weggetippt ist. Ein Tipp öffnet „Was ist neu“.
 */
export function NeuigkeitenBand() {
  const [eintrag, setEintrag] = useState(() => bandEintrag());
  const blatt = useHilfe((state) => state.blatt);

  // Nach dem Schliessen des Blattes neu nachsehen – es blendet das Band aus.
  useEffect(() => {
    if (blatt === null) setEintrag(bandEintrag());
  }, [blatt]);

  if (!eintrag) return null;
  return (
    <div className="hlf-band" role="region" aria-label="Neu in der App">
      <button
        type="button"
        className="hlf-band-haupt"
        data-tipp="Was sich in den letzten Versionen geändert hat"
        onClick={() => hilfeOeffnen('neuigkeiten')}
      >
        <span aria-hidden="true">✨</span>
        <span className="hlf-band-text">
          <strong>Neu:</strong> {eintrag.titel}
        </span>
        <span className="hlf-band-mehr">Ansehen ›</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Hinweis ausblenden"
        data-tipp="Hinweis ausblenden – „Was ist neu“ bleibt in den Einstellungen"
        onClick={() => {
          bandAusblenden(eintrag.nr);
          setEintrag(null);
        }}
      >
        ✕
      </button>
    </div>
  );
}

/** Ganz oben in den Einstellungen: der neueste Eintrag und der Weg zu allen. */
export function NeuigkeitenKarte() {
  const neueste = alleNeuigkeiten()[0];
  if (!neueste) return null;
  return (
    <section className="card stack" id="neuigkeiten" aria-labelledby="hlf-neu-karte-titel">
      <h2 className="prf-block-title" id="hlf-neu-karte-titel">
        ✨ Was ist neu
      </h2>
      <div>
        <p className="hlf-neu-titel">{neueste.titel}</p>
        <p className="prf-hint">{datumText(neueste.datum)}</p>
      </div>
      <ul className="hlf-neu-punkte">
        {neueste.punkte.slice(0, 3).map((punkt) => (
          <li key={punkt}>{punkt}</li>
        ))}
      </ul>
      <button type="button" className="btn btn-block" onClick={() => hilfeOeffnen('neuigkeiten')}>
        Alle Neuigkeiten
      </button>
    </section>
  );
}
