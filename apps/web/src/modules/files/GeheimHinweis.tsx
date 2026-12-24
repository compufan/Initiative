import { useEffect } from 'react';
import { formatBytes } from '@initiative/shared';
import {
  modellAbbrechen,
  modelleLaden,
  modellHolen,
  useGeheimIndex,
  wenigSpeicher,
} from '../../lib/geheimIndex/zustand.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

/**
 * Unter „Nach Inhalt suchen“, wenn es verschlüsselte Dateien mit erfasstem
 * Inhalt gibt: Was geht dabei an den Server – und wie es ohne geht.
 */
export default function GeheimHinweis({
  serverFrage,
  onModell,
}: {
  /** Der Suchbegriff ging gerade zum Umrechnen an den Server. */
  serverFrage: boolean;
  onModell: () => void;
}) {
  const s = useGeheimIndex();
  useEffect(() => {
    if (!s.modelle) void modelleLaden();
  }, [s.modelle]);
  const text = s.modelle?.find((m) => m.id === 'text');
  const laedt = s.laden['text'];
  const fehlt = text && !s.installiert.has('text') && !wenigSpeicher();

  if (!serverFrage && !fehlt) return null;
  return (
    <p className="fil-hint" data-testid="datei-suche-geheim">
      {serverFrage && tr('Dein Suchbegriff geht dafür an den Server, deine Dateien nicht. ')}
      {fehlt && (
        <>
          {laedt ? (
            <>
              <span aria-live="polite">
                {tr('Modell wird geladen … {geladen} %', {
                  geladen: Math.round((laedt.geladen / laedt.gesamt) * 100),
                })}
              </span>{' '}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => modellAbbrechen('text')}
              >
                {tr('Abbrechen')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="datei-suche-modell-laden"
              data-tipp={tr('Danach rechnet dieses Gerät die Bedeutung von Texten selbst')}
              onClick={() =>
                void modellHolen('text')
                  .then(onModell)
                  .catch((fehler) => {
                    if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
                    toast(
                      fehler instanceof Error ? fehler.message : tr('Laden hat nicht geklappt'),
                      'error',
                    );
                  })
              }
            >
              {tr('Modell laden ({formatBytes})', { formatBytes: formatBytes(text.groesse) })}
            </button>
          )}
        </>
      )}
    </p>
  );
}
