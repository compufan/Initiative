import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { dokumenteApi, type DokSortierung, type DokumentDto } from './dokumenteApi.js';
import { DokumentAnlegenSheet } from './DokumentAnlegenSheet.js';
import { gebiet, tr } from '../../lib/sprache.js';

/**
 * Die Dokumente einer Sammlung (bei der Sammlung eines Chats: die des Chats),
 * mit Suche über Titel und Text und Sortierung.
 */
export function DokumenteListe({
  collectionId,
  darfAnlegen,
}: {
  collectionId: string;
  darfAnlegen: boolean;
}) {
  const [liste, setListe] = useState<DokumentDto[] | null>(null);
  const [q, setQ] = useState('');
  const [sortierung, setSortierung] = useState<DokSortierung>('neu');
  const [neu, setNeu] = useState(false);

  useEffect(() => {
    let aus = false;
    const uhr = window.setTimeout(() => {
      dokumenteApi
        .liste({ collectionId, q: q.trim() || undefined, sortierung })
        .then((l) => !aus && setListe(l))
        .catch(() => !aus && setListe([]));
    }, 200);
    return () => {
      aus = true;
      window.clearTimeout(uhr);
    };
  }, [collectionId, q, sortierung]);

  if (liste !== null && liste.length === 0 && !q && !darfAnlegen) return null;

  return (
    <section className="dok-liste" aria-label={tr('Dokumente')}>
      <div className="row row-between" style={{ alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>{tr('Dokumente')}</h3>
        {darfAnlegen && (
          <button type="button" className="btn btn-sm" onClick={() => setNeu(true)}>
            {tr('＋ Dokument')}
          </button>
        )}
      </div>
      {(liste?.length ?? 0) > 3 || q ? (
        <div className="row" style={{ gap: 'var(--space-2)' }}>
          <input
            className="input"
            type="search"
            aria-label={tr('Dokumente durchsuchen')}
            placeholder={tr('Dokumente durchsuchen')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            className="input"
            aria-label={tr('Sortierung')}
            value={sortierung}
            onChange={(e) => setSortierung(e.target.value as DokSortierung)}
            style={{ maxWidth: '10rem' }}
          >
            {q.trim() && <option value="relevanz">{tr('Relevanz')}</option>}
            <option value="neu">{tr('Zuletzt geändert')}</option>
            <option value="alt">{tr('Älteste zuerst')}</option>
            <option value="titel">{tr('Titel A–Z')}</option>
          </select>
        </div>
      ) : null}
      {liste === null ? (
        <p className="muted">{tr('Lädt …')}</p>
      ) : liste.length === 0 ? (
        <p className="muted">{q ? tr('Nichts gefunden.') : tr('Noch keine Dokumente.')}</p>
      ) : (
        <ul className="dok-liste-eintraege">
          {liste.map((d) => (
            <li key={d.id}>
              <Link to={`/dokument/${d.id}`} className="dok-liste-eintrag">
                <span aria-hidden="true">📝</span>
                <span className="truncate">{d.titel}</span>
                <span className="muted">
                  {d.gesperrt ? '🔒 ' : ''}
                  {new Date(d.updatedAt).toLocaleDateString(gebiet())}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {neu && <DokumentAnlegenSheet collectionId={collectionId} onClose={() => setNeu(false)} />}
    </section>
  );
}
