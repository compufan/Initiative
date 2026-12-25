import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { tr } from '../lib/sprache.js';

/**
 * Eine lange Erklärung, eingeklappt auf zwei Zeilen – mit „Mehr“ und
 * „Weniger“. Passt der Text ohnehin hinein, gibt es keinen Knopf. Der ganze
 * Text steht immer in der Seite, Vorleseprogramme lesen ihn auch eingeklappt.
 *
 * Nicht für das gedacht, was man vor einer Entscheidung gelesen haben muss
 * (Löschen, Lizenzen): Das bleibt offen stehen.
 */
export function LangText({
  className,
  style,
  children,
  testId,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  testId?: string;
}) {
  const [offen, setOffen] = useState(false);
  const [zuLang, setZuLang] = useState(false);
  const text = useRef<HTMLSpanElement>(null);
  const id = useId();

  useEffect(() => {
    const el = text.current;
    if (!el || offen) return;
    const messen = () => setZuLang(el.scrollHeight > el.clientHeight + 2);
    messen();
    // Drehen, Schriftgrösse, eine Karte klappt auf: neu messen.
    if (typeof ResizeObserver === 'undefined') return;
    const waechter = new ResizeObserver(messen);
    waechter.observe(el);
    return () => waechter.disconnect();
  }, [offen, children]);

  return (
    <p className={className} style={style} data-testid={testId}>
      <span id={id} ref={text} className={offen ? undefined : 'langtext-zu'}>
        {children}
      </span>
      {(zuLang || offen) && (
        <button
          type="button"
          className="langtext-knopf"
          aria-expanded={offen}
          aria-controls={id}
          onClick={() => setOffen(!offen)}
        >
          {offen ? tr('Weniger ▴') : tr('Mehr ▾')}
        </button>
      )}
    </p>
  );
}
