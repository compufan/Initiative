import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import { LangText } from '../../components/LangText.js';
import {
  katalogLaden,
  paketLaden,
  paketLadenAbbrechen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import { sttSprachName } from '../media/SttSprachWahl.js';
import { sttFaehigkeit } from '../../lib/spracheZuText/geraet.js';
import { tr } from '../../lib/sprache.js';
import { livePaketFuer } from '../mitschrift/modell.js';
import { diktatSprache, diktatSpracheMerken, diktieren, type Diktat } from './diktat.js';

type Stand = 'startet' | 'hoert' | 'beendet' | { fehler: string };

/** Unter der Eingabezeile, solange diktiert wird. Fertige Sätze gehen in den Text. */
export function DiktatLeiste({
  namen,
  onSatz,
  onZu,
}: {
  /** Wer im Chat ist: Diese Namen versteht die Erkennung dann eher. */
  namen: string;
  onSatz: (satz: string) => void;
  onZu: () => void;
}) {
  const live = useSpracheZuText((s) => s.katalog?.live);
  const installiert = useSpracheZuText((s) => s.installiert);
  const [gefragt, setGefragt] = useState(false);
  const [gewaehlt, setGewaehlt] = useState<string | null>(null);
  const [stand, setStand] = useState<Stand>('startet');
  const [vorschau, setVorschau] = useState('');
  const [ladeFehler, setLadeFehler] = useState<string | null>(null);
  const [runde, setRunde] = useState(0);
  const diktat = useRef<Diktat | null>(null);
  const satzRef = useRef(onSatz);
  satzRef.current = onSatz;

  useEffect(() => {
    void katalogLaden().finally(() => setGefragt(true));
  }, []);

  const moeglich = sttFaehigkeit().bereit && typeof DecompressionStream !== 'undefined';
  const sprachen = [...new Set((live ?? []).flatMap((p) => p.sprachen))];
  const sprache = gewaehlt ?? diktatSprache(sprachen);
  const wahl = moeglich && sprache ? livePaketFuer(live ?? [], sprache) : null;
  const paket = wahl?.paket;
  const code = wahl?.code;
  const da = !!paket && installiert.has(paket.id);
  const laden = useSpracheZuText((s) => (paket ? s.laden[paket.id] : undefined));

  useEffect(() => {
    if (!da || !paket || !code) return undefined;
    const abbruch = new AbortController();
    setStand('startet');
    setVorschau('');
    diktieren(
      paket,
      code,
      namen,
      {
        teil: setVorschau,
        satz: (satz) => satzRef.current(satz),
        fehler: (fehler) => setStand({ fehler }),
      },
      abbruch.signal,
    )
      .then((d) => {
        diktat.current = d;
        setStand('hoert');
      })
      .catch((fehler: unknown) => {
        if (abbruch.signal.aborted) return;
        const name = fehler instanceof DOMException ? fehler.name : '';
        setStand({
          fehler:
            name === 'NotAllowedError'
              ? tr('Kein Zugriff auf das Mikrofon. Erlaube es in den Einstellungen des Browsers.')
              : name === 'NotFoundError' || name === 'NotReadableError'
                ? tr('Das Mikrofon ist nicht da oder gerade belegt.')
                : tr('Diktieren startet auf diesem Gerät nicht.'),
        });
      });
    // Im Hintergrund hört niemand unbemerkt weiter zu.
    const verborgen = () => {
      if (document.visibilityState === 'hidden') onZu();
    };
    document.addEventListener('visibilitychange', verborgen);
    return () => {
      document.removeEventListener('visibilitychange', verborgen);
      diktat.current = null;
      abbruch.abort();
    };
    // `namen` und `onZu` ändern nichts am laufenden Diktat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [da, paket?.id, code, runde]);

  async function fertig() {
    setStand('beendet');
    await diktat.current?.fertig();
    onZu();
  }

  if (!gefragt && !live) {
    return (
      <p className="msg-diktat prf-hint" role="status">
        {tr('Lädt …')}
      </p>
    );
  }
  if (!paket) {
    return (
      <div className="msg-diktat" role="region" aria-label={tr('Diktieren')}>
        <p className="prf-hint">
          {tr(
            'Diktieren geht hier gerade nicht. Deine Bildschirmtastatur hat meist selbst ein Mikrofon dafür.',
          )}
        </p>
        <button type="button" className="btn btn-ghost" onClick={onZu}>
          {tr('Schließen')}
        </button>
      </div>
    );
  }

  const fehler = typeof stand === 'object' ? stand.fehler : null;
  return (
    <div className="msg-diktat" role="region" aria-label={tr('Diktieren')}>
      {!da ? (
        <>
          <LangText>
            {tr(
              'Zum Diktieren lädt die App einmal eine Spracherkennung ({groesse}) – am besten im WLAN. Danach geht es auch ohne Netz. Was du sagst, bleibt auf diesem Gerät.',
              { groesse: formatBytes(paket.groesse) },
            )}
          </LangText>
          {laden && (
            <p className="prf-hint" role="status">
              {tr('Lädt … {geladen} von {gesamt}', {
                geladen: formatBytes(laden.geladen),
                gesamt: formatBytes(laden.gesamt),
              })}
            </p>
          )}
          {ladeFehler && (
            <p className="prf-hint" role="alert">
              {ladeFehler}
            </p>
          )}
        </>
      ) : fehler ? (
        <p role="alert">{fehler}</p>
      ) : (
        <p className="msg-diktat-text" role="status">
          <span className={stand === 'hoert' ? 'msg-diktat-punkt is-an' : 'msg-diktat-punkt'} />
          {vorschau ||
            (stand === 'startet'
              ? tr('Die Spracherkennung startet …')
              : stand === 'beendet'
                ? tr('Einen Moment …')
                : tr('Sprich jetzt. Jeder fertige Satz kommt in deine Nachricht.'))}
        </p>
      )}
      <div className="row msg-diktat-reihe">
        {sprachen.length > 1 && (
          <select
            className="input"
            aria-label={tr('Sprache')}
            value={code}
            disabled={stand === 'beendet'}
            onChange={(e) => {
              setGewaehlt(e.target.value);
              diktatSpracheMerken(e.target.value);
            }}
          >
            {sprachen.map((s) => (
              <option key={s} value={s}>
                {sttSprachName(s)}
              </option>
            ))}
          </select>
        )}
        {!da && !laden && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setLadeFehler(null);
              paketLaden(paket.id).catch((f: unknown) => {
                if (f instanceof DOMException && f.name === 'AbortError') return;
                setLadeFehler(
                  f instanceof Error ? f.message : tr('Das Sprachmodell ließ sich nicht laden.'),
                );
              });
            }}
          >
            {tr('Herunterladen')}
          </button>
        )}
        {fehler && (
          <button type="button" className="btn" onClick={() => setRunde((n) => n + 1)}>
            {tr('Noch einmal')}
          </button>
        )}
        {da && !fehler ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={stand !== 'hoert'}
            onClick={() => void fertig()}
          >
            {tr('Fertig')}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              if (laden) paketLadenAbbrechen(paket.id);
              onZu();
            }}
          >
            {tr('Abbrechen')}
          </button>
        )}
      </div>
    </div>
  );
}
