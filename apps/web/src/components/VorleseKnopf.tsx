import { absaetze } from '../lib/vorlesen/seite.js';
import { stoppen, useVorlesen, vorlesen } from '../lib/vorlesen/vorlesen.js';
import { tr } from '../lib/sprache.js';

function seiteVorlesen(): void {
  if (useVorlesen.getState().titel !== null) {
    stoppen();
    return;
  }
  void vorlesen(absaetze(), document.querySelector('.app-header h1')?.textContent || tr('Seite'));
}

/** 🔊 – liest die Seite ab der Stelle vor, die zu sehen ist, oder das Markierte. */
export function VorleseKnopf({ immer = false }: { immer?: boolean }) {
  const an = useVorlesen((s) => s.einstellung.knopf === true);
  const liest = useVorlesen((s) => s.titel !== null);
  if (!an && !immer) return null;
  const text = liest ? tr('Vorlesen beenden') : tr('Diese Seite vorlesen');
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={text}
      data-tipp={text}
      data-testid="vorlese-knopf"
      // Sonst wäre die Markierung schon weg, wenn der Klick ankommt.
      onPointerDown={(e) => e.preventDefault()}
      onClick={seiteVorlesen}
    >
      {liest ? '🔇' : '🔊'}
    </button>
  );
}
