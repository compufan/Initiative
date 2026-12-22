import { Sheet } from '../../components/Sheet.js';
import { datumText, type Neuigkeit } from './neuigkeiten.js';
import './hilfe.css';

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
    <Sheet open={open} onClose={onClose} title={nurNeue ? 'Neu in dieser Version' : 'Was ist neu'}>
      <div className="stack">
        {nurNeue && (
          <p className="prf-hint">Die App wurde gerade aktualisiert. Das hat sich geändert:</p>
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
        <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
          Alles klar
        </button>
      </div>
    </Sheet>
  );
}
