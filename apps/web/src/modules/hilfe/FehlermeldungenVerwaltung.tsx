import { useEffect, useId, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from '../profile/helpers.js';
import { DIAGNOSE_TEXT, wertText } from './diagnose.js';
import { fehlerApi, type FehlerStatus, type FehlermeldungDto } from './fehlerApi.js';
import { datumZeit } from './FehlerMeldenSheet.js';
import type { ProtokollEintrag } from './fehlerProtokoll.js';
import './hilfe.css';

/**
 * Verwaltung → Fehlermeldungen.
 *
 * Was gemeldet wurde, mit den Gerätedaten, die der Meldende vor dem Senden
 * sah, und dem Bildschirmfoto. Antworten geht direkt hier (der Meldende sieht
 * es unter „Meine Fehlermeldungen“ und bekommt eine Mitteilung) oder per
 * Chat.
 */
export function FehlermeldungenVerwaltung() {
  const [status, setStatus] = useState<FehlerStatus | ''>('offen');
  const [liste, setListe] = useState<FehlermeldungDto[] | null>(null);
  const filterId = useId();
  const { hash } = useLocation();
  const geladen = liste !== null;

  // Aus der Mitteilung „Neue Fehlermeldung“ (`/verwaltung#fehlermeldungen`)
  // gleich hierher, sobald die Liste steht.
  useEffect(() => {
    if (hash !== '#fehlermeldungen' || !geladen) return;
    document.getElementById('fehlermeldungen')?.scrollIntoView({ block: 'start' });
  }, [hash, geladen]);

  useEffect(() => {
    let weg = false;
    setListe(null);
    fehlerApi
      .alle(status || undefined)
      .then(({ items }) => {
        if (!weg) setListe(items);
      })
      .catch((error) => {
        if (!weg) {
          setListe([]);
          toast(errorMessage(error, 'Fehlermeldungen konnten nicht geladen werden'), 'error');
        }
      });
    return () => {
      weg = true;
    };
  }, [status]);

  function ersetzt(neu: FehlermeldungDto) {
    setListe((alt) =>
      (alt ?? [])
        .map((eintrag) => (eintrag.id === neu.id ? neu : eintrag))
        .filter((eintrag) => !status || eintrag.status === status),
    );
  }

  return (
    <section className="card stack" id="fehlermeldungen" aria-labelledby="adm-fehler-titel">
      <h2 id="adm-fehler-titel" className="card-title">
        Fehlermeldungen
      </h2>
      <div className="field">
        <label htmlFor={filterId}>Zeigen</label>
        <select
          id={filterId}
          className="select"
          value={status}
          onChange={(event) => setStatus(event.target.value as FehlerStatus | '')}
        >
          <option value="offen">Offen</option>
          <option value="erledigt">Erledigt</option>
          <option value="">Alle</option>
        </select>
      </div>
      {liste === null && <span className="muted">Wird geladen …</span>}
      {liste?.length === 0 && <span className="muted">Keine Fehlermeldungen.</span>}
      {liste?.map((meldung) => (
        <FehlerZeile key={meldung.id} meldung={meldung} onGeaendert={ersetzt} />
      ))}
    </section>
  );
}

function FehlerZeile({
  meldung,
  onGeaendert,
}: {
  meldung: FehlermeldungDto;
  onGeaendert: (meldung: FehlermeldungDto) => void;
}) {
  const navigate = useNavigate();
  const ich = useSession((state) => state.user?.id);
  const [antwort, setAntwort] = useState(meldung.antwort ?? '');
  const [busy, setBusy] = useState(false);
  const [fotoUrl, setFotoUrl] = useState<string | null>(null);
  const antwortId = useId();

  useEffect(
    () => () => {
      if (fotoUrl) URL.revokeObjectURL(fotoUrl);
    },
    [fotoUrl],
  );

  async function speichern(teil: { status?: FehlerStatus; antwort?: string }, meldungText: string) {
    setBusy(true);
    try {
      onGeaendert(await fehlerApi.bearbeiten(meldung.id, teil));
      toast(meldungText, 'success');
    } catch (error) {
      toast(errorMessage(error, 'Speichern fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function fotoLaden() {
    try {
      const blob = await fehlerApi.bildschirmfoto(meldung.id);
      setFotoUrl(URL.createObjectURL(blob));
    } catch (error) {
      toast(errorMessage(error, 'Bildschirmfoto konnte nicht geladen werden'), 'error');
    }
  }

  async function imChat() {
    try {
      const chat = await api.conversations.create({
        type: 'direct',
        memberIds: [meldung.reporterId],
      });
      useChat.getState().upsertConversation(chat);
      navigate(`/chats/${chat.id}`);
    } catch (error) {
      toast(errorMessage(error, 'Chat konnte nicht gestartet werden'), 'error');
    }
  }

  const diagnose = meldung.diagnose ?? {};
  const fehler = (Array.isArray(diagnose.fehler) ? diagnose.fehler : []) as ProtokollEintrag[];

  return (
    <article className="stack hlf-verwaltung" data-testid="fehlermeldung">
      <div className="row row-between">
        <strong>
          {meldung.reporterName ?? 'Unbekannt'}
          {meldung.reporterUsername ? ` (@${meldung.reporterUsername})` : ''}
        </strong>
        <span className={meldung.status === 'erledigt' ? 'badge hlf-ok' : 'badge'}>
          {meldung.status === 'erledigt' ? 'Erledigt' : 'Offen'}
        </span>
      </div>
      <span className="faint" style={{ fontSize: '0.78rem' }}>
        {datumZeit(meldung.createdAt)}
        {typeof diagnose.seite === 'string' ? ` · Seite ${diagnose.seite}` : ''}
        {typeof diagnose.appStand === 'string' ? ` · App ${diagnose.appStand}` : ''}
      </span>
      <p className="hlf-text">{meldung.beschreibung}</p>

      {meldung.bildschirmfotoId &&
        (fotoUrl ? (
          <img className="hlf-foto-gross" src={fotoUrl} alt="Bildschirmfoto zur Meldung" />
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => void fotoLaden()}>
            🖼️ Bildschirmfoto ansehen
          </button>
        ))}

      <details className="hlf-details">
        <summary>
          Gerätedaten{fehler.length > 0 ? ` und ${fehler.length} Browserfehler` : ''}
        </summary>
        <dl className="hlf-liste">
          {(Object.keys(DIAGNOSE_TEXT) as (keyof typeof DIAGNOSE_TEXT)[])
            .filter((key) => diagnose[key] !== undefined)
            .map((key) => (
              <div key={key}>
                <dt>{DIAGNOSE_TEXT[key]}</dt>
                <dd>{wertText(diagnose[key])}</dd>
              </div>
            ))}
        </dl>
        {fehler.length > 0 && (
          <ol className="hlf-fehler">
            {fehler.map((eintrag, index) => (
              <li key={`${eintrag.zeit}-${index}`}>
                <code>
                  {String(eintrag.zeit ?? '').slice(11, 19)} {eintrag.name}: {eintrag.text}
                  {eintrag.ort ? ` (${eintrag.ort})` : ''} · {eintrag.route}
                </code>
              </li>
            ))}
          </ol>
        )}
      </details>

      <form
        className="stack"
        style={{ gap: 'var(--space-2)' }}
        onSubmit={(event) => {
          event.preventDefault();
          void speichern({ antwort }, 'Antwort gespeichert – der Meldende wird benachrichtigt');
        }}
      >
        <div className="field">
          <label htmlFor={antwortId}>Antwort an den Meldenden</label>
          <textarea
            id={antwortId}
            className="input"
            rows={2}
            maxLength={2000}
            value={antwort}
            onChange={(event) => setAntwort(event.target.value)}
          />
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-sm" disabled={busy}>
            Antwort speichern
          </button>
          {meldung.status === 'offen' ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void speichern({ status: 'erledigt' }, 'Als erledigt markiert')}
            >
              ✓ Erledigt
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void speichern({ status: 'offen' }, 'Wieder geöffnet')}
            >
              Wieder öffnen
            </button>
          )}
          {meldung.reporterId !== ich && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void imChat()}>
              💬 Im Chat schreiben
            </button>
          )}
        </div>
      </form>
    </article>
  );
}
