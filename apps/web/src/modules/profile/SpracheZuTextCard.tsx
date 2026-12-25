import { LangText } from '../../components/LangText.js';
import { useEffect, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import {
  aktivesPaket,
  empfohlenesPaket,
  einstellungSetzen,
  katalogLaden,
  paketEntfernen,
  paketLaden,
  paketLadenAbbrechen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import {
  geraeteKlasse,
  grafikBekannt,
  grafikPruefen,
  sttFaehigkeit,
} from '../../lib/spracheZuText/geraet.js';
import { sttTempo } from '../../lib/spracheZuText/wahl.js';
import { SttSprachWahl, sttSprachName } from '../media/SttSprachWahl.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';
import { tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';

/**
 * Sprachnachrichten als Text: das Whisper-Modell für dieses Gerät.
 *
 * Steht direkt unter „Übersetzen“, weil es dieselbe Art Paket ist: einmal
 * vom eigenen Server geladen, danach rechnet das Gerät selbst.
 */
export function SpracheZuTextCard() {
  const s = useSpracheZuText();
  const [stand, setStand] = useState<number | null>(null);
  const [grafik, setGrafik] = useState<boolean | null>(grafikBekannt());

  useEffect(() => {
    void katalogLaden();
    let aktiv = true;
    void grafikPruefen().then((ja) => aktiv && setGrafik(ja));
    return () => {
      aktiv = false;
    };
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
  const live = (s.katalog.live ?? []).filter((p) => s.installiert.has(p.id));
  const faehig = sttFaehigkeit();
  const aktiv = aktivesPaket(s);
  const empfohlen = empfohlenesPaket(s, geraeteKlasse(grafik));

  async function laden(id: string) {
    try {
      await paketLaden(id);
      if (!s.einstellung.paket) einstellungSetzen({ paket: id });
    } catch (fehler) {
      if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
      toast(fehler instanceof Error ? fehler.message : tr('Laden hat nicht geklappt'), 'error');
    }
  }

  return (
    <KlappKarte
      titelId="prf-stt-title"
      id="sprache-zu-text"
      titel={tr('Sprachnachrichten als Text')}
    >
      <LangText className="prf-hint">
        {tr(
          '„Als Text“ unter einer Sprachnachricht schreibt auf, was gesagt wurde. Das rechnet dieses Gerät selbst mit einem freien Whisper-Modell – die Sprachnachricht und der Text verlassen es nicht. Gilt nur für dieses Gerät.',
        )}
      </LangText>
      {!faehig.bereit ? (
        <p className="prf-hint" role="note">
          {tr('Auf diesem Gerät geht das nicht: {grund}', { grund: faehig.grund })}
        </p>
      ) : (
        <>
          {faehig.warnung && (
            <p className="prf-hint" role="note">
              {faehig.warnung}
            </p>
          )}
          <div className="stack" aria-label={tr('Sprachmodelle')}>
            <h3 className="prf-block-title">{tr('Sprachmodelle auf diesem Gerät')}</h3>
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {s.katalog.pakete.map((paket) => {
                const da = s.installiert.has(paket.id);
                const halb = !da && s.angefangen.has(paket.id);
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
                      {empfohlen?.id === paket.id && (
                        <span className="prf-hint" data-testid="stt-empfohlen">
                          {' '}
                          {tr('· empfohlen für dieses Gerät')}
                        </span>
                      )}
                      <span className="prf-hint" style={{ display: 'block' }}>
                        {da
                          ? aktiv?.id === paket.id
                            ? tr('{formatBytes} · {hinweis}{wert} · wird benutzt', {
                                formatBytes: formatBytes(paket.groesse),
                                hinweis: paket.hinweis,
                                wert: paket.fuer ? ` · ${sttTempo(paket, grafik)}` : '',
                              })
                            : tr('{formatBytes} · {hinweis}{wert} · auf dem Gerät', {
                                formatBytes: formatBytes(paket.groesse),
                                hinweis: paket.hinweis,
                                wert: paket.fuer ? ` · ${sttTempo(paket, grafik)}` : '',
                              })
                          : halb
                            ? tr('{formatBytes} · {hinweis}{wert} · halb geladen', {
                                formatBytes: formatBytes(paket.groesse),
                                hinweis: paket.hinweis,
                                wert: paket.fuer ? ` · ${sttTempo(paket, grafik)}` : '',
                              })
                            : `${formatBytes(paket.groesse)} · ${paket.hinweis}${paket.fuer ? ` · ${sttTempo(paket, grafik)}` : ''}`}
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
                          {tr('Abbrechen')}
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
                            {tr('Benutzen')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={tr('{name} entfernen', { name: paket.name })}
                          onClick={() => void paketEntfernen(paket.id)}
                        >
                          {tr('Entfernen')}
                        </button>
                      </>
                    ) : (
                      <>
                        {halb && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={tr('Halb geladenes {name} verwerfen', { name: paket.name })}
                            onClick={() => void paketEntfernen(paket.id)}
                          >
                            {tr('Verwerfen')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={`${paket.name} ${halb ? tr('weiterladen') : tr('herunterladen')} (${formatBytes(paket.groesse)})`}
                          onClick={() => void laden(paket.id)}
                        >
                          {halb ? tr('Weiterladen') : tr('Herunterladen')}
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="prf-hint">
              {tr(
                'Größere Modelle verstehen deutlich mehr, besonders auf Deutsch, brauchen aber mehr Platz und Rechenzeit. Bricht das Herunterladen ab, geht es später an derselben Stelle weiter.',
              )}
              {grafik === false &&
                tr(
                  ' Dieser Browser bietet keine Grafikeinheit (WebGPU) an – gerechnet wird auf dem Prozessor.',
                )}
            </p>
            <p className="prf-hint">
              {tr('Die Modelle kommen von eurem eigenen Server, nicht von einem fremden Dienst.')}
              {stand !== null &&
                tr(' Frei im Browser: {formatBytes}.', { formatBytes: formatBytes(stand) })}{' '}
              {tr('Lizenz: {lizenz}.', { lizenz: s.katalog.lizenz })}
            </p>
            {live.length > 0 && (
              <>
                <h3 className="prf-block-title">{tr('Live-Untertitel in Anrufen')}</h3>
                <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {live.map((paket) => (
                    <li
                      key={paket.id}
                      className="list-row"
                      style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                    >
                      <span style={{ flex: 1 }}>
                        {paket.sprachen.map((c) => sttSprachName(c)).join(', ')}
                        <span className="prf-hint" style={{ display: 'block' }}>
                          {formatBytes(paket.groesse)}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={tr('{name} entfernen', {
                          name: paket.sprachen.map((c) => sttSprachName(c)).join(', '),
                        })}
                        onClick={() => void paketEntfernen(paket.id)}
                      >
                        {tr('Entfernen')}
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="prf-hint">
                  {tr('Lizenz: {lizenz}.', { lizenz: s.katalog.liveLizenz ?? 'GPL-3.0-or-later' })}
                </p>
              </>
            )}
          </div>
          <SttSprachWahl
            id="stt-sprache-vorgabe"
            label={tr('Sprache der Sprachnachrichten')}
            wert={s.einstellung.sprache}
            onWahl={(sprache) => einstellungSetzen({ sprache })}
          />
          <LangText className="prf-hint">
            {tr(
              'Mit fester Sprache wird am genauesten umgewandelt. Spricht jemand hörbar eine andere, nimmt das Gerät diese – und merkt sie sich für diese Person. Unter einer Nachricht lassen sich Sprache und Modell jederzeit wählen; „wird benutzt“ ist dann das zuletzt gewählte.',
            )}
          </LangText>
          <Toggle
            label={tr('Sprachnachrichten automatisch umwandeln')}
            description={
              aktiv
                ? tr(
                    'Sprachnachrichten von anderen werden umgewandelt, sobald sie im Chat zu sehen sind – eine nach der anderen.',
                  )
                : tr('Geht, sobald ein Sprachmodell auf dem Gerät ist.')
            }
            checked={s.einstellung.auto && !!aktiv}
            disabled={!aktiv}
            onChange={(auto) => einstellungSetzen({ auto })}
          />
        </>
      )}
    </KlappKarte>
  );
}
