import { useEffect, useState } from 'react';
import { LangText } from '../../components/LangText.js';
import { api } from '../../lib/api.js';
import { klingelAppPruefen, koppelAdresse } from '../../lib/klingelApp.js';
import { tr } from '../../lib/sprache.js';
import { toast } from '../../state/ui.js';

/** Nur auf Android: die Klingel-App holen und koppeln. */
export function KlingelAppBlock() {
  const [gekoppelt, setGekoppelt] = useState(false);
  const [laeuft, setLaeuft] = useState(false);

  // Gekoppelt wird in der anderen App: beim Zurückkommen nachsehen.
  useEffect(() => {
    const pruefen = () => {
      if (document.visibilityState !== 'visible') return;
      klingelAppPruefen().then(setGekoppelt, () => {});
    };
    pruefen();
    document.addEventListener('visibilitychange', pruefen);
    return () => document.removeEventListener('visibilitychange', pruefen);
  }, []);

  async function tun(was: () => Promise<void>) {
    setLaeuft(true);
    try {
      await was();
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Das hat nicht geklappt.'), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <section className="stack" aria-labelledby="klingel-app-titel">
      <h3 id="klingel-app-titel" className="field-label" style={{ margin: 0, fontSize: 'inherit' }}>
        {tr('Klingeln wie ein echter Anruf')}
      </h3>
      <LangText className="prf-hint">
        {tr(
          'Mit der kleinen Klingel-App klingelt dein Telefon auch, wenn diese App geschlossen ist: mit Klingelton, in Klingellautstärke und groß auf dem Sperrbildschirm. „Nicht stören“ gilt weiter. Android fragt beim Installieren, ob dein Browser Apps installieren darf, weil sie nicht aus dem Play Store kommt. Hast du mehrere Instanzen, kopple jede einzeln.',
        )}
      </LangText>
      {gekoppelt && <p role="status">{tr('✓ Dieses Gerät ist mit der Klingel-App gekoppelt.')}</p>}
      <div className="row">
        <a className="btn btn-sm" href={api.klingel.appAdresse} download="initiative-klingel.apk">
          {tr('1. Klingel-App laden')}
        </a>
        <button
          type="button"
          className="btn btn-sm"
          disabled={laeuft}
          onClick={() =>
            void tun(async () => {
              const { code, publicKey } = await api.klingel.code();
              window.location.href = koppelAdresse(code, publicKey);
            })
          }
        >
          {tr('2. Koppeln')}
        </button>
        {gekoppelt && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={laeuft}
            onClick={() =>
              void tun(async () => {
                await api.klingel.loesen();
                setGekoppelt(await klingelAppPruefen());
              })
            }
          >
            {tr('Trennen')}
          </button>
        )}
      </div>
    </section>
  );
}
