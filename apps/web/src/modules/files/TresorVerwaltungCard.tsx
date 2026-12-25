import { LangText } from '../../components/LangText.js';
import { useEffect, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

interface Zeile {
  userId: string;
  name: string;
  eingerichtet: boolean;
  belegtBytes: number;
  anzahl: number;
  gesperrtAt: string | null;
  gesperrtGrund: string | null;
}
interface Liste {
  hoechstensBytes: number | null;
  tresore: Zeile[];
}

const GB = 1024 ** 3;

/**
 * Verwaltung → „Tresore“: Grenze je Person, Belegung, Sperren und Löschen mit
 * Begründung (Protokoll, die Person wird benachrichtigt). Hineinsehen geht nie.
 */
export function TresorVerwaltungCard() {
  const [liste, setListe] = useState<Liste | null>(null);
  const [gb, setGb] = useState('');
  const [aktion, setAktion] = useState<{
    zeile: Zeile;
    art: 'sperren' | 'entsperren' | 'loeschen';
  } | null>(null);
  const [grund, setGrund] = useState('');
  const [busy, setBusy] = useState(false);

  async function laden() {
    const l = await request<Liste>('GET', '/admin/tresore');
    setListe(l);
    setGb(l.hoechstensBytes ? String(Math.round((l.hoechstensBytes / GB) * 100) / 100) : '');
  }

  useEffect(() => {
    void laden().catch(() => setListe(null));
  }, []);

  if (!liste) return null;

  async function grenzeSpeichern() {
    setBusy(true);
    try {
      const wert = gb.trim() ? Math.round(Number(gb.replace(',', '.')) * GB) : null;
      if (wert !== null && (!Number.isFinite(wert) || wert <= 0))
        throw new Error(tr('Bitte eine Zahl größer 0'));
      await request('PUT', '/admin/tresore/grenze', { body: { hoechstensBytes: wert } });
      await laden();
      toast(tr('Gespeichert.'), 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Speichern fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function ausfuehren() {
    if (!aktion) return;
    setBusy(true);
    try {
      await request('POST', `/admin/tresore/${aktion.zeile.userId}/${aktion.art}`, {
        body: { grund: grund.trim() },
      });
      setAktion(null);
      setGrund('');
      await laden();
      toast(tr('Erledigt – die Person wurde benachrichtigt.'), 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const wort = {
    sperren: tr('Sperren'),
    entsperren: tr('Entsperren'),
    loeschen: tr('Endgültig löschen'),
  } as const;

  return (
    <section className="card stack" aria-labelledby="adm-tresor-title">
      <h2 className="prf-block-title" id="adm-tresor-title">
        {tr('Tresore')}
      </h2>
      <LangText className="prf-hint">
        {tr(
          'Jede Person hat einen Tresor, der auf ihrem Gerät verschlüsselt wird. Hineinsehen kann hier niemand – auf einen begründeten Hinweis lässt er sich sperren oder löschen. Jede Maßnahme braucht einen Grund, wird protokolliert und der Person mitgeteilt.',
        )}
      </LangText>
      <label className="row">
        {tr('Tresor je Person höchstens')}
        <input
          className="input"
          style={{ width: 90 }}
          inputMode="decimal"
          placeholder="∞"
          aria-label={tr('Höchstgröße des Tresors in GB')}
          value={gb}
          onChange={(e) => setGb(e.target.value)}
        />
        {tr('GB')}
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => void grenzeSpeichern()}
        >
          {tr('Speichern')}
        </button>
      </label>
      <p className="prf-hint">{tr('Leer: unbegrenzt.')}</p>
      {liste.tresore.length === 0 ? (
        <p className="prf-hint">{tr('Noch niemand hat einen Tresor eingerichtet.')}</p>
      ) : (
        <ul className="stack" aria-label={tr('Tresore')}>
          {liste.tresore.map((z) => (
            <li key={z.userId} className="row row-between">
              <span>
                {z.anzahl === 1
                  ? z.gesperrtGrund
                    ? tr(
                        '{wert}{name} · {anzahl} Datei · {formatBytes} · gesperrt: {gesperrtGrund}',
                        {
                          wert: z.gesperrtAt ? '⛔ ' : '🔐 ',
                          name: z.name || tr('Ohne Namen'),
                          anzahl: z.anzahl,
                          formatBytes: formatBytes(z.belegtBytes),
                          gesperrtGrund: z.gesperrtGrund,
                        },
                      )
                    : tr('{wert}{name} · {anzahl} Datei · {formatBytes}', {
                        wert: z.gesperrtAt ? '⛔ ' : '🔐 ',
                        name: z.name || tr('Ohne Namen'),
                        anzahl: z.anzahl,
                        formatBytes: formatBytes(z.belegtBytes),
                      })
                  : z.gesperrtGrund
                    ? tr(
                        '{wert}{name} · {anzahl} Dateien · {formatBytes} · gesperrt: {gesperrtGrund}',
                        {
                          wert: z.gesperrtAt ? '⛔ ' : '🔐 ',
                          name: z.name || tr('Ohne Namen'),
                          anzahl: z.anzahl,
                          formatBytes: formatBytes(z.belegtBytes),
                          gesperrtGrund: z.gesperrtGrund,
                        },
                      )
                    : tr('{wert}{name} · {anzahl} Dateien · {formatBytes}', {
                        wert: z.gesperrtAt ? '⛔ ' : '🔐 ',
                        name: z.name || tr('Ohne Namen'),
                        anzahl: z.anzahl,
                        formatBytes: formatBytes(z.belegtBytes),
                      })}
              </span>
              <span className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setAktion({ zeile: z, art: z.gesperrtAt ? 'entsperren' : 'sperren' })
                  }
                >
                  {z.gesperrtAt ? tr('Entsperren') : tr('Sperren')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => setAktion({ zeile: z, art: 'loeschen' })}
                >
                  {tr('Löschen')}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {aktion && (
        <div className="stack" role="group" aria-label={tr('Begründung')}>
          <strong>
            {tr('{wort}: Tresor von {name}', {
              wort: wort[aktion.art],
              name: aktion.zeile.name || tr('Ohne Namen'),
            })}
          </strong>
          {aktion.art === 'loeschen' && (
            <p className="prf-hint">{tr('Alles darin ist danach unwiederbringlich weg.')}</p>
          )}
          <textarea
            className="input"
            rows={2}
            placeholder={tr('Grund (Pflicht, mindestens 5 Zeichen)')}
            aria-label={tr('Grund')}
            value={grund}
            onChange={(e) => setGrund(e.target.value)}
          />
          <div className="row">
            <button
              type="button"
              className={aktion.art === 'loeschen' ? 'btn btn-danger' : 'btn btn-primary'}
              disabled={busy || grund.trim().length < 5}
              onClick={() => void ausfuehren()}
            >
              {wort[aktion.art]}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setAktion(null)}>
              {tr('Abbrechen')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
