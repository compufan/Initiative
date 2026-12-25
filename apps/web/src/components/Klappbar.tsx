import { useEffect, useRef, type ReactNode } from 'react';
import { KLAPP_AUF, useSeitensuche } from '../lib/seitensuche.js';

/**
 * Inhalt, der nur aufgeklappt gezeichnet wird – ausser während der
 * Seitensuche: Dann steht er unsichtbar da, damit sie ihn findet, und
 * `onTreffer` klappt ihn auf.
 *
 * Wer aufklappt, merkt sich das nur im Zustand der Ansicht: Verlässt man die
 * Seite, ist der Bereich wieder zu.
 */
export function Klappbar({
  auf,
  onTreffer,
  children,
}: {
  auf: boolean;
  onTreffer: () => void;
  children: ReactNode;
}) {
  const sucht = useSeitensuche((s) => s.sucht);
  const ref = useRef<HTMLDivElement>(null);
  const melden = useRef(onTreffer);
  melden.current = onTreffer;
  const da = auf || sucht;

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const hoeren = () => melden.current();
    el.addEventListener(KLAPP_AUF, hoeren);
    return () => el.removeEventListener(KLAPP_AUF, hoeren);
  }, [da]);

  if (!da) return null;
  return (
    <div ref={ref} className="klappbar" hidden={!auf} data-klapp-zu={auf ? undefined : ''}>
      {children}
    </div>
  );
}
