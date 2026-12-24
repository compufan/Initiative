import { hilfeOeffnen } from './hilfeStore.js';
import { tr } from '../../lib/sprache.js';

/** Einstellungen → Hilfe: Erste Schritte, Fehler melden. „Was ist neu“ steht ganz oben. */
export function HilfeCard() {
  return (
    <section className="card stack" id="hilfe" aria-labelledby="hlf-karte-titel">
      <h2 className="prf-block-title" id="hlf-karte-titel">
        {tr('Hilfe')}
      </h2>
      <button
        type="button"
        className="btn btn-block"
        data-tipp={tr(
          'Installation, Mitteilungen, Profil und E-Mail Schritt für Schritt einrichten',
        )}
        onClick={() => hilfeOeffnen('ersteSchritte')}
      >
        {tr('🧭 Erste Schritte')}
      </button>
      <button
        type="button"
        className="btn btn-block"
        data-tipp={tr('Etwas klappt nicht? Beschreibung und Gerätedaten gehen an die Admins')}
        onClick={() => hilfeOeffnen('fehler')}
      >
        {tr('🐞 Fehler melden')}
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-block"
        onClick={() => hilfeOeffnen('meineFehler')}
      >
        {tr('Meine Fehlermeldungen')}
      </button>
      <p className="prf-hint">
        {tr(
          'Beim Melden siehst du vorher genau, welche Gerätedaten mitgehen. Nachrichten und Passwörter sind nie dabei.',
        )}
      </p>
    </section>
  );
}
