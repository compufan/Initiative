import { hilfeOeffnen } from './hilfeStore.js';

/** Einstellungen → Hilfe: Erste Schritte, Was ist neu, Fehler melden. */
export function HilfeCard() {
  return (
    <section className="card stack" id="hilfe" aria-labelledby="hlf-karte-titel">
      <h2 className="prf-block-title" id="hlf-karte-titel">
        Hilfe
      </h2>
      <button
        type="button"
        className="btn btn-block"
        data-tipp="Installation, Mitteilungen, Profil und E-Mail Schritt für Schritt einrichten"
        onClick={() => hilfeOeffnen('ersteSchritte')}
      >
        🧭 Erste Schritte
      </button>
      <button
        type="button"
        className="btn btn-block"
        data-tipp="Was sich in den letzten Versionen geändert hat"
        onClick={() => hilfeOeffnen('neuigkeiten')}
      >
        ✨ Was ist neu
      </button>
      <button
        type="button"
        className="btn btn-block"
        data-tipp="Etwas klappt nicht? Beschreibung und Gerätedaten gehen an die Admins"
        onClick={() => hilfeOeffnen('fehler')}
      >
        🐞 Fehler melden
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-block"
        onClick={() => hilfeOeffnen('meineFehler')}
      >
        Meine Fehlermeldungen
      </button>
      <p className="prf-hint">
        Beim Melden siehst du vorher genau, welche Gerätedaten mitgehen. Nachrichten und Passwörter
        sind nie dabei.
      </p>
    </section>
  );
}
