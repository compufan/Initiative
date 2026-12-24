import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api.js';
import type { MessageRendererProps } from '../types.js';
import { dokumenteApi, type DokumentDto } from './dokumenteApi.js';
import { gebiet, tr } from '../../lib/sprache.js';

/**
 * Die Karte eines Dokuments im Chat. Tippen öffnet den Editor im Vollbild.
 *
 * Titel und Stand kommen frisch vom Server – der Text der Nachricht ist nur
 * für die Suche da (Titel + Auszug).
 */
export function DokumentKarte({ message, isMine }: MessageRendererProps) {
  const navigate = useNavigate();
  const id = message.metadata?.dokumentId ?? null;
  const [dok, setDok] = useState<DokumentDto | null>(null);
  const [fehlt, setFehlt] = useState(false);

  useEffect(() => {
    if (!id) return undefined;
    let aus = false;
    dokumenteApi
      .laden(id)
      .then((d) => !aus && setDok(d))
      .catch((error: unknown) => {
        if (!aus && error instanceof ApiError && error.status === 404) setFehlt(true);
      });
    return () => {
      aus = true;
    };
  }, [id]);

  const tone = isMine ? ' is-mine' : '';
  if (message.deletedAt || !id || fehlt) {
    return (
      <div className={`dok-karte${tone} is-weg`}>
        <span className="dok-karte-symbol" aria-hidden="true">
          📝
        </span>
        <em className="muted">{tr('Dokument nicht mehr verfügbar')}</em>
      </div>
    );
  }
  const titel = dok?.titel ?? message.body?.split('\n')[0] ?? tr('Dokument');
  return (
    <button
      type="button"
      className={`dok-karte${tone}`}
      onClick={() => navigate(`/dokument/${id}`)}
      aria-label={tr('Dokument „{titel}“ öffnen', { titel })}
    >
      <span className="dok-karte-symbol" aria-hidden="true">
        📝
      </span>
      <span className="dok-karte-text">
        <strong className="truncate">{titel}</strong>
        <span className="muted">
          {dok?.gesperrt
            ? dok
              ? tr('Gesperrt · nur lesen · geändert {updatedAt}', {
                  updatedAt: new Date(dok.updatedAt).toLocaleDateString(gebiet()),
                })
              : tr('Gesperrt · nur lesen')
            : dok && !dok.darfSchreiben
              ? dok
                ? tr('Nur lesen · geändert {updatedAt}', {
                    updatedAt: new Date(dok.updatedAt).toLocaleDateString(gebiet()),
                  })
                : tr('Nur lesen')
              : dok
                ? tr('Gemeinsam bearbeiten · geändert {updatedAt}', {
                    updatedAt: new Date(dok.updatedAt).toLocaleDateString(gebiet()),
                  })
                : tr('Gemeinsam bearbeiten')}
        </span>
      </span>
      <span className="dok-karte-pfeil" aria-hidden="true">
        ›
      </span>
    </button>
  );
}
