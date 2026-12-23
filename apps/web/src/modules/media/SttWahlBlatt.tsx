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

export type SttWahlModus = 'neu' | 'modell' | 'sprache';

const TITEL: Record<SttWahlModus, string> = {
  neu: 'Sprachnachricht als Text',
  modell: 'Nochmal mit anderem Modell',
  sprache: 'In anderer Sprache umwandeln',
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
      ? 'Automatisch erkennen (wie eingestellt)'
      : gemerkt
        ? `${sttSprachName(gemerkt)} (zuletzt bei dieser Person)`
        : `${sttSprachName(basis)} (wie eingestellt)`;
  const sprachHinweis =
    sprache === 'auto' || (sprache === '' && basis === 'auto')
      ? 'Das Gerät erkennt die Sprache selbst – bei sehr kurzen Nachrichten weniger sicher.'
      : sprache === ''
        ? 'Spricht jemand hörbar eine andere Sprache, nimmt das Gerät diese.'
        : 'Es wird genau in dieser Sprache aufgeschrieben.';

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
      ? 'Umwandeln'
      : 'Neu umwandeln'
    : halb
      ? 'Weiterladen und umwandeln'
      : 'Modell laden und umwandeln';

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
            <legend>Sprachmodell</legend>
            {pakete.map((p) => {
              const geladen = installiert.has(p.id);
              const zustand = laden[p.id]
                ? `wird geladen … ${laden[p.id].gesamt ? Math.round((laden[p.id].geladen / laden[p.id].gesamt) * 100) : 0} %`
                : geladen
                  ? 'geladen'
                  : angefangen.has(p.id)
                    ? 'halb geladen'
                    : 'nicht geladen';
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
                        <span className="stt-marke">empfohlen für dieses Gerät</span>
                      )}
                    </span>
                    <span id={info} className="stt-modell-info">
                      {formatBytes(p.groesse)} · {p.hinweis}
                      {p.fuer ? ` · ${sttTempo(p, grafik)}` : ''} ·{' '}
                      <span className={geladen ? 'stt-zustand is-da' : 'stt-zustand'}>
                        {zustand}
                      </span>
                      {bisher?.paket === p.id ? ' · davon stammt der jetzige Text' : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {paket && langsamHier(paket, grafik) && (
            <p className="stt-warnung" role="note">
              Dieses Gerät bietet keine Grafikeinheit (WebGPU) an. {paket.name} ist hier sehr
              langsam – eine Minute Sprachnachricht kann viele Minuten dauern. Es geht trotzdem.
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
              Dafür braucht dieses Gerät einmal <strong>{paket.name}</strong> (
              {formatBytes(paket.groesse)}
              {halb ? ', teilweise schon geladen' : ''}). Es kommt von eurem eigenen Server und
              bleibt hier; die Sprachnachricht verlässt das Gerät nicht. Bricht das Laden ab, geht
              es später an derselben Stelle weiter.
              {wlan && <strong className="stt-wlan"> {wlan}</strong>}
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
                {pakete.find((p) => p.id === auftrag.paket)?.name ?? 'Das Sprachmodell'} wird
                geladen … {prozent} %
                {stand?.gesamt
                  ? ` (${formatBytes(stand.geladen)} von ${formatBytes(stand.gesamt)})`
                  : ''}
                . Danach wird gleich umgewandelt. Du kannst das Fenster schließen – das Laden läuft
                weiter.
              </p>
              <div
                className="stt-blatt-leiste"
                role="progressbar"
                aria-label="Sprachmodell laden"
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
                  Laden abbrechen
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
                Abbrechen
              </button>
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
}
