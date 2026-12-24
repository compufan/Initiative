import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { formatBytes } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import {
  absenderSprache,
  empfohlenesPaket,
  modellVorwahl,
  nachrichtUmwandeln,
  umwandelnAbbrechen,
  useSpracheZuText,
  type Transkript,
} from '../../lib/spracheZuText.js';
import {
  geraeteKlasse,
  grafikBekannt,
  grafikPruefen,
  sttFaehigkeit,
} from '../../lib/spracheZuText/geraet.js';
import {
  langsamHier,
  sttTempo,
  wlanHinweis,
  type Verbindung,
} from '../../lib/spracheZuText/wahl.js';
import { SttSprachWahl, sttSprachName } from './SttSprachWahl.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

export type SttWahlModus = 'neu' | 'modell' | 'sprache';

const TITEL: Record<SttWahlModus, string> = {
  neu: tr('Sprachnachricht als Text'),
  modell: tr('Nochmal mit anderem Modell'),
  sprache: tr('In anderer Sprache umwandeln'),
};

/**
 * Das Blatt hinter „Als Text“: welches Sprachmodell, welche Sprache.
 *
 * Gebaut wie die Wahl beim Übersetzen („Von/Nach“, darunter, welcher Weg es
 * wird): Fehlt das gewählte Modell, sagt das Blatt Name und Größe, und der
 * Knopf „Modell laden und umwandeln“ ist die Bestätigung dafür. Das Laden
 * zeigt das Blatt mit Fortschritt; ist das Modell da, geht es zu und die
 * Blase wandelt um. Schliesst man es vorher, lädt es weiter, und die Blase
 * zeigt den Stand.
 *
 * Vorgewählt ist, was {@link modellVorwahl} sagt; bei „Nochmal mit anderem
 * Modell“ nicht das, von dem der jetzige Text stammt. Gemerkt wird die Wahl
 * in `nachrichtUmwandeln`, sobald das Modell auf dem Gerät ist.
 */
export function SttWahlBlatt({
  messageId,
  daten,
  absender,
  modus,
  bisher,
  onClose,
}: {
  messageId: string;
  daten: () => Promise<ArrayBuffer>;
  absender?: string | null;
  modus: SttWahlModus;
  /** Der jetzige Text – er bleibt stehen, bis der neue fertig ist. */
  bisher?: Transkript;
  onClose: () => void;
}) {
  const katalog = useSpracheZuText((s) => s.katalog);
  const installiert = useSpracheZuText((s) => s.installiert);
  const angefangen = useSpracheZuText((s) => s.angefangen);
  const einstellung = useSpracheZuText((s) => s.einstellung);
  const laden = useSpracheZuText((s) => s.laden);
  const auftrag = useSpracheZuText((s) => s.auftrag[messageId]);
  const fehler = useSpracheZuText((s) => s.fehler[messageId]);
  const [grafik, setGrafik] = useState<boolean | null>(grafikBekannt());
  useEffect(() => {
    let aktiv = true;
    void grafikPruefen().then((ja) => aktiv && setGrafik(ja));
    return () => {
      aktiv = false;
    };
  }, []);
  const klasse = geraeteKlasse(grafik);
  const pakete = katalog?.pakete ?? [];
  const empfohlen = empfohlenesPaket({ katalog }, klasse);
  const [gewaehlt, setGewaehlt] = useState<string | null>(() => {
    const lage = { katalog, installiert, einstellung };
    if (modus === 'sprache' && bisher && installiert.has(bisher.paket)) return bisher.paket;
    return (
      modellVorwahl(lage, klasse, modus === 'modell' ? (bisher?.paket ?? null) : null)?.id ?? null
    );
  });
  const [sprache, setSprache] = useState('');
  /** Erst nach dem Tipp auf den Knopf gehören Fehler zu diesem Blatt. */
  const [gestartet, setGestartet] = useState(false);
  const basisId = useId();

  // Läuft die Umwandlung (Modell war da oder ist jetzt fertig geladen),
  // übernimmt die Blase – das Blatt geht zu.
  const phase = auftrag?.phase;
  useEffect(() => {
    if (phase === 'umwandeln') onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const paket = pakete.find((p) => p.id === gewaehlt) ?? null;
  const da = !!paket && installiert.has(paket.id);
  const halb = !!paket && !da && angefangen.has(paket.id);
  const ladend = auftrag?.phase === 'laden';
  const stand = auftrag ? laden[auftrag.paket] : undefined;
  const prozent = stand?.gesamt ? Math.round((stand.geladen / stand.gesamt) * 100) : 0;
  const faehig = sttFaehigkeit();

  // Nach „Laden abbrechen“ verschwindet der Knopf, der den Fokus hatte – der
  // Fokus geht dann auf den Hauptknopf statt ins Leere.
  const hauptKnopf = useRef<HTMLButtonElement>(null);
  const warLadend = useRef(false);
  useEffect(() => {
    if (warLadend.current && !ladend) hauptKnopf.current?.focus();
    warLadend.current = ladend;
  }, [ladend]);
  const verbindung = (navigator as Navigator & { connection?: Verbindung }).connection;
  const wlan = paket && !da ? wlanHinweis(paket.groesse, verbindung) : null;

  const gemerkt = absenderSprache(absender);
  const basis = gemerkt ?? einstellung.sprache;
  const vorgabeText =
    basis === 'auto'
      ? tr('Automatisch erkennen (wie eingestellt)')
      : gemerkt
        ? tr('{sttSprachName} (zuletzt bei dieser Person)', {
            sttSprachName: sttSprachName(gemerkt),
          })
        : tr('{sttSprachName} (wie eingestellt)', { sttSprachName: sttSprachName(basis) });
  const sprachHinweis =
    sprache === 'auto' || (sprache === '' && basis === 'auto')
      ? tr('Das Gerät erkennt die Sprache selbst – bei sehr kurzen Nachrichten weniger sicher.')
      : sprache === ''
        ? tr('Spricht jemand hörbar eine andere Sprache, nimmt das Gerät diese.')
        : tr('Es wird genau in dieser Sprache aufgeschrieben.');

  function los() {
    if (!paket) return;
    setGestartet(true);
    void nachrichtUmwandeln(messageId, daten, {
      paket: paket.id,
      sprache: sprache || undefined,
      absender,
    });
  }

  const knopf = da
    ? modus === 'neu'
      ? tr('Umwandeln')
      : tr('Neu umwandeln')
    : halb
      ? tr('Weiterladen und umwandeln')
      : tr('Modell laden und umwandeln');

  // Die Blase liegt in einer Nachrichtenspalte mit langem Druck und Wischen
  // zum Antworten. React reicht Zeigerereignisse auch aus einem Portal an
  // den Baum darüber weiter – ein Zug im Blatt schöbe sonst die Nachricht.
  const halt = (event: SyntheticEvent) => event.stopPropagation();

  return (
    <div
      style={{ display: 'contents' }}
      onPointerDown={halt}
      onPointerMove={halt}
      onPointerUp={halt}
      onPointerCancel={halt}
    >
      <Sheet open onClose={onClose} title={TITEL[modus]}>
        <div className="stack stt-blatt" data-testid="stt-wahl">
          <fieldset className="stt-modelle" disabled={ladend}>
            <legend>{tr('Sprachmodell')}</legend>
            {pakete.map((p) => {
              const geladen = installiert.has(p.id);
              const zustand = laden[p.id]
                ? tr('wird geladen … {wert} %', {
                    wert: laden[p.id].gesamt
                      ? Math.round((laden[p.id].geladen / laden[p.id].gesamt) * 100)
                      : 0,
                  })
                : geladen
                  ? tr('geladen')
                  : angefangen.has(p.id)
                    ? tr('halb geladen')
                    : tr('nicht geladen');
              const info = `${basisId}-${p.id}`;
              return (
                <label
                  key={p.id}
                  className={`stt-modell${gewaehlt === p.id ? ' is-gewaehlt' : ''}`}
                  data-sprachmodell-wahl={p.id}
                >
                  <input
                    type="radio"
                    name={`${basisId}-modell`}
                    value={p.id}
                    checked={gewaehlt === p.id}
                    autoFocus={modus !== 'sprache' && gewaehlt === p.id}
                    aria-describedby={info}
                    onChange={() => setGewaehlt(p.id)}
                  />
                  <span className="stt-modell-text">
                    <span className="stt-modell-name">
                      {p.name}
                      {empfohlen?.id === p.id && (
                        <span className="stt-marke">{tr('empfohlen für dieses Gerät')}</span>
                      )}
                    </span>
                    <span id={info} className="stt-modell-info">
                      {bisher?.paket === p.id
                        ? trx(
                            '{formatBytes} · {hinweis}{wert} · {zustand} · davon stammt der jetzige Text',
                            {
                              formatBytes: formatBytes(p.groesse),
                              hinweis: p.hinweis,
                              wert: p.fuer ? ` · ${sttTempo(p, grafik)}` : '',
                              zustand: (
                                <span className={geladen ? 'stt-zustand is-da' : 'stt-zustand'}>
                                  {zustand}
                                </span>
                              ),
                            },
                          )
                        : trx('{formatBytes} · {hinweis}{wert} · {zustand}', {
                            formatBytes: formatBytes(p.groesse),
                            hinweis: p.hinweis,
                            wert: p.fuer ? ` · ${sttTempo(p, grafik)}` : '',
                            zustand: (
                              <span className={geladen ? 'stt-zustand is-da' : 'stt-zustand'}>
                                {zustand}
                              </span>
                            ),
                          })}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {paket && langsamHier(paket, grafik) && (
            <p className="stt-warnung" role="note">
              {tr(
                'Dieses Gerät bietet keine Grafikeinheit (WebGPU) an. {name} ist hier sehr langsam – eine Minute Sprachnachricht kann viele Minuten dauern. Es geht trotzdem.',
                { name: paket.name },
              )}
            </p>
          )}
          {faehig.warnung && (
            <p className="stt-warnung" role="note">
              {faehig.warnung}
            </p>
          )}
          <SttSprachWahl
            id={`${basisId}-sprache`}
            wert={sprache}
            vorgabe={vorgabeText}
            autoFocus={modus === 'sprache'}
            beschreibung={`${basisId}-sprache-hinweis`}
            onWahl={setSprache}
          />
          <p id={`${basisId}-sprache-hinweis`} className="stt-blatt-hinweis">
            {sprachHinweis}
          </p>
          {paket && !da && !ladend && (
            <p className="stt-blatt-hinweis" role="note" data-testid="stt-modell-fehlt">
              {halb
                ? trx(
                    'Dafür braucht dieses Gerät einmal {name} ({formatBytes}, teilweise schon geladen). Es kommt von eurem eigenen Server und bleibt hier; die Sprachnachricht verlässt das Gerät nicht. Bricht das Laden ab, geht es später an derselben Stelle weiter.',
                    {
                      name: <strong>{paket.name}</strong>,
                      formatBytes: formatBytes(paket.groesse),
                    },
                  )
                : trx(
                    'Dafür braucht dieses Gerät einmal {name} ({formatBytes}). Es kommt von eurem eigenen Server und bleibt hier; die Sprachnachricht verlässt das Gerät nicht. Bricht das Laden ab, geht es später an derselben Stelle weiter.',
                    {
                      name: <strong>{paket.name}</strong>,
                      formatBytes: formatBytes(paket.groesse),
                    },
                  )}
              {wlan && <strong className="stt-wlan">{wlan}</strong>}
            </p>
          )}
          {gestartet && fehler && !ladend && (
            <p className="stt-blatt-hinweis is-fehler" role="alert">
              {fehler}
            </p>
          )}
          {ladend ? (
            <div className="stack" aria-live="polite" data-testid="stt-modell-laedt">
              <p className="stt-blatt-hinweis">
                {stand?.gesamt
                  ? tr(
                      '{name} wird geladen … {prozent} % ({formatBytes} von {formatBytes2}). Danach wird gleich umgewandelt. Du kannst das Fenster schließen – das Laden läuft weiter.',
                      {
                        name:
                          pakete.find((p) => p.id === auftrag.paket)?.name ??
                          tr('Das Sprachmodell'),
                        prozent,
                        formatBytes: formatBytes(stand.geladen),
                        formatBytes2: formatBytes(stand.gesamt),
                      },
                    )
                  : tr(
                      '{name} wird geladen … {prozent} %. Danach wird gleich umgewandelt. Du kannst das Fenster schließen – das Laden läuft weiter.',
                      {
                        name:
                          pakete.find((p) => p.id === auftrag.paket)?.name ??
                          tr('Das Sprachmodell'),
                        prozent,
                      },
                    )}
              </p>
              <div
                className="stt-blatt-leiste"
                role="progressbar"
                aria-label={tr('Sprachmodell laden')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={prozent}
              >
                <span style={{ width: `${Math.max(2, prozent)}%` }} />
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  autoFocus
                  onClick={() => umwandelnAbbrechen(messageId)}
                >
                  {tr('Laden abbrechen')}
                </button>
              </div>
            </div>
          ) : (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                ref={hauptKnopf}
                type="button"
                className="btn btn-primary"
                disabled={!paket || !!auftrag}
                onClick={los}
              >
                {knopf}
              </button>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {tr('Abbrechen')}
              </button>
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
}
