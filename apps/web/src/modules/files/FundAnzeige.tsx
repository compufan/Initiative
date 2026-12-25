import { useState } from 'react';
import { formatDuration } from '@initiative/shared';
import { toast } from '../../state/ui.js';
import {
  markiert,
  urteilen,
  type Fund,
  type FundFrage,
  type Kasten,
  type Stelle,
} from './fundstellen.js';
import { tr } from '../../lib/sprache.js';

/**
 * Rahmen über einem Bild. Das SVG hat die Maße des Bildes und wird wie ein
 * `object-fit: contain` eingepasst – es liegt damit ohne Messen genau darauf.
 */
export function FundRahmen({
  breite,
  hoehe,
  kaesten,
}: {
  breite: number;
  hoehe: number;
  kaesten: { kasten: Kasten; name?: string | null }[];
}) {
  if (!breite || !hoehe || kaesten.length === 0) return null;
  const rechteck = ([x, y, b, h]: Kasten) => ({
    x: x * breite,
    y: y * hoehe,
    width: b * breite,
    height: h * hoehe,
  });
  return (
    <svg
      className="fv-fund-rahmen"
      viewBox={`0 0 ${breite} ${hoehe}`}
      style={{ maxWidth: breite, maxHeight: hoehe }}
      role="img"
      aria-label={tr('Fundstelle')}
      data-testid="fundstelle"
    >
      {kaesten.map(({ kasten, name }, i) => (
        <g key={i}>
          <rect className="fv-fund-schatten" {...rechteck(kasten)} rx={breite / 100} />
          <rect className="fv-fund-linie" {...rechteck(kasten)} rx={breite / 100} />
          {name && <title>{name}</title>}
        </g>
      ))}
    </svg>
  );
}

/** Dieselben Rahmen auf einer Kachel: Das Vorschaubild ist beschnitten (`cover`), das SVG auch. */
export function KachelRahmen({
  breite,
  hoehe,
  kaesten,
}: {
  breite: number;
  hoehe: number;
  kaesten: Kasten[];
}) {
  if (!breite || !hoehe) return null;
  return (
    <svg
      className="fil-fund"
      viewBox={`0 0 ${breite} ${hoehe}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      data-testid="kachel-fund"
    >
      {kaesten.map(([x, y, b, h], i) => {
        const lage = { x: x * breite, y: y * hoehe, width: b * breite, height: h * hoehe };
        return (
          <g key={i}>
            <rect className="fv-fund-schatten" {...lage} rx={breite / 60} />
            <rect className="fv-fund-linie" {...lage} rx={breite / 60} />
          </g>
        );
      })}
    </svg>
  );
}

/** „Passt“ und „Passt nicht“ – für die eigene Suche. */
export function Urteil({
  datei,
  frage,
  onGesagt,
}: {
  datei: string;
  frage: FundFrage;
  onGesagt?: () => void;
}) {
  const [passt, setPasst] = useState<boolean | null>(frage.passt ?? null);
  const [busy, setBusy] = useState(false);
  async function sagen(wert: boolean) {
    const neu = passt === wert ? null : wert;
    setBusy(true);
    try {
      await urteilen(datei, frage.q, neu);
      setPasst(neu);
      onGesagt?.();
      if (neu === false) toast(tr('Bei dieser Suche blendet die App die Datei für dich aus.'));
      if (neu === true) toast(tr('Bei dieser Suche steht die Datei für dich jetzt weiter oben.'));
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fv-fund-zeile" role="group" aria-label={tr('Passt der Treffer?')}>
      <span className="fv-meta">{tr('Passt zu „{q}“?', { q: frage.q })}</span>
      <button
        type="button"
        className="btn btn-sm"
        aria-pressed={passt === true}
        disabled={busy}
        onClick={() => void sagen(true)}
      >
        {tr('👍 Passt')}
      </button>
      <button
        type="button"
        className="btn btn-sm"
        aria-pressed={passt === false}
        disabled={busy}
        onClick={() => void sagen(false)}
      >
        {tr('👎 Passt nicht')}
      </button>
    </div>
  );
}

function Zitat({ text }: { text: string }) {
  return <>{markiert(text).map((t, i) => (t.treffer ? <mark key={i}>{t.text}</mark> : t.text))}</>;
}

function kopf(s: Stelle, seiten: boolean): string {
  if (s.art !== 'seite') return `▶ ${formatDuration(s.von)}`;
  if (!seiten) return s.sinngemaess ? tr('Dem Sinn nach') : tr('Im Text');
  const seite =
    s.bis > s.von
      ? tr('Seite {von}–{bis}', { von: s.von, bis: s.bis })
      : tr('Seite {von}', { von: s.von });
  return s.sinngemaess ? `${seite} · ${tr('dem Sinn nach')}` : seite;
}

/** Unter der Datei: was gefunden wurde, zum Hinspringen. */
export function FundLeiste({
  fund,
  an,
  onAn,
  istBild,
  seiten,
  gewaehlt,
  onStelle,
}: {
  fund: Fund;
  an: boolean;
  onAn: (an: boolean) => void;
  istBild: boolean;
  /** Eine PDF: Seitenzahlen stimmen und lassen sich aufschlagen. */
  seiten: boolean;
  gewaehlt: Stelle | null;
  onStelle: (s: Stelle) => void;
}) {
  const { stand, sucht } = fund;
  if (!stand) return null;
  const kasten = stand.kasten != null || stand.rahmen.length > 0;
  if (!kasten && !stand.ganz && stand.stellen.length === 0) return null;
  return (
    <section className="fv-fund" aria-label={tr('Fundstellen')} data-testid="fund-leiste">
      {istBild && (
        <div className="fv-fund-zeile">
          {kasten && (
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={an}
              onClick={() => onAn(!an)}
            >
              {an ? tr('🔎 Fundstelle ausblenden') : tr('🔎 Fundstelle zeigen')}
            </button>
          )}
          <span className="fv-meta" role="status">
            {sucht
              ? tr('Wird genauer bestimmt …')
              : stand.kasten
                ? tr('Ungefähr hier passt es am besten.')
                : stand.ganz
                  ? tr('Passt zum ganzen Bild.')
                  : null}
          </span>
        </div>
      )}
      {stand.stellen.length > 0 && (
        <ul className="fv-fund-liste">
          {stand.stellen.map((s, i) => {
            const text = (
              <>
                <strong>{kopf(s, seiten)}</strong>
                {s.zitat && (
                  <span>
                    {s.art === 'person' ? '👤 ' : ''}
                    <Zitat text={s.zitat} />
                  </span>
                )}
              </>
            );
            return (
              <li key={i}>
                {s.art === 'seite' && !seiten ? (
                  <div className="fv-fund-stelle">{text}</div>
                ) : (
                  <button
                    type="button"
                    className="fv-fund-stelle"
                    aria-pressed={gewaehlt === s}
                    onClick={() => onStelle(s)}
                  >
                    {text}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!istBild && sucht && (
        <span className="fv-meta" role="status">
          {tr('Stelle im Bild wird bestimmt …')}
        </span>
      )}
    </section>
  );
}
