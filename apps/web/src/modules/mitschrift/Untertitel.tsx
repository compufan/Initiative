import { useEffect, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';
import { sprachName, useUebersetzen } from '../../lib/uebersetzen.js';
import {
  blattZeigen,
  fensterBeiseite,
  mitServer,
  useMitschrift,
  type MitschriftStand,
} from './mitschrift.js';
import { LADE_NAME, paketHolen, useUntertitelSprache } from './uebersetzung.js';

/** So lange steht ein Satz da. */
const SICHTBAR_MS = 14_000;
const ZEILEN = 3;

/** Der Text der Protokoll-Anzeige – `null`, wenn keins läuft. */
export function protokollStatus(s: Pick<MitschriftStand, 'protokoll' | 'lage'>): string | null {
  const p = s.protokoll;
  if (!p || p.status === 'beendet') return null;
  if (p.status === 'laeuft') {
    return mitServer(s) ? tr('📝 Protokoll läuft, mit Server') : tr('📝 Protokoll läuft');
  }
  return p.lief ? tr('📝 Protokoll ruht') : tr('📝 Protokoll wartet auf Zustimmung');
}

/** Für die schmale Leiste: Auch verkleinert sieht jeder, dass mitgeschrieben wird. */
export function useProtokollStatus(): string | null {
  return useMitschrift(protokollStatus);
}

/** Der Knopf in der Reihe unter dem Anruf. */
export function MitschriftKnopf({ aus }: { aus?: boolean }) {
  const an = useMitschrift((s) => s.an);
  return (
    <button
      type="button"
      className={`anruf-rund${an ? ' anruf-an' : ''}`}
      onClick={() => blattZeigen(true)}
      aria-label={tr('Untertitel und Protokoll')}
      aria-haspopup="dialog"
      disabled={aus}
      data-testid="mitschrift-knopf"
    >
      <span aria-hidden="true">💬</span>
      <span className="anruf-beschriftung">{tr('Untertitel')}</span>
    </button>
  );
}

/** Über den Knöpfen: Protokoll-Anzeige, Hinweise und die letzten Sätze. */
export function UntertitelBand() {
  const s = useMitschrift();
  const { ziel, fertig, fehlt, grund } = useUntertitelSprache();
  const laden = useUebersetzen((u) => u.laden[LADE_NAME]);
  const [jetzt, setJetzt] = useState(() => Date.now());
  const letzte = s.zeilen[s.zeilen.length - 1];

  useEffect(() => {
    if (!letzte) return undefined;
    setJetzt(Date.now());
    const takt = window.setInterval(() => setJetzt(Date.now()), 1000);
    return () => window.clearInterval(takt);
  }, [letzte]);

  if (!s.lage) return null;
  const status = protokollStatus(s);
  const offen = s.protokoll?.meineAntwort === 'offen';
  const sichtbar = s.zeigen
    ? s.zeilen
        // Wer übersetzt liest, bekommt nur ganze Sätze: Halbe gibt es nicht übersetzt.
        .filter((z) => jetzt - z.da < SICHTBAR_MS && !(z.vorlaeufig && ziel && !z.eigen))
        .slice(-ZEILEN)
    : [];
  return (
    <div className="mts-band">
      {status && (
        <button
          type="button"
          className={`mts-protokoll${s.protokoll?.status === 'laeuft' ? ' mts-laeuft' : ''}`}
          onClick={() => (offen ? fensterBeiseite(false) : blattZeigen(true))}
          data-testid="protokoll-anzeige"
          data-status={s.protokoll?.status}
        >
          <span role="status">{status}</span>
          {offen && <strong> · {tr('Antworten')}</strong>}
        </button>
      )}
      {s.zuLangsam !== null && s.an && (
        <button type="button" className="mts-protokoll" onClick={() => blattZeigen(true)}>
          <span role="status">{tr('🐢 Dieses Gerät kommt beim Mitschreiben nicht nach')}</span>
        </button>
      )}
      {s.zeigen && fehlt && ziel && s.zeilen.some((z) => !z.eigen) && (
        <p className="mts-hinweis" role="status">
          {laden
            ? tr('Sprachpaket lädt … {geladen} von {gesamt}', {
                geladen: formatBytes(laden.geladen),
                gesamt: formatBytes(laden.gesamt),
              })
            : tr('Zum Übersetzen auf {sprache} fehlt ein Sprachpaket.', {
                sprache: sprachName(ziel),
              })}
          {!laden && (
            <button
              type="button"
              className="mts-link"
              onClick={() => void paketHolen(s.zeilen.filter((z) => !z.eigen).slice(-ZEILEN))}
            >
              {tr('Herunterladen ({groesse})', { groesse: formatBytes(fehlt.groesse) })}
            </button>
          )}
        </p>
      )}
      {s.zeigen && !fehlt && grund && ziel && (
        <p className="mts-hinweis" role="status">
          {grund}
        </p>
      )}
      <div className="mts-zeilen" role="log" aria-live="polite" aria-label={tr('Untertitel')}>
        {sichtbar.map((z) => {
          const uebersetzt = ziel && !z.eigen ? fertig[z.id] : undefined;
          return (
            <p
              key={z.id}
              data-testid={z.vorlaeufig ? 'untertitel-teil' : 'untertitel'}
              className={z.vorlaeufig ? 'mts-teil' : undefined}
              // Vorgelesen wird erst der fertige Satz, nicht jedes Wort dreimal.
              aria-hidden={z.vorlaeufig || undefined}
              lang={uebersetzt ? (ziel ?? undefined) : z.sprache}
            >
              <strong>{z.eigen ? tr('Du') : z.name}:</strong> {uebersetzt ?? z.text}
            </p>
          );
        })}
      </div>
    </div>
  );
}
