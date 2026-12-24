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
import { tr } from '../../lib/sprache.js';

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
          toast(errorMessage(error, tr('Fehlermeldungen konnten nicht geladen werden')), 'error');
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
        {tr('Fehlermeldungen')}
      </h2>
      <div className="field">
        <label htmlFor={filterId}>{tr('Zeigen')}</label>
        <select
          id={filterId}
          className="select"
          value={status}
          onChange={(event) => setStatus(event.target.value as FehlerStatus | '')}
        >
          <option value="offen">{tr('Offen')}</option>
          <option value="erledigt">{tr('Erledigt')}</option>
          <option value="">{tr('Alle')}</option>
        </select>
      </div>
      {liste === null && <span className="muted">{tr('Wird geladen …')}</span>}
      {liste?.length === 0 && <span className="muted">{tr('Keine Fehlermeldungen.')}</span>}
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
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function fotoLaden() {
    try {
      const blob = await fehlerApi.bildschirmfoto(meldung.id);
      setFotoUrl(URL.createObjectURL(blob));
    } catch (error) {
      toast(errorMessage(error, tr('Bildschirmfoto konnte nicht geladen werden')), 'error');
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
      toast(errorMessage(error, tr('Chat konnte nicht gestartet werden')), 'error');
    }
  }

  const diagnose = meldung.diagnose ?? {};
  const fehler = (Array.isArray(diagnose.fehler) ? diagnose.fehler : []) as ProtokollEintrag[];

  return (
    <article className="stack hlf-verwaltung" data-testid="fehlermeldung">
      <div className="row row-between">
        <strong>
          {meldung.reporterName ?? tr('Unbekannt')}
          {meldung.reporterUsername ? ` (@${meldung.reporterUsername})` : ''}
        </strong>
        <span className={meldung.status === 'erledigt' ? 'badge hlf-ok' : 'badge'}>
          {meldung.status === 'erledigt' ? tr('Erledigt') : tr('Offen')}
        </span>
      </div>
      <span className="faint" style={{ fontSize: '0.78rem' }}>
        {typeof diagnose.seite === 'string'
          ? typeof diagnose.appStand === 'string'
            ? tr('{datumZeit} · Seite {seite} · App {appStand}', {
                datumZeit: datumZeit(meldung.createdAt),
                seite: diagnose.seite,
                appStand: diagnose.appStand,
              })
            : tr('{datumZeit} · Seite {seite}', {
                datumZeit: datumZeit(meldung.createdAt),
                seite: diagnose.seite,
              })
          : typeof diagnose.appStand === 'string'
            ? tr('{datumZeit} · App {appStand}', {
                datumZeit: datumZeit(meldung.createdAt),
                appStand: diagnose.appStand,
              })
            : `${datumZeit(meldung.createdAt)}`}
      </span>
      <p className="hlf-text">{meldung.beschreibung}</p>
      {meldung.bildschirmfotoId &&
        (fotoUrl ? (
          <img className="hlf-foto-gross" src={fotoUrl} alt={tr('Bildschirmfoto zur Meldung')} />
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => void fotoLaden()}>
            {tr('🖼️ Bildschirmfoto ansehen')}
          </button>
        ))}
      <details className="hlf-details">
        <summary>
          {fehler.length > 0
            ? tr('Gerätedaten und {anzahl} Browserfehler', { anzahl: fehler.length })
            : tr('Gerätedaten')}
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
                  {String(eintrag.zeit ?? '').slice(11, 19)}
                  {eintrag.name}: {eintrag.text}
                  {eintrag.ort ? ` (${eintrag.ort})` : ''}· {eintrag.route}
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
          void speichern({ antwort }, tr('Antwort gespeichert – der Meldende wird benachrichtigt'));
        }}
      >
        <div className="field">
          <label htmlFor={antwortId}>{tr('Antwort an den Meldenden')}</label>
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
            {tr('Antwort speichern')}
          </button>
          {meldung.status === 'offen' ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void speichern({ status: 'erledigt' }, tr('Als erledigt markiert'))}
            >
              {tr('✓ Erledigt')}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void speichern({ status: 'offen' }, tr('Wieder geöffnet'))}
            >
              {tr('Wieder öffnen')}
            </button>
          )}
          {meldung.reporterId !== ich && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void imChat()}>
              {tr('💬 Im Chat schreiben')}
            </button>
          )}
        </div>
      </form>
    </article>
  );
}
