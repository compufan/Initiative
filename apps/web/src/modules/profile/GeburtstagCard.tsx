import { LangText } from '../../components/LangText.js';
import { useState } from 'react';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage, patchMe } from './helpers.js';
import { tr } from '../../lib/sprache.js';

const MONATE = [
  tr('Januar'),
  tr('Februar'),
  tr('März'),
  tr('April'),
  tr('Mai'),
  tr('Juni'),
  tr('Juli'),
  tr('August'),
  tr('September'),
  tr('Oktober'),
  tr('November'),
  tr('Dezember'),
];

/** Tage im Monat – im Schaltjahr gerechnet, damit der 29. Februar geht. */
function tageIm(monat: number): number {
  return new Date(2024, monat, 0).getDate();
}

/**
 * Geburtstag: freiwillig, nur Tag und Monat (kein Jahr, kein Alter).
 *
 * Sichtbar für Kontakte – also alle, mit denen man einen Chat teilt. Ein
 * Geburtstags-Bot in einer Gruppe gratuliert nur, wer hier etwas eingetragen
 * hat.
 */
export function GeburtstagCard() {
  const gespeichert = useSession((state) => state.user?.geburtstag ?? null);
  const [monat, setMonat] = useState(gespeichert ? Number(gespeichert.slice(0, 2)) : 0);
  const [tag, setTag] = useState(gespeichert ? Number(gespeichert.slice(3, 5)) : 0);
  const [busy, setBusy] = useState(false);

  async function speichern(wert: string | null) {
    setBusy(true);
    try {
      await patchMe({ geburtstag: wert });
      toast(wert ? tr('Geburtstag gespeichert') : tr('Geburtstag entfernt'), 'success');
      if (!wert) {
        setMonat(0);
        setTag(0);
      }
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const gewaehlt =
    monat > 0 && tag > 0
      ? `${String(monat).padStart(2, '0')}-${String(tag).padStart(2, '0')}`
      : null;

  return (
    <section className="card stack" aria-labelledby="prf-geburtstag-titel">
      <h2 className="prf-block-title" id="prf-geburtstag-titel">
        {tr('Geburtstag')}
      </h2>
      <LangText className="prf-hint">
        {tr(
          'Freiwillig, nur Tag und Monat – ein Jahr wird nie gespeichert. Wer ihn sieht, wählst du unter „Was andere in deinem Profil sehen“ (Standard: Kontakte). Ein Geburtstags-Bot in deinen Gruppen gratuliert dir.',
        )}
      </LangText>
      <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <select
          className="select"
          aria-label={tr('Tag')}
          value={tag}
          disabled={busy}
          onChange={(e) => setTag(Number(e.target.value))}
        >
          <option value={0}>{tr('Tag')}</option>
          {Array.from({ length: tageIm(monat || 1) }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}.
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label={tr('Monat')}
          value={monat}
          disabled={busy}
          onChange={(e) => {
            const m = Number(e.target.value);
            setMonat(m);
            if (m > 0 && tag > tageIm(m)) setTag(tageIm(m));
          }}
        >
          <option value={0}>{tr('Monat')}</option>
          {MONATE.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="row" style={{ gap: 'var(--space-2)' }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy || !gewaehlt || gewaehlt === gespeichert}
          onClick={() => void speichern(gewaehlt)}
        >
          {tr('Speichern')}
        </button>
        {gespeichert && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void speichern(null)}
          >
            {tr('Entfernen')}
          </button>
        )}
      </div>
    </section>
  );
}
