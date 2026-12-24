import { useCallback, useEffect, useState } from 'react';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { DienstplanFormular } from './DienstplanFormular.js';
import { DienstplanSheet } from './DienstplanSheet.js';
import { diensteApi } from './diensteApi.js';
import { tagText } from './hilfen.js';
import type { DienstplanDto } from './typen.js';
import { tr } from '../../lib/sprache.js';

/**
 * Die Dienstpläne eines Chats in der Chat-Info: je Plan, wer als Nächstes
 * dran ist; antippen öffnet den Plan.
 */
export function DienstplaeneEintrag({ conversationId }: { conversationId: string }) {
  const myId = useMyId();
  const [plaene, setPlaene] = useState<DienstplanDto[] | null>(null);
  const [offen, setOffen] = useState<string | null>(null);
  const [neu, setNeu] = useState(false);

  const laden = useCallback(() => {
    diensteApi
      .imChat(conversationId)
      .then(({ items }) => setPlaene(items))
      .catch(() => setPlaene([]));
  }, [conversationId]);

  useEffect(() => {
    laden();
    const geaendert = (p: { conversationId: string }) => {
      if (p.conversationId === conversationId) laden();
    };
    const a = realtime.on('dienstplan.updated', geaendert);
    const b = realtime.on('dienstplan.deleted', geaendert);
    const v = realtime.nachVerbindung(laden);
    return () => {
      v();
      a();
      b();
    };
  }, [laden, conversationId]);

  const chat = useChat((s) => s.conversations.find((c) => c.id === conversationId) ?? null);
  const namen = (ids: string[]) =>
    ids.length === 0
      ? tr('niemand')
      : ids
          .map((id) =>
            id === myId
              ? tr('du')
              : (chat?.members.find((m) => m.userId === id)?.user.displayName ?? '?'),
          )
          .join(', ');

  return (
    <section className="stack" aria-label={tr('Dienstpläne')}>
      <div className="row-between">
        <strong>{tr('🔁 Dienstpläne')}</strong>
        <button type="button" className="btn btn-sm" onClick={() => setNeu(true)}>
          {tr('＋ Neu')}
        </button>
      </div>
      {plaene && plaene.length === 0 && (
        <p className="muted dienst-hinweis">
          {tr('Noch keine – etwa für Putz-, Fahr- oder Thekendienst.')}
        </p>
      )}
      {plaene?.map((plan) => {
        const naechster = plan.dienste[0];
        const meiner = plan.dienste.find((d) => d.personen.includes(myId));
        return (
          <button
            key={plan.id}
            type="button"
            className="btn btn-block dienst-eintrag"
            onClick={() => setOffen(plan.id)}
          >
            <span className="dienst-eintrag-name">{plan.name}</span>
            <span className="muted">
              {naechster
                ? `${tagText(naechster.beginn, plan.zeitzone)}: ${namen(naechster.personen)}`
                : tr('keine Dienste mehr')}
              {meiner &&
                meiner !== naechster &&
                tr(' · du am {tagText}', { tagText: tagText(meiner.beginn, plan.zeitzone) })}
            </span>
          </button>
        );
      })}
      {offen && <DienstplanSheet planId={offen} onClose={() => setOffen(null)} />}
      {neu && (
        <DienstplanFormular
          conversationId={conversationId}
          onClose={() => setNeu(false)}
          onGespeichert={(p) => {
            laden();
            setOffen(p.id);
          }}
        />
      )}
    </section>
  );
}
