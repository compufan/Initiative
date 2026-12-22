import { Link } from 'react-router-dom';
import type { MessageRendererProps } from '../types.js';
import { datumText } from './protokoll.js';
import type { SitzungStatus } from './sitzungApi.js';
import { useSitzung } from './useSitzung.js';

export const STATUS_TEXT: Record<SitzungStatus, string> = {
  vorbereitung: 'Tagesordnung in Vorbereitung',
  laufend: 'Sitzung läuft',
  beendet: 'Beendet – Protokoll in Arbeit',
  freigegeben: 'Protokoll freigegeben',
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
        <em>Diese Nachricht wurde gelöscht</em>
      </div>
    );
  }
  if (!id || fehlt || geloescht) {
    return (
      <div className={`sitzung-karte${ton}`}>
        <strong>📋 Sitzung</strong>
        <p className="muted">Diese Sitzung gibt es nicht mehr.</p>
      </div>
    );
  }
  const tops = sitzung?.tops.filter((t) => t.status === 'angenommen').length ?? 0;
  const vorschlaege = sitzung?.tops.filter((t) => t.status === 'vorgeschlagen').length ?? 0;
  return (
    <div className={`sitzung-karte${ton}`}>
      <div className="sitzung-karte-kopf">
        <span aria-hidden="true">📋</span>
        <strong>{sitzung?.titel ?? message.body?.replace(/^📋 Sitzung: /, '') ?? 'Sitzung'}</strong>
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
              {tops} TOP{tops === 1 ? '' : 's'}
              {vorschlaege > 0 && ` · ${vorschlaege} vorgeschlagen`}
              {sitzung.beschluesse.length > 0 &&
                ` · ${sitzung.beschluesse.length} Beschl${sitzung.beschluesse.length === 1 ? 'uss' : 'üsse'}`}
            </span>
          </div>
        </>
      ) : (
        <div className="muted">wird geladen …</div>
      )}
      <Link className="btn btn-sm sitzung-karte-knopf" to={`/sitzung/${id}`}>
        {sitzung?.rechte.vorschlagen ? 'Öffnen · TOP vorschlagen' : 'Öffnen'}
      </Link>
    </div>
  );
}
