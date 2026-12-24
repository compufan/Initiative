import { useEffect, useState } from 'react';
import { useHilfe, hilfeOeffnen } from './hilfeStore.js';
import { alleNeuigkeiten, bandAusblenden, bandEintrag, datumText } from './neuigkeiten.js';
import { aenderungenLaden, type AenderungsTag } from './aenderungen.js';
import './hilfe.css';
import { tr } from '../../lib/sprache.js';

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
    <div className="hlf-band" role="region" aria-label={tr('Neu in der App')}>
      <button
        type="button"
        className="hlf-band-haupt"
        data-tipp={tr('Was sich in den letzten Versionen geändert hat')}
        onClick={() => hilfeOeffnen('neuigkeiten')}
      >
        <span aria-hidden="true">✨</span>
        <span className="hlf-band-text">
          <strong>{tr('Neu:')}</strong>
          {eintrag.titel}
        </span>
        <span className="hlf-band-mehr">{tr('Ansehen ›')}</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Hinweis ausblenden')}
        data-tipp={tr('Hinweis ausblenden – „Was ist neu“ bleibt in den Einstellungen')}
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
  const [protokoll, setProtokoll] = useState<AenderungsTag | null>(null);
  useEffect(() => {
    let aktiv = true;
    void aenderungenLaden().then((tage) => aktiv && setProtokoll(tage[0] ?? null));
    return () => {
      aktiv = false;
    };
  }, []);
  const hoehepunkt = alleNeuigkeiten()[0];
  // Ist das Protokoll neuer als der letzte Höhepunkt, steht es vorn.
  const neueste =
    protokoll && (!hoehepunkt || protokoll.datum > hoehepunkt.datum)
      ? {
          titel: tr('Neueste Änderungen'),
          datum: protokoll.datum,
          punkte: protokoll.bereiche.flatMap((b) => b.punkte.map((p) => `${b.name}: ${p.text}`)),
        }
      : hoehepunkt;
  if (!neueste) return null;
  return (
    <section className="card stack" id="neuigkeiten" aria-labelledby="hlf-neu-karte-titel">
      <h2 className="prf-block-title" id="hlf-neu-karte-titel">
        {tr('✨ Was ist neu')}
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
        {tr('Alle Neuigkeiten')}
      </button>
    </section>
  );
}
