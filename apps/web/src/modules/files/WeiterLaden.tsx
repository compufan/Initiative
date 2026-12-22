import { useEffect, useRef } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { useFiles } from './state.js';

/**
 * Lädt die nächste Seite einer Chat-Sammlung bzw. von „Meine Uploads“, sobald
 * das Ende der Kacheln in Sicht kommt – ohne feste Obergrenze. Dazu ein Knopf,
 * falls der Browser keinen `IntersectionObserver` kennt oder man lieber tippt.
 */
export function WeiterLaden({ collectionId }: { collectionId: string }) {
  const weiter = useFiles((state) => state.weiter[collectionId] ?? null);
  const laedt = useFiles((state) => Boolean(state.laedtWeiter[collectionId]));
  const loadMore = useFiles((state) => state.loadMore);
  const marke = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const ziel = marke.current;
    if (!weiter || !ziel || typeof IntersectionObserver === 'undefined') return undefined;
    const beobachter = new IntersectionObserver(
      (eintraege) => {
        if (eintraege.some((eintrag) => eintrag.isIntersecting)) void loadMore(collectionId);
      },
      { rootMargin: '600px 0px' },
    );
    beobachter.observe(ziel);
    return () => beobachter.disconnect();
  }, [weiter, collectionId, loadMore]);

  if (!weiter) return null;
  return (
    <div ref={marke} className="fil-weiter" data-testid="dateien-weiter">
      {laedt ? (
        <Spinner label="Weitere Dateien werden geladen …" />
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => void loadMore(collectionId)}>
          Weitere laden
        </button>
      )}
    </div>
  );
}
