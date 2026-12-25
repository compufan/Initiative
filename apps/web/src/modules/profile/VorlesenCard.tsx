import { useEffect } from 'react';
import { formatBytes } from '@initiative/shared';
import { KlappKarte } from './KlappKarte.js';
import { LangText } from '../../components/LangText.js';
import { tr } from '../../lib/sprache.js';
import {
  katalogLaden,
  paketEntfernen,
  paketLaden,
  paketLadenAbbrechen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import {
  spracheAnzeigen,
  stimmeFuer,
  TEMPI,
  useVorlesen,
  vorlesen,
  vorleseEinstellung,
} from '../../lib/vorlesen/vorlesen.js';
import { PROBE } from '../../lib/vorlesen/text.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';

export function VorlesenCard() {
  const s = useSpracheZuText();
  const { einstellung } = useVorlesen();
  useEffect(() => {
    void katalogLaden();
  }, []);
  const stimmen = s.katalog?.stimmen ?? [];
  if (!s.katalog?.an || stimmen.length === 0) return null;
  const sprachen = [...new Set(stimmen.map((x) => x.sprache))];

  const laden = async (id: string) => {
    try {
      await paketLaden(id);
    } catch (fehler) {
      if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
      toast(fehler instanceof Error ? fehler.message : tr('Hat nicht geklappt'), 'error');
    }
  };

  return (
    <KlappKarte titelId="prf-vorlesen-title" id="vorlesen" titel={tr('Vorlesen')}>
      <LangText className="prf-hint">
        {tr(
          'Nachrichten liest du über langes Drücken → ⋯ → „Vorlesen“ vor, jede andere Seite über 🔊 oben. Ist etwas markiert, wird nur das gelesen. Gesprochen wird auf diesem Gerät mit freien Piper-Stimmen, der Text verlässt es nicht.',
        )}
      </LangText>
      <Toggle
        label={tr('🔊 oben auf jeder Seite zeigen')}
        checked={einstellung.knopf === true}
        onChange={(knopf) => vorleseEinstellung({ knopf })}
      />
      <label className="field">
        <span>{tr('Geschwindigkeit')}</span>
        <select
          className="input"
          value={einstellung.tempo}
          onChange={(e) => vorleseEinstellung({ tempo: Number(e.target.value) })}
        >
          {[...TEMPI]
            .sort((a, b) => a - b)
            .map((t) => (
              <option key={t} value={t}>
                {t}×
              </option>
            ))}
        </select>
      </label>
      <h3 className="prf-block-title">{tr('Stimmen auf diesem Gerät')}</h3>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {sprachen.flatMap((sprache) =>
          stimmen
            .filter((x) => x.sprache === sprache)
            .map((stimme) => {
              const da = s.installiert.has(stimme.id);
              const laeuft = s.laden[stimme.id];
              const benutzt = da && stimmeFuer(sprache)?.id === stimme.id;
              const name = `${spracheAnzeigen(sprache)} – ${stimme.name}`;
              return (
                <li
                  key={stimme.id}
                  className="list-row"
                  data-stimme={stimme.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
                >
                  <span style={{ flex: '1 1 9rem' }}>
                    {name}
                    <span className="prf-hint" style={{ display: 'block' }}>
                      {formatBytes(stimme.groesse)} · {stimme.lizenz}
                      {stimme.urheber && ` · ${stimme.urheber}`}
                      {benutzt && ` · ${tr('wird benutzt')}`}
                    </span>
                  </span>
                  {laeuft ? (
                    <>
                      <span className="prf-hint" aria-live="polite">
                        {Math.round((100 * laeuft.geladen) / Math.max(1, laeuft.gesamt))} %
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => paketLadenAbbrechen(stimme.id)}
                      >
                        {tr('Abbrechen')}
                      </button>
                    </>
                  ) : da ? (
                    <>
                      {benutzt ? (
                        PROBE[sprache] && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={tr('{name} anhören', { name })}
                            onClick={() => void vorlesen([{ text: PROBE[sprache]! }], stimme.name)}
                          >
                            {tr('Anhören')}
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            vorleseEinstellung({
                              stimmen: { ...einstellung.stimmen, [sprache]: stimme.id },
                            })
                          }
                        >
                          {tr('Benutzen')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={tr('{name} entfernen', { name })}
                        onClick={() => void paketEntfernen(stimme.id)}
                      >
                        {tr('Entfernen')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={`${name} ${tr('herunterladen')} (${formatBytes(stimme.groesse)})`}
                      onClick={() => void laden(stimme.id)}
                    >
                      {tr('Herunterladen')}
                    </button>
                  )}
                </li>
              );
            }),
        )}
      </ul>
      <p className="prf-hint">
        {tr('Die Stimmen kommen von eurem eigenen Server, nicht von einem fremden Dienst.')}
      </p>
    </KlappKarte>
  );
}
