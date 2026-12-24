import { useEffect, useState, type ReactNode } from 'react';
import { tr } from '../../lib/sprache.js';

/**
 * Der verkleinerte Anruf: eine schmale Leiste oben, darunter bleibt die ganze
 * App bedienbar. Sie schiebt die App nach unten (`--safe-top`), statt etwas zu
 * verdecken – weder den Kopf eines Chats noch das Schreibfeld.
 */
export function AnrufLeiste({
  symbol,
  titel,
  status,
  stumm,
  hinweis,
  onZurueck,
  onStumm,
  onAuflegen,
  testId,
}: {
  symbol: string;
  titel: string;
  status: string;
  stumm: boolean;
  hinweis?: { text: string; onClick?: () => void } | null;
  onZurueck: () => void;
  /** Fehlt, solange es nichts stummzuschalten gibt. */
  onStumm?: () => void;
  onAuflegen?: () => void;
  testId: string;
}) {
  useEffect(() => {
    const wurzel = document.documentElement;
    wurzel.dataset.anrufLeiste = '';
    return () => {
      delete wurzel.dataset.anrufLeiste;
    };
  }, []);
  return (
    <div className="anruf-leiste" data-testid={testId} role="region" aria-label={tr('Anruf')}>
      <button
        type="button"
        className="anruf-leiste-zurueck"
        aria-label={tr('Zurück zum Anruf: {titel}', { titel })}
        onClick={onZurueck}
      >
        <span aria-hidden="true">{symbol}</span> {titel} · {status}
      </button>
      {hinweis &&
        (hinweis.onClick ? (
          <button type="button" className="anruf-leiste-hinweis" onClick={hinweis.onClick}>
            {hinweis.text}
          </button>
        ) : null)}
      {onStumm && (
        <button
          type="button"
          className={`icon-btn${stumm ? ' anruf-leiste-an' : ''}`}
          aria-pressed={stumm}
          aria-label={tr('Stumm')}
          onClick={onStumm}
        >
          {stumm ? '🔇' : '🎙️'}
        </button>
      )}
      {onAuflegen && (
        <button
          type="button"
          className="icon-btn anruf-leiste-rot"
          aria-label={tr('Auflegen')}
          onClick={onAuflegen}
        >
          ✆
        </button>
      )}
    </div>
  );
}

/** Das Bild von drüben, klein über der App; mit ✕ für den Fall, dass es stört. */
export function MiniBild({
  titel,
  onZurueck,
  children,
}: {
  titel: string;
  onZurueck: () => void;
  children: ReactNode;
}) {
  const [weg, setWeg] = useState(false);
  if (weg) return null;
  return (
    <div className="anruf-mini" data-testid="anruf-mini">
      <button
        type="button"
        className="anruf-mini-bild"
        aria-label={tr('Zurück zum Anruf: {titel}', { titel })}
        onClick={onZurueck}
      >
        {children}
      </button>
      <button
        type="button"
        className="anruf-mini-weg"
        aria-label={tr('Ausblenden')}
        onClick={() => setWeg(true)}
      >
        ✕
      </button>
    </div>
  );
}

/** Der Knopf, der den Anruf klein macht – mit Text, damit man ihn findet. */
export function ZurAppKnopf({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="anruf-zur-app"
      title={tr('Verkleinern – der Anruf läuft weiter')}
      onClick={onClick}
    >
      <span aria-hidden="true">⌄</span> {tr('Zur App')}
    </button>
  );
}
