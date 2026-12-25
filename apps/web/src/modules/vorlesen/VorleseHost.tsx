import { useState } from 'react';
import { formatBytes } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { tr } from '../../lib/sprache.js';
import { paketLaden, paketLadenAbbrechen, useSpracheZuText } from '../../lib/spracheZuText.js';
import {
  spracheAnzeigen,
  springen,
  stimmeFuer,
  stoppen,
  tempoWechseln,
  umschalten,
  useVorlesen,
  vorlesen,
} from '../../lib/vorlesen/vorlesen.js';
import { toast } from '../../state/ui.js';

/** Die Leiste oben, solange vorgelesen wird – sonst nur das Blatt „Stimme laden“. */
export function VorleseHost() {
  const { titel, satz, spielt, rechnet, einstellung } = useVorlesen();
  return (
    <>
      {titel !== null && (
        <section
          className="mini-spieler vorlese-leiste"
          aria-label={tr('Vorlesen')}
          data-vorlesen-aus=""
          data-suche-aus=""
          data-testid="vorlese-leiste"
        >
          <button
            type="button"
            className="mini-spieler-knopf"
            aria-label={spielt ? tr('Pause') : tr('Weiter vorlesen')}
            data-tipp={spielt ? tr('Pause') : tr('Weiter vorlesen')}
            onClick={umschalten}
          >
            {spielt ? '⏸' : '▶'}
          </button>
          <div className="mini-spieler-text">
            <strong className="truncate">{titel}</strong>
            <span className="truncate muted">
              {rechnet && !satz ? tr('Stimme wird vorbereitet …') : satz}
            </span>
          </div>
          <button
            type="button"
            className="mini-spieler-knopf"
            aria-label={tr('Einen Satz zurück')}
            data-tipp={tr('Einen Satz zurück')}
            onClick={() => springen(-1)}
          >
            ⏮
          </button>
          <button
            type="button"
            className="mini-spieler-knopf"
            aria-label={tr('Einen Satz weiter')}
            data-tipp={tr('Einen Satz weiter')}
            onClick={() => springen(1)}
          >
            ⏭
          </button>
          <button
            type="button"
            className="mini-spieler-tempo"
            aria-label={tr('Geschwindigkeit {tempo}-fach – wechseln', { tempo: einstellung.tempo })}
            data-tipp={tr('Geschwindigkeit {tempo}-fach – wechseln', { tempo: einstellung.tempo })}
            onClick={tempoWechseln}
          >
            {einstellung.tempo}×
          </button>
          <button
            type="button"
            className="mini-spieler-knopf"
            aria-label={tr('Vorlesen beenden')}
            data-tipp={tr('Vorlesen beenden')}
            onClick={stoppen}
          >
            ✕
          </button>
        </section>
      )}
      <StimmeLadenBlatt />
    </>
  );
}

function StimmeLadenBlatt() {
  const fehlt = useVorlesen((s) => s.fehlt);
  const zu = () => useVorlesen.setState({ fehlt: null });
  return (
    <Sheet open={fehlt !== null} onClose={zu} title={tr('Stimme herunterladen')}>
      {fehlt && <StimmeLaden fehlt={fehlt} onZu={zu} />}
    </Sheet>
  );
}

function StimmeLaden({
  fehlt,
  onZu,
}: {
  fehlt: NonNullable<ReturnType<typeof useVorlesen.getState>['fehlt']>;
  onZu: () => void;
}) {
  const { katalog, laden, installiert } = useSpracheZuText();
  const [wahl, setWahl] = useState<Record<string, string>>({});
  const stimmen = katalog?.stimmen ?? [];
  const noetig = fehlt.sprachen.map((sprache) => {
    const zurWahl = stimmen.filter((s) => s.sprache === sprache);
    return { sprache, zurWahl, stimme: zurWahl.find((s) => s.id === wahl[sprache]) ?? zurWahl[0]! };
  });
  const laeuft = noetig.map((n) => laden[n.stimme.id]).filter((l) => l !== undefined);
  const fertig = fehlt.sprachen.every((s) => stimmeFuer(s) !== null);
  const geht = [...installiert].some((id) => stimmen.some((s) => s.id === id));
  const los = (ohneFehlende = false) => {
    onZu();
    void vorlesen(fehlt.teile, fehlt.titel, { ohneFehlende });
  };
  const holen = async () => {
    try {
      for (const n of noetig) if (!stimmeFuer(n.sprache)) await paketLaden(n.stimme.id);
    } catch (fehler) {
      if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
      toast(fehler instanceof Error ? fehler.message : tr('Hat nicht geklappt'), 'error');
    }
  };
  return (
    <div className="stack" data-testid="stimme-laden">
      <p>
        {tr(
          'Vorgelesen wird auf diesem Gerät, der Text verlässt es nicht. Dafür braucht es einmal eine Stimme je Sprache.',
        )}
      </p>
      {noetig.map((n) => (
        <label key={n.sprache} className="field">
          <span>
            {spracheAnzeigen(n.sprache)} · {formatBytes(n.stimme.groesse)}
          </span>
          {n.zurWahl.length > 1 ? (
            <select
              className="input"
              value={n.stimme.id}
              disabled={laeuft.length > 0 || fertig}
              onChange={(e) => setWahl({ ...wahl, [n.sprache]: e.target.value })}
            >
              {n.zurWahl.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="muted">{n.stimme.name}</span>
          )}
        </label>
      ))}
      {fertig ? (
        <button type="button" className="btn btn-primary" onClick={() => los()}>
          {tr('🔊 Jetzt vorlesen')}
        </button>
      ) : laeuft.length > 0 ? (
        <div className="row row-between">
          <span aria-live="polite">
            {tr('Wird geladen: {prozent} %', {
              prozent: Math.round((100 * laeuft[0]!.geladen) / Math.max(1, laeuft[0]!.gesamt)),
            })}
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => noetig.forEach((n) => paketLadenAbbrechen(n.stimme.id))}
          >
            {tr('Abbrechen')}
          </button>
        </div>
      ) : (
        <>
          <button type="button" className="btn btn-primary" onClick={() => void holen()}>
            {tr('Herunterladen')}
          </button>
          {geht && (
            <button type="button" className="btn" onClick={() => los(true)}>
              {tr('Mit einer vorhandenen Stimme lesen')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
