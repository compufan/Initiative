import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { toast } from '../../state/ui.js';
import { SitzungAnlegenSheet } from './SitzungAnlegenSheet.js';
import { STATUS_TEXT } from './SitzungBubble.js';
import { kurzDatum, stimmenText } from './protokoll.js';
import { sitzungApi, type BeschlussEintragDto, type SitzungKurzDto } from './sitzungApi.js';
import { fehlertext } from './useSitzung.js';
import { tr } from '../../lib/sprache.js';

/**
 * Alle Sitzungen eines Chats und die Beschlusssammlung: jeder Beschluss mit
 * Ergebnis, durchsuchbar und nach Datum eingrenzbar, mit Weg zur Sitzung.
 */
export function SitzungenScreen() {
  const { conversationId = '' } = useParams();
  const chat = useChat((s) => s.conversations.find((c) => c.id === conversationId));
  const [ansicht, setAnsicht] = useState<'sitzungen' | 'beschluesse'>('sitzungen');
  const [sitzungen, setSitzungen] = useState<SitzungKurzDto[] | null>(null);
  const [beschluesse, setBeschluesse] = useState<BeschlussEintragDto[] | null>(null);
  const [suche, setSuche] = useState('');
  const [von, setVon] = useState('');
  const [bis, setBis] = useState('');
  const [neu, setNeu] = useState(false);
  const [stand, setStand] = useState(0);

  useEffect(
    () =>
      realtime.on('meeting.updated', (p) => {
        if (p.conversationId === conversationId) setStand((x) => x + 1);
      }),
    [conversationId],
  );
  useEffect(() => realtime.nachVerbindung(() => setStand((x) => x + 1)), []);

  useEffect(() => {
    let aus = false;
    void sitzungApi
      .imChat(conversationId)
      .then((r) => !aus && setSitzungen(r.items))
      .catch((f: unknown) => toast(fehlertext(f, tr('Sitzungen nicht ladbar')), 'error'));
    return () => {
      aus = true;
    };
  }, [conversationId, stand]);

  useEffect(() => {
    if (ansicht !== 'beschluesse') return undefined;
    let aus = false;
    const zeit = window.setTimeout(() => {
      const tag = (wert: string, plus = 0) => {
        if (!wert) return undefined;
        const d = new Date(`${wert}T00:00:00`);
        d.setDate(d.getDate() + plus);
        return d.toISOString();
      };
      void sitzungApi
        .beschluesse(conversationId, {
          q: suche.trim() || undefined,
          von: tag(von),
          bis: tag(bis, 1),
        })
        .then((r) => !aus && setBeschluesse(r.items))
        .catch((f: unknown) => toast(fehlertext(f, tr('Beschlüsse nicht ladbar')), 'error'));
    }, 250);
    return () => {
      aus = true;
      window.clearTimeout(zeit);
    };
  }, [ansicht, conversationId, suche, von, bis, stand]);

  return (
    <Screen
      title={tr('Sitzungen und Beschlüsse')}
      subtitle={chat?.title ?? undefined}
      back={`/chats/${conversationId}`}
      actions={
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setNeu(true)}>
          {tr('＋ Sitzung')}
        </button>
      }
    >
      <div className="sitzung-reiter" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={ansicht === 'sitzungen'}
          className={`btn btn-sm${ansicht === 'sitzungen' ? ' btn-primary' : ''}`}
          onClick={() => setAnsicht('sitzungen')}
        >
          {tr('Sitzungen')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={ansicht === 'beschluesse'}
          className={`btn btn-sm${ansicht === 'beschluesse' ? ' btn-primary' : ''}`}
          onClick={() => setAnsicht('beschluesse')}
        >
          {tr('Beschlusssammlung')}
        </button>
      </div>
      {ansicht === 'sitzungen' && (
        <>
          {sitzungen?.length === 0 && (
            <div className="empty-state">
              <div className="emoji" aria-hidden="true">
                📋
              </div>
              <p>{tr('Noch keine Sitzung in diesem Chat.')}</p>
            </div>
          )}
          <ul className="list">
            {sitzungen?.map((s) => (
              <li key={s.id}>
                <Link className="list-row sitzung-zeile" to={`/sitzung/${s.id}`}>
                  <span aria-hidden="true">📋</span>
                  <span className="stack">
                    <strong>{s.titel}</strong>
                    <span className="faint">
                      {s.topAnzahl === 1
                        ? s.beschlussAnzahl === 1
                          ? tr(
                              '{kurzDatum} · {STATUS_TEXT} · {topAnzahl} TOP · {beschlussAnzahl} Beschluss',
                              {
                                kurzDatum: kurzDatum(s.beginn),
                                STATUS_TEXT: STATUS_TEXT[s.status],
                                topAnzahl: s.topAnzahl,
                                beschlussAnzahl: s.beschlussAnzahl,
                              },
                            )
                          : tr(
                              '{kurzDatum} · {STATUS_TEXT} · {topAnzahl} TOP · {beschlussAnzahl} Beschlüsse',
                              {
                                kurzDatum: kurzDatum(s.beginn),
                                STATUS_TEXT: STATUS_TEXT[s.status],
                                topAnzahl: s.topAnzahl,
                                beschlussAnzahl: s.beschlussAnzahl,
                              },
                            )
                        : s.beschlussAnzahl === 1
                          ? tr(
                              '{kurzDatum} · {STATUS_TEXT} · {topAnzahl} TOPs · {beschlussAnzahl} Beschluss',
                              {
                                kurzDatum: kurzDatum(s.beginn),
                                STATUS_TEXT: STATUS_TEXT[s.status],
                                topAnzahl: s.topAnzahl,
                                beschlussAnzahl: s.beschlussAnzahl,
                              },
                            )
                          : tr(
                              '{kurzDatum} · {STATUS_TEXT} · {topAnzahl} TOPs · {beschlussAnzahl} Beschlüsse',
                              {
                                kurzDatum: kurzDatum(s.beginn),
                                STATUS_TEXT: STATUS_TEXT[s.status],
                                topAnzahl: s.topAnzahl,
                                beschlussAnzahl: s.beschlussAnzahl,
                              },
                            )}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {ansicht === 'beschluesse' && (
        <>
          <div className="sitzung-filter">
            <input
              className="input"
              type="search"
              aria-label={tr('Beschlüsse durchsuchen')}
              placeholder={tr('Beschlüsse durchsuchen')}
              value={suche}
              onChange={(e) => setSuche(e.target.value)}
            />
            <label>
              {tr('von')}
              <input
                className="input"
                type="date"
                value={von}
                onChange={(e) => setVon(e.target.value)}
              />
            </label>
            <label>
              {tr('bis')}
              <input
                className="input"
                type="date"
                value={bis}
                onChange={(e) => setBis(e.target.value)}
              />
            </label>
          </div>
          {beschluesse?.length === 0 && <p className="muted">{tr('Keine Beschlüsse gefunden.')}</p>}
          <ul className="list">
            {beschluesse?.map((b) => (
              <li key={b.id} className="card sitzung-eintrag">
                <p className="sitzung-text">{b.text}</p>
                <div className={b.ergebnis ? `sitzung-ergebnis is-${b.ergebnis}` : 'faint'}>
                  {stimmenText(b)}
                </div>
                <Link className="faint" to={`/sitzung/${b.meetingId}`}>
                  {tr('{meetingTitel} vom {kurzDatum}{wert}', {
                    meetingTitel: b.meetingTitel,
                    kurzDatum: kurzDatum(b.beginn),
                    wert: b.topTitel ? ` · ${b.topTitel}` : '',
                  })}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {neu && <SitzungAnlegenSheet conversationId={conversationId} onClose={() => setNeu(false)} />}
    </Screen>
  );
}
