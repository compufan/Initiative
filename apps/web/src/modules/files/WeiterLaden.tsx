import { useEffect, useRef } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

/**
 * Lädt die nächste Seite einer Chat-Sammlung bzw. von „Meine Uploads“, sobald
 * das Ende der Kacheln in Sicht kommt – ohne feste Obergrenze. Dazu ein Knopf,
 * falls der Browser keinen `IntersectionObserver` kennt oder man lieber tippt.
 */
export function WeiterLaden({ collectionId }: { collectionId: string }) {
  const weiter = useFiles((state) => state.weiter[collectionId] ?? null);
  const laedt = useFiles((state) => Boolean(state.laedtWeiter[collectionId]));
  const loadMore = useFiles((state) => state.loadMore);
  return (
    <WeiterMarke
      mehr={Boolean(weiter)}
      laedt={laedt}
      onWeiter={() => void loadMore(collectionId)}
      testId="dateien-weiter"
    />
  );
}

/** Dasselbe für jede Liste mit Seiten – etwa die Dateisuche. */
export function WeiterMarke({
  mehr,
  laedt,
  onWeiter,
  testId,
}: {
  mehr: boolean;
  laedt: boolean;
  onWeiter: () => void;
  testId?: string;
}) {
  const marke = useRef<HTMLDivElement | null>(null);
  const rueckruf = useRef(onWeiter);
  rueckruf.current = onWeiter;

  useEffect(() => {
    const ziel = marke.current;
    if (!mehr || laedt || !ziel || typeof IntersectionObserver === 'undefined') return undefined;
    const beobachter = new IntersectionObserver(
      (eintraege) => {
        if (eintraege.some((eintrag) => eintrag.isIntersecting)) rueckruf.current();
      },
      { rootMargin: '600px 0px' },
    );
    beobachter.observe(ziel);
    return () => beobachter.disconnect();
  }, [mehr, laedt]);

  if (!mehr) return null;
  return (
    <div ref={marke} className="fil-weiter" data-testid={testId}>
      {laedt ? (
        <Spinner label={tr('Weitere Dateien werden geladen …')} />
      ) : (
        <button type="button" className="btn btn-sm" onClick={onWeiter}>
          {tr('Weitere laden')}
        </button>
      )}
    </div>
  );
}
