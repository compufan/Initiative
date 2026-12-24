import { useEffect, useId, useState } from 'react';
import { uuidv7, type ConversationDto } from '@initiative/shared';

import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { ApiError } from '../../lib/api.js';
import {
  BETREFF_MAX,
  TEXT_MAX,
  empfaengerText,
  rundmailApi,
  rundmailFehler,
  verbleibendText,
  type RundmailUebersicht,
  type RundmailVorschau,
} from '../../lib/rundmail.js';
import { toast } from '../../state/ui.js';
import { senderName } from './helpers.js';
import { Toggle } from '../profile/Toggle.js';
import './strang.css';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * ⋮ → „Rundmail an alle“: eine Ankündigung per Mail an die Mitglieder der
 * Gruppe – für alle, die die App selten öffnen. Erst die Vorschau (mit der
 * Zahl der Empfänger), dann senden; darunter, was zuletzt hinausging.
 */
export function RundmailSheet({
  open,
  conversation,
  onClose,
}: {
  open: boolean;
  conversation: ConversationDto | null;
  onClose: () => void;
}) {
  return (
    <Sheet open={open && conversation != null} onClose={onClose} title={tr('Rundmail an alle')}>
      {open && conversation && <RundmailInhalt conversation={conversation} onClose={onClose} />}
    </Sheet>
  );
}

function RundmailInhalt({
  conversation,
  onClose,
}: {
  conversation: ConversationDto;
  onClose: () => void;
}) {
  const conversationId = conversation.id;
  const betreffId = useId();
  const textId = useId();
  const [stand, setStand] = useState<RundmailUebersicht | null>(null);
  const [betreff, setBetreff] = useState('');
  const [text, setText] = useState('');
  const [alsNachricht, setAlsNachricht] = useState(false);
  const [klartext, setKlartext] = useState(false);
  const [vorschau, setVorschau] = useState<RundmailVorschau | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  // Eine Kennung je Rundmail: Ein Neuversuch nach Netzfehler verschickt nichts doppelt.
  const [kennung, setKennung] = useState(() => uuidv7());

  async function laden() {
    try {
      setStand(await rundmailApi.uebersicht(conversationId));
    } catch (error) {
      toast(
        error instanceof ApiError && error.status === 403
          ? tr('Rundmails schicken nur Admins der Gruppe')
          : tr('Rundmails konnten nicht geladen werden'),
        'error',
      );
      onClose();
    }
  }

  useEffect(() => {
    void laden();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  if (!stand) {
    return (
      <div className="msg-loader">
        <Spinner label={tr('Rundmails werden geladen')} />
      </div>
    );
  }

  const fehler = rundmailFehler(betreff, text, stand.verschluesselt, klartext);
  const gesperrt = !stand.mailAktiv || stand.verbleibend <= 0;

  async function zeigen() {
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    setLaeuft(true);
    try {
      setVorschau(await rundmailApi.vorschau(conversationId, { betreff, text }));
    } catch {
      toast(tr('Die Vorschau hat nicht geklappt'), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  async function senden() {
    setLaeuft(true);
    try {
      const eintrag = await rundmailApi.senden(conversationId, {
        id: kennung,
        betreff,
        text,
        alsNachricht: alsNachricht && !stand!.verschluesselt,
        klartextBestaetigt: stand!.verschluesselt && klartext,
      });
      toast(
        eintrag.empfaenger === 1
          ? tr('Rundmail an 1 Mitglied verschickt')
          : tr('Rundmail an {empfaenger} Mitglieder verschickt', {
              empfaenger: eintrag.empfaenger,
            }),
        'success',
      );
      setBetreff('');
      setText('');
      setAlsNachricht(false);
      setKlartext(false);
      setVorschau(null);
      setKennung(uuidv7());
      await laden();
    } catch (error) {
      toast(
        error instanceof ApiError && error.status === 429
          ? tr('Für heute sind keine Rundmails mehr frei')
          : error instanceof ApiError
            ? error.message
            : tr('Die Rundmail ging nicht hinaus'),
        'error',
      );
    } finally {
      setLaeuft(false);
    }
  }

  if (vorschau) {
    return (
      <div className="stack rundmail" data-testid="rundmail-vorschau">
        <p className="muted">
          {tr('So kommt sie an – {empfaengerText}, als Absender „{title}“.', {
            empfaengerText: empfaengerText(vorschau.empfaenger, stand.nichtErreichbar),
            title: conversation.title ?? tr('Gruppe'),
          })}
        </p>
        <div className="card rundmail-vorschau">
          <strong>{vorschau.betreff}</strong>
          <pre className="rundmail-text">{vorschau.text}</pre>
        </div>
        <p className="faint">{verbleibendText(vorschau.verbleibend, stand.jeTag)}</p>
        <div className="row" style={{ gap: 'var(--space-2)' }}>
          <button type="button" className="btn" onClick={() => setVorschau(null)}>
            {tr('Zurück')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ flex: 1 }}
            disabled={laeuft || gesperrt || vorschau.empfaenger === 0}
            onClick={() => void senden()}
          >
            {laeuft ? tr('Sende …') : tr('Jetzt senden')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack rundmail">
      <p className="muted">
        {tr(
          'Eine Ankündigung per Mail an die Mitglieder – {empfaengerText}. Jeder kann Rundmails abbestellen (Link in der Mail, Einstellungen → E-Mails).',
          { empfaengerText: empfaengerText(stand.empfaenger, stand.nichtErreichbar) },
        )}
      </p>
      {!stand.mailAktiv && (
        <p className="card rundmail-warnung">
          {tr(
            'Auf diesem Server ist der Mailversand ausgeschaltet. Ein Server-Admin kann ihn in der Verwaltung einrichten.',
          )}
        </p>
      )}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void zeigen();
        }}
      >
        <div className="field">
          <label htmlFor={betreffId}>{tr('Betreff')}</label>
          <input
            id={betreffId}
            className="input"
            value={betreff}
            maxLength={BETREFF_MAX}
            required
            onChange={(event) => setBetreff(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={textId}>{tr('Text')}</label>
          <textarea
            id={textId}
            className="textarea"
            rows={6}
            value={text}
            maxLength={TEXT_MAX}
            required
            onChange={(event) => setText(event.target.value)}
          />
          <span className="faint" style={{ fontSize: '0.75rem' }}>
            {text.length} / {TEXT_MAX}
          </span>
        </div>
        {stand.verschluesselt ? (
          <label className="card rundmail-warnung rundmail-bestaetigen">
            <input
              type="checkbox"
              checked={klartext}
              onChange={(event) => setKlartext(event.target.checked)}
            />
            <span>
              {trx(
                '<b>Dieser Chat ist Ende-zu-Ende-verschlüsselt.</b> Eine Rundmail geht trotzdem <b>unverschlüsselt</b> an den Server und per Mail hinaus. Ich bestätige das für diesen Text.',
                { b: (x) => <strong>{x}</strong> },
              )}
            </span>
          </label>
        ) : (
          <label className="strang-auch" style={{ paddingInline: 0 }}>
            <input
              type="checkbox"
              checked={alsNachricht}
              onChange={(event) => setAlsNachricht(event.target.checked)}
            />
            <span>{tr('Auch angeheftet im Chat zeigen')}</span>
          </label>
        )}
        <p className="faint">{verbleibendText(stand.verbleibend, stand.jeTag)}</p>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={laeuft || gesperrt || fehler != null}
        >
          {laeuft ? tr('Lade Vorschau …') : tr('Vorschau')}
        </button>
      </form>
      {stand.protokoll.length > 0 && (
        <section className="stack" aria-label={tr('Zuletzt verschickt')}>
          <h3 className="rundmail-titel">{tr('Zuletzt verschickt')}</h3>
          <ul className="list rundmail-protokoll">
            {stand.protokoll.map((eintrag) => (
              <li key={eintrag.id} className="list-row rundmail-eintrag">
                <span className="rundmail-eintrag-kopf">
                  <strong>{eintrag.betreff}</strong>
                  <span className="faint">
                    {new Date(eintrag.createdAt).toLocaleString(gebiet(), {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </span>
                </span>
                <span className="faint">
                  {eintrag.klartextBestaetigt
                    ? tr('{wert} · an {empfaenger} · unverschlüsselt bestätigt', {
                        wert: eintrag.absenderId
                          ? senderName(conversation, eintrag.absenderId)
                          : tr('Gelöschtes Konto'),
                        empfaenger: eintrag.empfaenger,
                      })
                    : tr('{wert} · an {empfaenger}', {
                        wert: eintrag.absenderId
                          ? senderName(conversation, eintrag.absenderId)
                          : tr('Gelöschtes Konto'),
                        empfaenger: eintrag.empfaenger,
                      })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * Gruppenverwaltung → Mitteilungen: Rundmails dieser Gruppe bekommen oder
 * nicht (für alle Gruppen: Einstellungen → E-Mails).
 */
export function RundmailAbo({ conversationId }: { conversationId: string }) {
  const [an, setAn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let aktiv = true;
    rundmailApi
      .abo(conversationId)
      .then((abo) => {
        if (aktiv) setAn(abo.an);
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [conversationId]);

  if (an == null) return null;
  return (
    <Toggle
      label={tr('Rundmails per E-Mail')}
      description={tr(
        'Ankündigungen der Admins dieser Gruppe zusätzlich per Mail – nur an eine bestätigte Adresse',
      )}
      checked={an}
      busy={busy}
      onChange={(neu) => {
        setBusy(true);
        rundmailApi
          .aboSetzen(conversationId, neu)
          .then((abo) => {
            setAn(abo.an);
            toast(
              abo.an ? tr('Rundmails an') : tr('Keine Rundmails mehr aus dieser Gruppe'),
              'success',
            );
          })
          .catch(() => toast(tr('Ändern fehlgeschlagen'), 'error'))
          .finally(() => setBusy(false));
      }}
    />
  );
}
