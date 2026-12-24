import { useEffect, useMemo, useState } from 'react';
import type { CalendarEventDto } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError, api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import type { ComposerActionProps } from '../types.js';
import { amtText } from '../aemter/logik.js';
import { useAemter } from '../aemter/useAemter.js';
import { diensteApi } from './diensteApi.js';
import {
  ERINNERN_OPTIONEN,
  RHYTHMEN,
  WOCHENTAGE,
  datumFeld,
  eingabeAus,
  formularFehler,
  uhrzeitFeld,
  verschieben,
  type Formular,
} from './hilfen.js';
import type { DienstplanDto, DienstplanEingabe } from './typen.js';
import { tr } from '../../lib/sprache.js';

function geraeteZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function heute(): string {
  return datumFeld(new Date().toISOString(), geraeteZone() ?? 'Europe/Berlin');
}

function ausPlan(plan: DienstplanDto): Formular {
  const byday = /BYDAY=([A-Z,]+)/.exec(plan.rrule ?? '')?.[1];
  const intervall = Number(/INTERVAL=(\d+)/.exec(plan.rrule ?? '')?.[1] ?? 1);
  return {
    name: plan.name,
    personen: plan.personen
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((p) => p.userId),
    art: plan.art,
    wochentage: byday ? byday.split(',') : [],
    alleNWochen: intervall,
    eventId: plan.eventId ?? '',
    startDatum: datumFeld(plan.beginn, plan.zeitzone),
    uhrzeit: uhrzeitFeld(plan.beginn, plan.zeitzone),
    endDatum: plan.ende ? datumFeld(plan.ende, plan.zeitzone) : '',
    plaetze: plan.plaetze,
    erinnernStd: plan.erinnernStd,
    karte: plan.karte,
  };
}

interface Props {
  conversationId: string;
  /** Bearbeiten statt anlegen. */
  plan?: DienstplanDto;
  onClose: () => void;
  onGespeichert?: (plan: DienstplanDto) => void;
}

/** Composer-Aktion „Dienstplan“. */
export function DienstplanAnlegen({ conversationId, onClose }: ComposerActionProps) {
  return <DienstplanFormular conversationId={conversationId} onClose={onClose} />;
}

/**
 * Dienstplan anlegen oder ändern: Name, Personen (Reihenfolge mit ↑/↓),
 * Rhythmus, Personen je Dienst, Beginn, optionales Ende, Erinnerung, Karte.
 */
export function DienstplanFormular({ conversationId, plan, onClose, onGespeichert }: Props) {
  const myId = useMyId();
  const chat = useChat((s) => s.conversations.find((c) => c.id === conversationId) ?? null);
  const [f, setF] = useState<Formular>(() =>
    plan
      ? ausPlan(plan)
      : {
          name: '',
          personen: myId ? [myId] : [],
          art: 'woechentlich',
          wochentage: [],
          alleNWochen: 1,
          eventId: '',
          startDatum: heute(),
          uhrzeit: '09:00',
          endDatum: '',
          plaetze: 1,
          erinnernStd: 24,
          karte: true,
        },
  );
  const [verwaltungAmt, setVerwaltungAmt] = useState(plan?.verwaltungAmtId ?? '');
  const { aemter } = useAemter(conversationId);
  const [speichern, setSpeichern] = useState(false);
  const [serien, setSerien] = useState<CalendarEventDto[]>([]);
  const mitglieder = chat?.members ?? [];
  const name = (id: string) =>
    mitglieder.find((m) => m.userId === id)?.user.displayName ?? tr('Unbekannt');

  useEffect(() => {
    if (f.art !== 'termine') return;
    const ab = new Date();
    const bis = new Date(ab.getTime() + 365 * 86_400_000);
    api.calendar
      .events({ from: ab.toISOString(), to: bis.toISOString(), conversationId })
      .then(({ items }) => {
        const gesehen = new Set<string>();
        setSerien(items.filter((e) => e.rrule && !gesehen.has(e.id) && (gesehen.add(e.id), true)));
      })
      .catch(() => setSerien([]));
  }, [f.art, conversationId]);

  const nichtDabei = useMemo(
    () => mitglieder.filter((m) => !f.personen.includes(m.userId)),
    [mitglieder, f.personen],
  );

  function setze(teil: Partial<Formular>) {
    setF((alt) => ({ ...alt, ...teil }));
  }

  async function absenden() {
    const fehler = formularFehler(f);
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    setSpeichern(true);
    try {
      const eingabe: DienstplanEingabe = eingabeAus(f, plan?.zeitzone ?? geraeteZone());
      if (verwaltungAmt !== (plan?.verwaltungAmtId ?? '')) {
        eingabe.verwaltungAmtId = verwaltungAmt || null;
      }
      const gespeichert = plan
        ? await diensteApi.aendern(plan.id, eingabe)
        : await diensteApi.anlegen({ ...eingabe, conversationId });
      toast(plan ? tr('Dienstplan gespeichert') : tr('Dienstplan angelegt'), 'success');
      onGespeichert?.(gespeichert);
      onClose();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : tr('Speichern fehlgeschlagen'), 'error');
    } finally {
      setSpeichern(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={plan ? tr('Dienstplan bearbeiten') : tr('Dienstplan')}
      actions={
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={speichern}
          onClick={() => void absenden()}
        >
          {plan ? tr('Speichern') : tr('Anlegen')}
        </button>
      }
    >
      <div className="field">
        <label htmlFor="dienst-name">{tr('Name')}</label>
        <input
          id="dienst-name"
          className="input"
          value={f.name}
          maxLength={80}
          placeholder={tr('Putzdienst, Fahrdienst, Thekendienst …')}
          onChange={(e) => setze({ name: e.target.value })}
        />
      </div>
      <div className="field">
        <span className="dienst-label">{tr('Wer ist dabei – in dieser Reihenfolge')}</span>
        <ol className="dienst-personen" aria-label={tr('Personen im Plan')}>
          {f.personen.map((id, i) => (
            <li key={id} className="dienst-person">
              <Avatar name={name(id)} id={id} url={null} size={28} />
              <span className="dienst-person-name">{name(id)}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={tr('{name} nach oben', { name: name(id) })}
                disabled={i === 0}
                onClick={() => setze({ personen: verschieben(f.personen, i, i - 1) })}
              >
                ↑
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={tr('{name} nach unten', { name: name(id) })}
                disabled={i === f.personen.length - 1}
                onClick={() => setze({ personen: verschieben(f.personen, i, i + 1) })}
              >
                ↓
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={tr('{name} entfernen', { name: name(id) })}
                onClick={() => setze({ personen: f.personen.filter((p) => p !== id) })}
              >
                ✕
              </button>
            </li>
          ))}
        </ol>
        {nichtDabei.length > 0 && (
          <div className="dienst-chips" aria-label={tr('Hinzufügen')}>
            {nichtDabei.map((m) => (
              <button
                key={m.userId}
                type="button"
                className="cal-chip"
                onClick={() => setze({ personen: [...f.personen, m.userId] })}
              >
                ＋ {m.user.displayName}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="field">
        <span className="dienst-label">{tr('Rhythmus')}</span>
        <div className="dienst-chips" role="radiogroup" aria-label={tr('Rhythmus')}>
          {RHYTHMEN.map((r) => (
            <button
              key={r.art}
              type="button"
              role="radio"
              aria-checked={f.art === r.art}
              className={`cal-chip ${f.art === r.art ? 'is-active' : ''}`}
              onClick={() => setze({ art: r.art })}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      {f.art === 'woechentlich' && (
        <>
          <div className="dienst-chips" aria-label={tr('Wochentage')}>
            {WOCHENTAGE.map((t) => {
              const an = f.wochentage.includes(t.code);
              return (
                <button
                  key={t.code}
                  type="button"
                  aria-pressed={an}
                  className={`cal-chip ${an ? 'is-active' : ''}`}
                  onClick={() =>
                    setze({
                      wochentage: an
                        ? f.wochentage.filter((x) => x !== t.code)
                        : WOCHENTAGE.map((w) => w.code).filter(
                            (c) => c === t.code || f.wochentage.includes(c),
                          ),
                    })
                  }
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <p className="muted dienst-hinweis">{tr('Ohne Auswahl: der Wochentag des Beginns.')}</p>
          <div className="field">
            <label htmlFor="dienst-wochen">{tr('Alle … Wochen')}</label>
            <select
              id="dienst-wochen"
              className="select"
              value={f.alleNWochen}
              onChange={(e) => setze({ alleNWochen: Number(e.target.value) })}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? tr('jede Woche') : tr('alle {n} Wochen', { n })}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      {f.art === 'termine' ? (
        <div className="field">
          <label htmlFor="dienst-serie">{tr('Terminserie')}</label>
          <select
            id="dienst-serie"
            className="select"
            value={f.eventId}
            onChange={(e) => setze({ eventId: e.target.value })}
          >
            <option value="">{tr('– wählen –')}</option>
            {serien.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
          </select>
          {serien.length === 0 && (
            <p className="muted dienst-hinweis">
              {tr('In diesem Chat gibt es keine wiederkehrenden Termine.')}
            </p>
          )}
        </div>
      ) : (
        <div className="dienst-zeile">
          <div className="field">
            <label htmlFor="dienst-start">
              {f.art === 'monatlich' ? tr('Ab (Tag im Monat)') : tr('Ab')}
            </label>
            <input
              id="dienst-start"
              type="date"
              className="input"
              value={f.startDatum}
              onChange={(e) => setze({ startDatum: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="dienst-uhrzeit">{tr('Beginn')}</label>
            <input
              id="dienst-uhrzeit"
              type="time"
              className="input"
              value={f.uhrzeit}
              onChange={(e) => setze({ uhrzeit: e.target.value })}
            />
          </div>
        </div>
      )}
      <div className="dienst-zeile">
        <div className="field">
          <label htmlFor="dienst-ende">{tr('Bis (optional)')}</label>
          <input
            id="dienst-ende"
            type="date"
            className="input"
            value={f.endDatum}
            onChange={(e) => setze({ endDatum: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="dienst-plaetze">{tr('Personen je Dienst')}</label>
          <input
            id="dienst-plaetze"
            type="number"
            min={1}
            max={20}
            className="input"
            value={f.plaetze}
            onChange={(e) => setze({ plaetze: Math.max(1, Number(e.target.value) || 1) })}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="dienst-erinnern">{tr('Erinnerung an die Diensthabenden')}</label>
        <select
          id="dienst-erinnern"
          className="select"
          value={f.erinnernStd ?? ''}
          onChange={(e) => setze({ erinnernStd: e.target.value ? Number(e.target.value) : null })}
        >
          {ERINNERN_OPTIONEN.map((o) => (
            <option key={o.label} value={o.std ?? ''}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <label className="dienst-schalter">
        <span>
          {tr('Karte im Chat zu Beginn')}
          <span className="muted dienst-hinweis"> {tr('– „Diese Woche: Anna, Bodo“')}</span>
        </span>
        <input
          type="checkbox"
          checked={f.karte}
          onChange={(e) => setze({ karte: e.target.checked })}
        />
      </label>
      {/* „An ein Amt statt an Personen“: Verwalten darf, wer es gerade hat. */}
      {aemter.length > 0 && (
        <div className="field">
          <label htmlFor="dienst-verwaltung">{tr('Verwalten dürfen außerdem')}</label>
          <select
            id="dienst-verwaltung"
            className="select"
            value={verwaltungAmt}
            onChange={(e) => setVerwaltungAmt(e.target.value)}
          >
            <option value="">{tr('– nur wer den Plan angelegt hat und Admins –')}</option>
            {aemter.map((amt) => (
              <option key={amt.id} value={amt.id}>
                {tr('{amtText} – wer es gerade hat', { amtText: amtText(amt) })}
              </option>
            ))}
          </select>
        </div>
      )}
    </Sheet>
  );
}
