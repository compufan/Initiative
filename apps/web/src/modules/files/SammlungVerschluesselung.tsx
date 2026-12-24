import { useEffect, useState } from 'react';
import { istFesteSammlung, type CollectionDto } from '@initiative/shared';
import type { SammlungE2eDto } from '../../lib/e2e/api.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

/**
 * Ende-zu-Ende-Verschlüsselung einer Sammlung (Stufe 3) – im Blatt
 * „Sammlung bearbeiten“.
 *
 * Eingeschaltet, liegen ihre Dateien nur noch verschlüsselt auf dem Server –
 * auch dort, wo dieselbe Datei sonst noch liegt (ein Objekt, kein Duplikat).
 * Was schon drin ist, verschlüsselt das Gerät der Besitzerin bzw. des
 * Besitzers der jeweiligen Datei, sobald es online ist. Den Schlüssel
 * bekommen alle mit Zugriff; wer den Zugriff verliert, liest neue Dateien
 * nicht mehr mit (neue Epoche).
 */
export function SammlungVerschluesselung({ collection }: { collection: CollectionDto }) {
  const [stand, setStand] = useState<SammlungE2eDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [frage, setFrage] = useState(false);

  useEffect(() => {
    let weg = false;
    void import('../../lib/e2e/sammlungen.js')
      .then((m) => m.standLaden(collection.id))
      .then((s) => {
        if (!weg) setStand(s);
      })
      .catch(() => undefined);
    return () => {
      weg = true;
    };
  }, [collection.id]);

  if (istFesteSammlung(collection) || !stand) return null;

  async function schalten(an: boolean) {
    setBusy(true);
    try {
      const m = await import('../../lib/e2e/sammlungen.js');
      const neu = an ? await m.einschalten(collection.id) : await m.ausschalten(collection.id);
      setStand(neu);
      setFrage(false);
      toast(
        an
          ? tr('Sammlung ist jetzt Ende-zu-Ende-verschlüsselt')
          : tr('Neue Dateien kommen wieder unverschlüsselt'),
      );
      if (an) {
        // Was schon drinliegt, gleich verschlüsseln (soweit dieses Gerät darf).
        void import('../../lib/e2e/dateiTausch.js').then((t) => t.hintergrundDurchgang());
      }
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Das hat nicht geklappt'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="field" data-testid="sammlung-e2e">
      <legend>{tr('Ende-zu-Ende-Verschlüsselung')}</legend>
      {stand.an ? (
        <p className="fil-hint" data-testid="sammlung-e2e-an">
          {tr('🔒 Verschlüsselt. Dateien liegen nur als Geheimtext auf dem Server.')}
          {stand.ausstehend > 0 &&
            (stand.ausstehend === 1
              ? tr(
                  ' {ausstehend} Datei wird noch verschlüsselt, sobald ein berechtigtes Gerät online ist.',
                  { ausstehend: stand.ausstehend },
                )
              : tr(
                  ' {ausstehend} Dateien werden noch verschlüsselt, sobald ein berechtigtes Gerät online ist.',
                  { ausstehend: stand.ausstehend },
                ))}
        </p>
      ) : (
        <p className="fil-hint">
          {tr(
            'Aus. Eingeschaltet liegen die Dateien dieser Sammlung nur noch verschlüsselt auf dem Server – auch dort, wo dieselbe Datei sonst noch liegt. Dokumente gibt es dann hier nicht.',
          )}
        </p>
      )}
      {stand.ohneSchluessel.length > 0 && (
        <p className="fil-hint">
          {stand.ohneSchluessel.length === 1
            ? tr(
                'Eine Person mit Zugriff hat die Verschlüsselung noch nicht eingerichtet – verschlüsselte Dateien kann sie erst danach öffnen.',
              )
            : tr(
                '{anzahl} Personen mit Zugriff haben die Verschlüsselung noch nicht eingerichtet – verschlüsselte Dateien kann sie erst danach öffnen.',
                { anzahl: stand.ohneSchluessel.length },
              )}
        </p>
      )}
      {stand.darfSchalten &&
        (stand.an ? (
          frage ? (
            <div className="stack">
              <p className="fil-hint">
                {tr('Abschalten gilt nur für neue Dateien – was verschlüsselt ist, bleibt es.')}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => void schalten(false)}
                >
                  {tr('Abschalten')}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setFrage(false)}>
                  {tr('Abbrechen')}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={() => setFrage(true)}>
              {tr('Verschlüsselung abschalten …')}
            </button>
          )
        ) : (
          <button
            type="button"
            className="btn"
            disabled={busy}
            data-testid="sammlung-e2e-einschalten"
            onClick={() => void schalten(true)}
          >
            {tr('🔒 Ende-zu-Ende verschlüsseln')}
          </button>
        ))}
    </fieldset>
  );
}
