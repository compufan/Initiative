import { useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import {
  conversationLabel,
  formatFullDate,
  formatShortDate,
  formatTime,
  reminderLabel,
} from '../calendar/helpers.js';
import { kalenderAboApi, type AboTerminDto } from './kalenderAboApi.js';
import { aboTerminSchluessel } from './logik.js';
import { aboGeaendert } from './useKalenderAbos.js';
import './kalenderAbos.css';
import { tr } from '../../lib/sprache.js';

const ERINNERN = [15, 60, 1440, 2880, 10080];

function zeitText(t: AboTerminDto): string {
  const beginn = new Date(t.beginn);
  const ende = new Date(t.ende);
  if (t.ganztags) {
    if (t.tag && t.bisTag) {
      const [j, m, d] = t.bisTag.split('-').map(Number) as [number, number, number];
      const letzter = new Date(j, m - 1, d - 1);
      const [j0, m0, d0] = t.tag.split('-').map(Number) as [number, number, number];
      const erster = new Date(j0, m0 - 1, d0);
      return letzter.getTime() > erster.getTime()
        ? tr('Ganztägig, {formatShortDate} – {formatShortDate2}', {
            formatShortDate: formatShortDate(erster),
            formatShortDate2: formatShortDate(letzter),
          })
        : tr('Ganztägig, {formatFullDate}', { formatFullDate: formatFullDate(erster) });
    }
    return tr('Ganztägig, {formatFullDate}', { formatFullDate: formatFullDate(beginn) });
  }
  const bis = ende.getTime() > beginn.getTime() ? `–${formatTime(ende)}` : '';
  return tr('{formatFullDate}, {formatTime}{bis} Uhr', {
    formatFullDate: formatFullDate(beginn),
    formatTime: formatTime(beginn),
    bis,
  });
}

/** Ein abonnierter Termin in der Tagesliste – tippen zeigt Einzelheiten. */
export function AboTerminZeile({
  termin,
  onOeffnen,
}: {
  termin: AboTerminDto;
  onOeffnen: () => void;
}) {
  const beginn = new Date(termin.beginn);
  return (
    <button type="button" className="cal-row cal-row-abo" onClick={onOeffnen}>
      <span className="cal-row-bar" style={{ color: termin.farbe }} aria-hidden="true" />
      <span className="cal-row-time">
        {termin.ganztags ? (
          <span className="cal-row-allday">{tr('ganztägig')}</span>
        ) : (
          <span className="cal-row-start">{formatTime(beginn)}</span>
        )}
      </span>
      <span className="cal-row-main">
        <span className="cal-row-title truncate">
          {termin.titel}
          {termin.erinnerungMinuten !== null && (
            <span className="cal-tag" aria-label={tr('Erinnerung eingestellt')}>
              🔔
            </span>
          )}
        </span>
        <span className="cal-row-meta truncate">
          {[termin.ort, `📅 ${termin.aboName}`].filter(Boolean).join(' · ')}
        </span>
      </span>
    </button>
  );
}

/** Die Liste eines Tages mit dem Blatt für Einzelheiten und Erinnerung. */
export function AboTerminListe({ termine }: { termine: AboTerminDto[] }) {
  const [offen, setOffen] = useState<AboTerminDto | null>(null);
  if (termine.length === 0) return null;
  return (
    <>
      <h3 className="abo-ebene-titel">{tr('Abonnierte Kalender')}</h3>
      <div className="cal-list" data-testid="abo-termine">
        {termine.map((t) => (
          <AboTerminZeile key={aboTerminSchluessel(t)} termin={t} onOeffnen={() => setOffen(t)} />
        ))}
      </div>
      {offen && <AboTerminSheet termin={offen} onClose={() => setOffen(null)} />}
    </>
  );
}

/** Einzelheiten eines abonnierten Termins – nur lesend, Erinnerung nur für mich. */
export function AboTerminSheet({ termin, onClose }: { termin: AboTerminDto; onClose: () => void }) {
  const myId = useMyId();
  const chat = useChat((s) => s.conversations.find((c) => c.id === termin.conversationId) ?? null);
  const [minuten, setMinuten] = useState<number | null>(termin.erinnerungMinuten);
  const [busy, setBusy] = useState(false);
  const vorbei = new Date(termin.beginn).getTime() <= Date.now();

  async function erinnern(neu: number | null) {
    setBusy(true);
    try {
      await kalenderAboApi.erinnerung(termin, neu);
      setMinuten(neu);
      aboGeaendert();
      toast(
        neu === null
          ? tr('Erinnerung entfernt')
          : tr('Erinnerung {reminderLabel}', { reminderLabel: reminderLabel(neu) }),
        'success',
      );
    } catch (fehler) {
      toast(
        fehler instanceof ApiError ? fehler.message : tr('Die Erinnerung wurde nicht gespeichert'),
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={termin.titel}>
      <div className="stack">
        <div className="abo-kopf">
          <span className="abo-punkt" style={{ background: termin.farbe }} aria-hidden="true" />
          <span className="muted">
            {termin.aboName}
            {chat ? ` · ${conversationLabel(chat, myId) ?? tr('Gruppe')}` : ''}
          </span>
        </div>
        <p>{zeitText(termin)}</p>
        {termin.ort && <p>📍 {termin.ort}</p>}
        {termin.beschreibung && <p style={{ whiteSpace: 'pre-wrap' }}>{termin.beschreibung}</p>}
        <p className="muted" style={{ fontSize: '0.8rem' }}>
          {tr('Aus einem abonnierten Kalender – nur lesend. Er meldet sich nicht von selbst.')}
        </p>
        {!vorbei && (
          <div className="field">
            <label htmlFor="abo-erinnern">{tr('Mich erinnern')}</label>
            <select
              id="abo-erinnern"
              className="input"
              disabled={busy}
              value={minuten ?? ''}
              onChange={(e) => void erinnern(e.target.value === '' ? null : Number(e.target.value))}
            >
              <option value="">{tr('Nicht erinnern')}</option>
              {ERINNERN.map((m) => (
                <option key={m} value={m}>
                  {reminderLabel(m)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </Sheet>
  );
}
