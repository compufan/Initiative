import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { useMembers } from '../polls/usePoll.js';
import type { ComposerActionProps } from '../types.js';
import { AmtOptionen } from '../aemter/AmtOptionen.js';
import { zielAus } from '../aemter/logik.js';
import { MEHRHEIT_TEXT } from './protokoll.js';
import { sitzungApi, type Mehrheit } from './sitzungApi.js';
import { fehlertext } from './useSitzung.js';
import { tr } from '../../lib/sprache.js';

/** `JJJJ-MM-TTTHH:MM` in Ortszeit – für `datetime-local`. */
export function lokal(datum: Date): string {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${datum.getFullYear()}-${z(datum.getMonth() + 1)}-${z(datum.getDate())}T${z(datum.getHours())}:${z(datum.getMinutes())}`;
}

/** Nächste volle Stunde von morgen, 19 Uhr – ein üblicher Sitzungsbeginn. */
function vorschlag(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(19, 0, 0, 0);
  return lokal(d);
}

interface Props extends ComposerActionProps {
  /** Aus einem Termin heraus: Titel, Datum und Ort kommen von dort. */
  termin?: { id: string; titel: string; beginn: string; ort: string | null } | null;
}

/**
 * „Sitzung“ im Plus-Menü des Chats (und am Termin): Titel, Datum,
 * Sitzungsleitung und Protokollführung. Die Tagesordnung entsteht danach in
 * der Sitzung selbst – dort kann jedes Mitglied TOPs vorschlagen.
 */
export function SitzungAnlegenSheet({ conversationId, onClose, termin = null }: Props) {
  const navigate = useNavigate();
  const ich = useMyId();
  const mitglieder = useMembers(conversationId);
  const personen = useMemo(
    () =>
      Object.entries(mitglieder)
        .map(([id, info]) => ({ id, name: info.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'de')),
    [mitglieder],
  );
  const [titel, setTitel] = useState(termin?.titel ?? '');
  const [beginn, setBeginn] = useState(termin ? lokal(new Date(termin.beginn)) : vorschlag());
  const [ort, setOrt] = useState(termin?.ort ?? '');
  const [leitung, setLeitung] = useState(ich);
  const [protokoll, setProtokoll] = useState('');
  const [mehrheit, setMehrheit] = useState<Mehrheit>('einfach');
  const [laeuft, setLaeuft] = useState(false);

  async function anlegen() {
    if (laeuft) return;
    if (!titel.trim()) {
      toast(tr('Die Sitzung braucht einen Titel'), 'error');
      return;
    }
    const datum = new Date(beginn);
    if (Number.isNaN(datum.getTime())) {
      toast(tr('Bitte ein Datum wählen'), 'error');
      return;
    }
    setLaeuft(true);
    try {
      const s = await sitzungApi.anlegen({
        conversationId,
        titel: titel.trim(),
        beginn: datum.toISOString(),
        eventId: termin?.id ?? null,
        ort: ort.trim() || null,
        leitungId: leitung || null,
        protokollId: zielAus(protokoll).person,
        protokollAmtId: zielAus(protokoll).amt,
        mehrheit,
      });
      onClose();
      navigate(`/sitzung/${s.id}`);
    } catch (fehler) {
      toast(fehlertext(fehler, tr('Die Sitzung wurde nicht angelegt')), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={tr('Sitzung')}
      actions={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tr('Abbrechen')}
          </button>
          <button type="button" className="btn btn-primary" disabled={laeuft} onClick={anlegen}>
            {tr('Sitzung anlegen')}
          </button>
        </>
      }
    >
      <p className="muted sitzung-hinweis">
        {tr(
          'Alle im Chat können danach Tagesordnungspunkte vorschlagen. In der Sitzung hält die Protokollführung Beschlüsse fest; am Ende entsteht das Protokoll als Notiz und PDF.',
        )}
      </p>
      <div className="field">
        <label htmlFor="sitzung-titel">{tr('Titel')}</label>
        <input
          id="sitzung-titel"
          className="input"
          value={titel}
          maxLength={200}
          placeholder={tr('z. B. Mitgliederversammlung')}
          onChange={(e) => setTitel(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="sitzung-beginn">{tr('Datum und Uhrzeit')}</label>
        <input
          id="sitzung-beginn"
          className="input"
          type="datetime-local"
          value={beginn}
          onChange={(e) => setBeginn(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="sitzung-ort">{tr('Ort (optional)')}</label>
        <input
          id="sitzung-ort"
          className="input"
          value={ort}
          maxLength={200}
          onChange={(e) => setOrt(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="sitzung-leitung">{tr('Sitzungsleitung')}</label>
        <select
          id="sitzung-leitung"
          className="input"
          value={leitung}
          onChange={(e) => setLeitung(e.target.value)}
        >
          {personen.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === ich ? tr('{name} (du)', { name: p.name }) : p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="sitzung-protokoll">{tr('Protokollführung')}</label>
        <select
          id="sitzung-protokoll"
          className="input"
          value={protokoll}
          onChange={(e) => setProtokoll(e.target.value)}
        >
          <option value="">{tr('– später festlegen –')}</option>
          {personen.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === ich ? tr('{name} (du)', { name: p.name }) : p.name}
            </option>
          ))}
          <AmtOptionen chat={conversationId} />
        </select>
      </div>
      <div className="field">
        <label htmlFor="sitzung-mehrheit">{tr('Beschlüsse brauchen')}</label>
        <select
          id="sitzung-mehrheit"
          className="input"
          value={mehrheit}
          onChange={(e) => setMehrheit(e.target.value as Mehrheit)}
        >
          {(Object.keys(MEHRHEIT_TEXT) as Mehrheit[]).map((m) => (
            <option key={m} value={m}>
              {MEHRHEIT_TEXT[m]}
            </option>
          ))}
        </select>
      </div>
      <Link className="list-row" to={`/chats/${conversationId}/sitzungen`} onClick={onClose}>
        <span aria-hidden="true">📚</span>
        <span>{tr('Alle Sitzungen und Beschlüsse dieses Chats')}</span>
      </Link>
    </Sheet>
  );
}
