import { useEffect, useState, type FormEvent } from 'react';
import type { AbwesenheitEinstellung } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';
import { errorMessage } from './helpers.js';
import { datumsfeld, letzterTag, textVorschlag, zeitraum } from '../messenger/abwesenheit.js';
import { tr } from '../../lib/sprache.js';

const abwesenheitApi = {
  lesen: () => request<AbwesenheitEinstellung>('GET', '/users/me/abwesenheit'),
  setzen: (body: Record<string, unknown>) =>
    request<AbwesenheitEinstellung>('PUT', '/users/me/abwesenheit', { body }),
  beenden: () => request<void>('DELETE', '/users/me/abwesenheit'),
};

const TAKTE = [1, 3, 12, 24] as const;

/**
 * Profil → Abwesenheit: „Im Urlaub bis 3.1.“ steht dann am Profil, im Kopf
 * von Direktchats und in Mitgliederlisten. Auf Wunsch mit automatischer
 * Antwort (im Direktchat und bei @Erwähnung in Gruppen, einmal je Absender)
 * und gesammelten Mitteilungen. Endet von selbst am letzten Tag um
 * Mitternacht.
 */
export function AbwesenheitCard() {
  const [stand, setStand] = useState<AbwesenheitEinstellung | null>(null);
  const [von, setVon] = useState(datumsfeld(new Date()));
  const [bis, setBis] = useState('');
  const [text, setText] = useState('');
  const [mitAntwort, setMitAntwort] = useState(false);
  const [antwort, setAntwort] = useState('');
  const [gesammelt, setGesammelt] = useState(false);
  const [takt, setTakt] = useState<(typeof TAKTE)[number]>(3);
  const [busy, setBusy] = useState(false);

  function uebernehmen(e: AbwesenheitEinstellung) {
    setStand(e);
    setGesammelt(e.gesammelt);
    setTakt(e.taktStunden);
    if (e.bis) {
      setVon(datumsfeld(e.von ? new Date(e.von) : new Date()));
      const letzter = new Date(new Date(e.bis).getTime() - 60_000);
      setBis(datumsfeld(letzter));
      setText(e.text ?? '');
      setMitAntwort(!!e.autoAntwort);
      setAntwort(e.autoAntwort ?? '');
    } else {
      setVon(datumsfeld(new Date()));
      setBis('');
      setText('');
      setMitAntwort(false);
      setAntwort('');
    }
  }

  useEffect(() => {
    abwesenheitApi
      .lesen()
      .then(uebernehmen)
      .catch(() => {
        /* ohne Stand bleibt das Formular leer */
      });
  }, []);

  async function speichern(event: FormEvent) {
    event.preventDefault();
    const zeit = zeitraum(von, bis);
    if ('fehler' in zeit) {
      toast(zeit.fehler, 'error');
      return;
    }
    setBusy(true);
    try {
      const neu = await abwesenheitApi.setzen({
        ...zeit,
        text: text.trim() || textVorschlag(bis),
        autoAntwort: mitAntwort ? antwort : null,
        gesammelt,
        taktStunden: takt,
      });
      uebernehmen(neu);
      toast(neu.aktiv ? tr('Abwesenheit ist aktiv') : tr('Abwesenheit geplant'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function beenden() {
    setBusy(true);
    try {
      await abwesenheitApi.beenden();
      uebernehmen(await abwesenheitApi.lesen());
      toast(tr('Abwesenheit beendet'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Beenden fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const lage = stand?.bis
    ? stand.aktiv
      ? tr('Aktiv bis einschließlich {letzterTag}', { letzterTag: letzterTag(stand.bis) })
      : tr('Geplant ab {letzterTag}', {
          letzterTag: letzterTag(new Date(new Date(stand.von ?? stand.bis).getTime() + 60_000)),
        })
    : null;

  return (
    <section className="card stack" aria-labelledby="prf-abwesenheit-titel">
      <h2 className="prf-block-title" id="prf-abwesenheit-titel">
        {tr('Abwesenheit')}
      </h2>
      <p className="prf-hint">
        {tr(
          'Steht während der Zeit an deinem Profil, im Kopf deiner Einzelchats und in Mitgliederlisten. Endet von selbst nach dem letzten Tag.',
        )}
      </p>
      {lage && (
        <p className="prf-note" role="status" data-testid="abwesenheit-lage">
          🌴 {lage}
        </p>
      )}
      <form className="stack" onSubmit={(e) => void speichern(e)}>
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <div className="field">
            <label htmlFor="abw-von">{tr('Von')}</label>
            <input
              id="abw-von"
              className="input"
              type="date"
              value={von}
              disabled={busy}
              onChange={(e) => setVon(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="abw-bis">{tr('Bis einschließlich')}</label>
            <input
              id="abw-bis"
              className="input"
              type="date"
              required
              value={bis}
              min={von || undefined}
              disabled={busy}
              onChange={(e) => setBis(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="abw-text">{tr('Text am Profil')}</label>
          <input
            id="abw-text"
            className="input"
            maxLength={80}
            placeholder={textVorschlag(bis)}
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <div className="prf-toggles">
          <Toggle
            label={tr('Automatisch antworten')}
            description={tr(
              'Im Einzelchat und bei @Erwähnung in Gruppen – einmal je Person, als automatisch markiert',
            )}
            checked={mitAntwort}
            disabled={busy}
            onChange={setMitAntwort}
          />
        </div>
        {mitAntwort && (
          <div className="field">
            <label htmlFor="abw-antwort">{tr('Automatische Antwort')}</label>
            <textarea
              id="abw-antwort"
              className="input"
              rows={3}
              maxLength={1000}
              placeholder={tr('Ich bin im Urlaub und melde mich danach.')}
              value={antwort}
              disabled={busy}
              onChange={(e) => setAntwort(e.target.value)}
            />
          </div>
        )}
        <div className="prf-toggles">
          <Toggle
            label={tr('Benachrichtigungen gesammelt')}
            description={tr(
              'Höchstens eine Mitteilung je Chat im gewählten Abstand, am Ende eine Zusammenfassung',
            )}
            checked={gesammelt}
            disabled={busy}
            onChange={setGesammelt}
          />
        </div>
        {gesammelt && (
          <div className="field">
            <label htmlFor="abw-takt">{tr('Höchstens alle')}</label>
            <select
              id="abw-takt"
              className="select"
              value={takt}
              disabled={busy}
              onChange={(e) => setTakt(Number(e.target.value) as (typeof TAKTE)[number])}
            >
              {TAKTE.map((t) => (
                <option key={t} value={t}>
                  {t === 1 ? tr('1 Stunde') : tr('{t} Stunden', { t })}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="row" style={{ gap: 'var(--space-2)' }}>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !bis}>
            {stand?.bis ? tr('Ändern') : tr('Abwesenheit eintragen')}
          </button>
          {stand?.bis && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => void beenden()}
            >
              {stand.aktiv ? tr('Jetzt beenden') : tr('Verwerfen')}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
