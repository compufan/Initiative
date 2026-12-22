import { useEffect, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import {
  aktivesPaket,
  einstellungSetzen,
  katalogLaden,
  paketEntfernen,
  paketLaden,
  paketLadenAbbrechen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import { sttFaehigkeit } from '../../lib/spracheZuText/geraet.js';
import { SttSprachWahl } from '../media/SttSprachWahl.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';

/**
 * Sprachnachrichten als Text: das Whisper-Modell für dieses Gerät.
 *
 * Steht direkt unter „Übersetzen“, weil es dieselbe Art Paket ist: einmal
 * vom eigenen Server geladen, danach rechnet das Gerät selbst.
 */
export function SpracheZuTextCard() {
  const s = useSpracheZuText();
  const [stand, setStand] = useState<number | null>(null);

  useEffect(() => {
    void katalogLaden();
  }, []);
  useEffect(() => {
    let aktiv = true;
    void navigator.storage
      ?.estimate?.()
      .then((e) => {
        if (aktiv && e.quota !== undefined && e.usage !== undefined) {
          setStand(Math.max(0, e.quota - e.usage));
        }
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [s.installiert]);

  if (!s.katalog?.an || s.katalog.pakete.length === 0) return null;
  const faehig = sttFaehigkeit();
  const aktiv = aktivesPaket(s);

  async function laden(id: string) {
    try {
      await paketLaden(id);
      if (!s.einstellung.paket) einstellungSetzen({ paket: id });
    } catch (fehler) {
      if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
      toast(fehler instanceof Error ? fehler.message : 'Laden hat nicht geklappt', 'error');
    }
  }

  return (
    <section className="card stack" id="sprache-zu-text" aria-labelledby="prf-stt-title">
      <h2 className="prf-block-title" id="prf-stt-title">
        Sprachnachrichten als Text
      </h2>
      <p className="prf-hint">
        „Als Text“ unter einer Sprachnachricht schreibt auf, was gesagt wurde. Das rechnet dieses
        Gerät selbst mit einem freien Whisper-Modell – die Sprachnachricht und der Text verlassen es
        nicht. Gilt nur für dieses Gerät.
      </p>

      {!faehig.bereit ? (
        <p className="prf-hint" role="note">
          Auf diesem Gerät geht das nicht: {faehig.grund}
        </p>
      ) : (
        <>
          {faehig.warnung && (
            <p className="prf-hint" role="note">
              {faehig.warnung}
            </p>
          )}
          <div className="stack" aria-label="Sprachmodelle">
            <h3 className="prf-block-title">Sprachmodelle auf diesem Gerät</h3>
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {s.katalog.pakete.map((paket) => {
                const da = s.installiert.has(paket.id);
                const laeuft = s.laden[paket.id];
                return (
                  <li
                    key={paket.id}
                    className="list-row"
                    data-sprachmodell={paket.id}
                    style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <span style={{ flex: 1 }}>
                      {paket.name}
                      <span className="prf-hint">
                        {' '}
                        · {formatBytes(paket.groesse)} · {paket.hinweis}
                        {da
                          ? aktiv?.id === paket.id
                            ? ' · wird benutzt'
                            : ' · auf dem Gerät'
                          : ''}
                      </span>
                    </span>
                    {laeuft ? (
                      <>
                        <span className="prf-hint" aria-live="polite">
                          {laeuft.gesamt ? Math.round((laeuft.geladen / laeuft.gesamt) * 100) : 0} %
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => paketLadenAbbrechen(paket.id)}
                        >
                          Abbrechen
                        </button>
                      </>
                    ) : da ? (
                      <>
                        {aktiv?.id !== paket.id && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => einstellungSetzen({ paket: paket.id })}
                          >
                            Benutzen
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`${paket.name} entfernen`}
                          onClick={() => void paketEntfernen(paket.id)}
                        >
                          Entfernen
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`${paket.name} herunterladen (${formatBytes(paket.groesse)})`}
                        onClick={() => void laden(paket.id)}
                      >
                        Herunterladen
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="prf-hint">
              Die Modelle kommen von eurem eigenen Server, nicht von einem fremden Dienst.
              {stand !== null && ` Frei im Browser: ${formatBytes(stand)}.`} Lizenz:{' '}
              {s.katalog.lizenz}.
            </p>
          </div>

          <SttSprachWahl
            id="stt-sprache-vorgabe"
            label="Gesprochene Sprache"
            wert={s.einstellung.sprache}
            onWahl={(sprache) => einstellungSetzen({ sprache })}
          />
          <Toggle
            label="Sprachnachrichten automatisch umwandeln"
            description={
              aktiv
                ? 'Sprachnachrichten von anderen werden umgewandelt, sobald sie im Chat zu sehen sind – eine nach der anderen.'
                : 'Geht, sobald ein Sprachmodell auf dem Gerät ist.'
            }
            checked={s.einstellung.auto && !!aktiv}
            disabled={!aktiv}
            onChange={(auto) => einstellungSetzen({ auto })}
          />
        </>
      )}
    </section>
  );
}
