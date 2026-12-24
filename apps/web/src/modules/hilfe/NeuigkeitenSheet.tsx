import { useEffect, useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { AktualisierenKnopf } from '../../screens/AktualisierenKnopf.js';
import {
  aenderungenLaden,
  alsGesehenMerken,
  neueCommits,
  type AenderungsTag,
} from './aenderungen.js';
import { datumText, type Neuigkeit } from './neuigkeiten.js';
import './hilfe.css';
import { tr } from '../../lib/sprache.js';

/**
 * „Was ist neu“: nach einem Update nur das Neue, aus den Einstellungen alles.
 */
export function NeuigkeitenSheet({
  open,
  onClose,
  eintraege,
  nurNeue,
}: {
  open: boolean;
  onClose: () => void;
  eintraege: Neuigkeit[];
  /** Nach einem Update: andere Überschrift, damit klar ist, warum es aufgeht. */
  nurNeue: boolean;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={nurNeue ? tr('Neu in dieser Version') : tr('Was ist neu')}
    >
      <div className="stack">
        {/* Das Band oben liegt hinter dem Blatt – hier noch einmal greifbar. */}
        <AktualisierenKnopf className="btn btn-primary btn-block" />
        {nurNeue && (
          <p className="prf-hint">
            {tr('Die App wurde gerade aktualisiert. Das hat sich geändert:')}
          </p>
        )}
        {!nurNeue && <Aenderungsprotokoll offen={open} />}
        {!nurNeue && eintraege.length > 0 && (
          <h3 className="hlf-zwischentitel">{tr('Größere Neuerungen')}</h3>
        )}
        {eintraege.map((eintrag) => (
          <section key={eintrag.nr} className="hlf-neu" aria-labelledby={`hlf-neu-${eintrag.nr}`}>
            <h3 id={`hlf-neu-${eintrag.nr}`} className="hlf-neu-titel">
              {eintrag.titel}
            </h3>
            <p className="prf-hint">{datumText(eintrag.datum)}</p>
            <ul className="hlf-neu-punkte">
              {eintrag.punkte.map((punkt) => (
                <li key={punkt}>{punkt}</li>
              ))}
            </ul>
          </section>
        ))}
        {nurNeue && <Aenderungsprotokoll offen={open} />}
        <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
          {tr('Alles klar')}
        </button>
      </div>
    </Sheet>
  );
}

/** Wie viele Tage ohne Aufklappen zu sehen sind. */
const SOFORT_TAGE = 2;

/** Das ganze Protokoll: die neuesten Tage gleich, der Rest aufklappbar. */
function Aenderungsprotokoll({ offen }: { offen: boolean }) {
  const [tage, setTage] = useState<AenderungsTag[] | null>(null);
  const [neu, setNeu] = useState<Set<string>>(new Set());
  const [aufgeklappt, setAufgeklappt] = useState(false);

  useEffect(() => {
    if (!offen) return;
    let aktiv = true;
    void aenderungenLaden().then((liste) => {
      if (!aktiv) return;
      setTage(liste);
      setNeu(neueCommits(liste));
      alsGesehenMerken(liste);
    });
    return () => {
      aktiv = false;
    };
  }, [offen]);

  if (!tage?.length) return null;
  const anzahlNeu = neu.size;
  return (
    <section className="hlf-protokoll" aria-label={tr('Änderungsprotokoll')}>
      <h3 className="hlf-zwischentitel">
        {tr('Neueste Änderungen')}
        {anzahlNeu > 0 && (
          <span className="hlf-neu-marke">{tr('{anzahlNeu} neu', { anzahlNeu })}</span>
        )}
      </h3>
      {(aufgeklappt ? tage : tage.slice(0, SOFORT_TAGE)).map((tag, i) => (
        <details key={tag.datum} className="hlf-tag" open={i === 0}>
          <summary>
            {datumText(tag.datum)}
            {tag.commits.some((c) => neu.has(c)) && (
              <span className="hlf-neu-marke">{tr('neu')}</span>
            )}
          </summary>
          {tag.bereiche.map((bereich) => (
            <div key={bereich.name} className="hlf-bereich">
              <h4>{bereich.name}</h4>
              <ul className="hlf-neu-punkte">
                {bereich.punkte.map((punkt) => (
                  <li
                    key={punkt.commit}
                    className={neu.has(punkt.commit) ? 'hlf-ist-neu' : undefined}
                  >
                    {punkt.text}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      ))}
      {tage.length > SOFORT_TAGE && (
        <button
          type="button"
          className="btn btn-block"
          aria-expanded={aufgeklappt}
          onClick={() => setAufgeklappt((a) => !a)}
        >
          {aufgeklappt ? tr('Ältere Änderungen ausblenden') : tr('Alle Änderungen anzeigen')}
        </button>
      )}
    </section>
  );
}
