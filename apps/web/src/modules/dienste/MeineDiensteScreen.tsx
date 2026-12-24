import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { conversationTitle } from '../messenger/helpers.js';
import { DienstplanSheet } from './DienstplanSheet.js';
import { diensteApi } from './diensteApi.js';
import { laeuft, tagText, zeitText } from './hilfen.js';
import type { MeineDienste } from './typen.js';
import { tr } from '../../lib/sprache.js';

/** „Meine Dienste“: meine nächsten Dienste über alle Chats, dazu offene Tauschangebote. */
export function MeineDiensteScreen() {
  const myId = useMyId();
  const conversations = useChat((s) => s.conversations);
  const chatNamen = useMemo(
    () => Object.fromEntries(conversations.map((c) => [c.id, conversationTitle(c, myId)])),
    [conversations, myId],
  );
  const [daten, setDaten] = useState<MeineDienste | null>(null);
  const [offen, setOffen] = useState<string | null>(null);

  const laden = useCallback(() => {
    diensteApi
      .meine()
      .then(setDaten)
      .catch((e: unknown) => {
        toast(e instanceof ApiError ? e.message : tr('Dienste nicht erreichbar'), 'error');
        setDaten({ dienste: [], tausche: [] });
      });
  }, []);

  useEffect(() => {
    laden();
    const a = realtime.on('dienstplan.updated', laden);
    const b = realtime.on('dienstplan.deleted', laden);
    const v = realtime.nachVerbindung(laden);
    return () => {
      v();
      a();
      b();
    };
  }, [laden]);

  return (
    <Screen
      title={tr('Meine Dienste')}
      back="/kalender"
      actions={
        <Link to="/aufgaben" className="btn btn-sm">
          {tr('☑️ Aufgaben')}
        </Link>
      }
    >
      {!daten && <p className="muted">{tr('Lädt …')}</p>}
      {daten && daten.tausche.length > 0 && (
        <section className="stack" aria-label={tr('Tauschangebote')}>
          <h3 className="dienst-titel">{tr('Gesucht: Ersatz')}</h3>
          {daten.tausche.map((t) => (
            <button
              key={t.id}
              type="button"
              className="btn btn-block dienst-eintrag"
              onClick={() => setOffen(t.dienstplanId)}
            >
              <span className="dienst-eintrag-name">
                {t.an
                  ? tr('{name}: Anfrage an dich', { name: t.name })
                  : tr('{name}: Wer übernimmt?', { name: t.name })}
              </span>
              <span className="muted">
                {tagText(t.dienstBeginn, t.zeitzone)} · {chatNamen[t.conversationId] ?? ''}
              </span>
            </button>
          ))}
        </section>
      )}
      {daten && daten.dienste.length === 0 && (
        <p className="muted">{tr('Du hast gerade keine Dienste eingeplant.')}</p>
      )}
      {daten && daten.dienste.length > 0 && (
        <ul className="list dienst-liste" aria-label={tr('Meine nächsten Dienste')}>
          {daten.dienste.map((m) => (
            <li key={m.dienst.id}>
              <button
                type="button"
                className="btn btn-block dienst-eintrag"
                onClick={() => setOffen(m.dienst.dienstplanId)}
              >
                <span className="dienst-eintrag-name">
                  {m.name}
                  {laeuft(m.dienst) && <span className="badge badge-accent"> {tr('jetzt')}</span>}
                  {m.dienst.erledigtAt && ' ✓'}
                </span>
                <span className="muted">
                  {zeitText(m.dienst.beginn, m.zeitzone)} · {chatNamen[m.conversationId] ?? ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {offen && (
        <DienstplanSheet
          planId={offen}
          onClose={() => {
            setOffen(null);
            laden();
          }}
        />
      )}
    </Screen>
  );
}
