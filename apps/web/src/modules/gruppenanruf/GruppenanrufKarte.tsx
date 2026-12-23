import { useEffect, useState } from 'react';
import type { GruppenanrufKarte as Karte } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import type { MessageRendererProps } from '../types.js';
import { useMyId } from '../../state/session.js';
import { memberName } from '../messenger/helpers.js';
import { beitreten, binDabei, useGruppenanruf, verkleinern } from './gruppenanruf.js';
import { dauer, namensliste } from './logik.js';

/**
 * Die Karte eines Gruppenanrufs im Chat: solange er läuft mit Dauer, wer
 * gerade dabei ist, und „Beitreten“; danach Dauer und wer dabei war.
 */
export function GruppenanrufKarte({ message, conversation }: MessageRendererProps) {
  const karte = (message.metadata as { gruppenanruf?: Karte }).gruppenanruf;
  const myId = useMyId();
  const live = useGruppenanruf((s) => s.laufend[message.conversationId]);
  const dabei = useGruppenanruf(() => binDabei(message.conversationId));
  const laeuft = karte?.status === 'laeuft' && (live === undefined ? true : live?.id === karte.id);
  const [jetzt, setJetzt] = useState(Date.now());
  useEffect(() => {
    if (!laeuft) return undefined;
    const takt = window.setInterval(() => setJetzt(Date.now()), 1000);
    return () => window.clearInterval(takt);
  }, [laeuft]);
  if (!karte) return null;

  const name = (id: string) => {
    if (id === myId) return 'Du';
    const m = conversation?.members.find((x) => x.userId === id);
    return m ? memberName(m) : 'Jemand';
  };
  const art = karte.video ? 'Gruppen-Videoanruf' : 'Gruppenanruf';
  const jetztDabei = laeuft && live ? live.teilnehmer.map((t) => t.userId) : karte.teilnehmer;
  const zeile = laeuft
    ? `läuft · ${dauer((jetzt - Date.parse(karte.begonnenAt)) / 1000)}`
    : karte.teilnehmer.length <= 1
      ? 'niemand ist beigetreten'
      : `${dauer(karte.dauerS ?? 0)} · ${karte.teilnehmer.length} Teilnehmer`;

  return (
    <div className="msg-system ganruf-karte-halter">
      <div
        className={`ganruf-karte${laeuft ? ' ganruf-karte-laeuft' : ''}`}
        data-testid="gruppenanruf-karte"
      >
        <div className="ganruf-karte-kopf">
          <span aria-hidden="true">{karte.video ? '🎥' : '📞'}</span>
          <strong>{art}</strong>
          {karte.verschluesselt && (
            <span title="Ende-zu-Ende verschlüsselt" aria-label="Ende-zu-Ende verschlüsselt">
              🔒
            </span>
          )}
        </div>
        <div className="ganruf-karte-zeile">{zeile}</div>
        {jetztDabei.length > 0 && (
          <div className="ganruf-karte-personen">
            <span className="ganruf-karte-gesichter" aria-hidden="true">
              {jetztDabei.slice(0, 5).map((id) => {
                const m = conversation?.members.find((x) => x.userId === id);
                return (
                  <Avatar
                    key={id}
                    name={name(id)}
                    id={id}
                    url={m?.user.avatarUrl ?? null}
                    size={22}
                  />
                );
              })}
            </span>
            <span>{namensliste(jetztDabei.map(name), 3)}</span>
          </div>
        )}
        {laeuft && (
          <button
            type="button"
            className="btn btn-primary ganruf-karte-knopf"
            onClick={() =>
              dabei ? verkleinern(false) : void beitreten(message.conversationId, karte.video)
            }
          >
            {dabei ? 'Zum Anruf' : 'Beitreten'}
          </button>
        )}
      </div>
    </div>
  );
}
