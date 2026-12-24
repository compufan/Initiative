import { Link } from 'react-router-dom';
import type { MessageRendererProps } from '../types.js';
import { datumText } from './protokoll.js';
import type { SitzungStatus } from './sitzungApi.js';
import { useSitzung } from './useSitzung.js';
import { tr } from '../../lib/sprache.js';

export const STATUS_TEXT: Record<SitzungStatus, string> = {
  vorbereitung: tr('Tagesordnung in Vorbereitung'),
  laufend: tr('Sitzung läuft'),
  beendet: tr('Beendet – Protokoll in Arbeit'),
  freigegeben: tr('Protokoll freigegeben'),
};

/** Die Karte einer Sitzung im Chat – mit Stand und Weg in die Sitzung. */
export function SitzungBubble({ message, isMine }: MessageRendererProps) {
  const id = (message.metadata as { sitzungId?: string }).sitzungId ?? null;
  const { sitzung, fehlt, geloescht } = useSitzung(message.deletedAt ? null : id);
  const ton = isMine ? ' is-mine' : '';

  if (message.deletedAt) {
    return (
      <div
        className={`msg-bubble ${isMine ? 'msg-bubble-mine' : 'msg-bubble-theirs'} msg-bubble-deleted`}
      >
        <em>{tr('Diese Nachricht wurde gelöscht')}</em>
      </div>
    );
  }
  if (!id || fehlt || geloescht) {
    return (
      <div className={`sitzung-karte${ton}`}>
        <strong>{tr('📋 Sitzung')}</strong>
        <p className="muted">{tr('Diese Sitzung gibt es nicht mehr.')}</p>
      </div>
    );
  }
  const tops = sitzung?.tops.filter((t) => t.status === 'angenommen').length ?? 0;
  const vorschlaege = sitzung?.tops.filter((t) => t.status === 'vorgeschlagen').length ?? 0;
  return (
    <div className={`sitzung-karte${ton}`}>
      <div className="sitzung-karte-kopf">
        <span aria-hidden="true">📋</span>
        <strong>
          {sitzung?.titel ?? message.body?.replace(/^📋 Sitzung: /, '') ?? tr('Sitzung')}
        </strong>
      </div>
      {sitzung ? (
        <>
          <div className="muted">{datumText(sitzung.beginn)}</div>
          {sitzung.ort && <div className="muted">{sitzung.ort}</div>}
          <div className="sitzung-karte-stand">
            <span className={`sitzung-status sitzung-status-${sitzung.status}`}>
              {STATUS_TEXT[sitzung.status]}
            </span>
            <span>
              {tops === 1 ? tr('{tops} TOP', { tops }) : tr('{tops} TOPs', { tops })}
              {vorschlaege > 0 && tr(' · {vorschlaege} vorgeschlagen', { vorschlaege })}
              {sitzung.beschluesse.length > 0 &&
                (sitzung.beschluesse.length === 1
                  ? tr(' · {anzahl} Beschluss', { anzahl: sitzung.beschluesse.length })
                  : tr(' · {anzahl} Beschlüsse', { anzahl: sitzung.beschluesse.length }))}
            </span>
          </div>
        </>
      ) : (
        <div className="muted">{tr('wird geladen …')}</div>
      )}
      <Link className="btn btn-sm sitzung-karte-knopf" to={`/sitzung/${id}`}>
        {sitzung?.rechte.vorschlagen ? tr('Öffnen · TOP vorschlagen') : tr('Öffnen')}
      </Link>
    </div>
  );
}
