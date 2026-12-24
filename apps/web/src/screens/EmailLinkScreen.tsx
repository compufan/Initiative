import { ohneInstanzPfad } from '../lib/instanz.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api.js';
import { useSession } from '../state/session.js';
import { tr } from '../lib/sprache.js';

/** Welche Link-Seite gerade offen ist – aus Pfad und Fragment. */
export interface EmailLink {
  art: 'bestaetigen' | 'passwort';
  token: string;
}

/**
 * Erkennt `/email-bestaetigen#t=…` und `/passwort-neu#t=…`.
 *
 * Der Token steht im Fragment, weil der Browser das nie an einen Server
 * schickt – er landet so in keinem Zugriffsprotokoll. Gelesen wird er einmal
 * beim Start; danach räumt `linkVerlassen` die Adresse wieder auf.
 */
export function emailLinkErkennen(ort: Location = window.location): EmailLink | null {
  const token = new URLSearchParams(ort.hash.replace(/^#/, '')).get('t');
  if (!token) return null;
  const pfad = ohneInstanzPfad(ort.pathname);
  if (pfad === '/email-bestaetigen') return { art: 'bestaetigen', token };
  if (pfad === '/passwort-neu') return { art: 'passwort', token };
  return null;
}

/** Die Seite hinter den Links aus den Mails – mit und ohne Anmeldung. */
export function EmailLinkScreen({ link, onFertig }: { link: EmailLink; onFertig: () => void }) {
  const [zustand, setZustand] = useState<'laeuft' | 'fertig' | 'fehler' | 'eingabe'>(
    link.art === 'bestaetigen' ? 'laeuft' : 'eingabe',
  );
  const [meldung, setMeldung] = useState('');
  const [passwort, setPasswort] = useState('');
  const [wiederholung, setWiederholung] = useState('');
  const [busy, setBusy] = useState(false);
  const gestartet = useRef(false);

  useEffect(() => {
    if (link.art !== 'bestaetigen' || gestartet.current) return;
    // Einmal, auch unter StrictMode: Der Token gilt nur einmal.
    gestartet.current = true;
    void (async () => {
      try {
        const antwort = await api.auth.emailBestaetigen(link.token);
        setMeldung(tr('Deine Adresse {email} ist bestätigt.', { email: antwort.email }));
        setZustand('fertig');
        if (useSession.getState().status === 'authenticated') {
          void useSession.getState().refreshUser();
        }
      } catch (fehler) {
        setMeldung(
          fehler instanceof ApiError
            ? fehler.message
            : tr('Das hat nicht geklappt. Versuch es erneut.'),
        );
        setZustand('fehler');
      }
    })();
  }, [link]);

  async function neuesPasswort(event: FormEvent) {
    event.preventDefault();
    if (passwort !== wiederholung) {
      setMeldung(tr('Die beiden Passwörter sind nicht gleich.'));
      return;
    }
    setBusy(true);
    setMeldung('');
    try {
      await api.auth.passwortNeu({ token: link.token, newPassword: passwort });
      setMeldung(
        tr('Neues Passwort gesetzt. Alle Geräte wurden abgemeldet – melde dich jetzt neu an.'),
      );
      setZustand('fertig');
    } catch (fehler) {
      setMeldung(
        fehler instanceof ApiError
          ? fehler.message
          : tr('Das hat nicht geklappt. Versuch es erneut.'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell" style={{ justifyContent: 'center' }}>
      <div className="page-body" style={{ maxWidth: 420, width: '100%', margin: '0 auto' }}>
        <div className="card stack">
          <h1 style={{ margin: 0, fontSize: '1.3rem' }}>
            {link.art === 'bestaetigen' ? tr('E-Mail-Adresse bestätigen') : tr('Neues Passwort')}
          </h1>
          {zustand === 'laeuft' && <p className="muted">{tr('Einen Moment …')}</p>}
          {zustand === 'eingabe' && (
            <form className="stack" onSubmit={neuesPasswort}>
              <div className="field">
                <label htmlFor="neu-passwort">{tr('Neues Passwort')}</label>
                <input
                  id="neu-passwort"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={passwort}
                  onChange={(event) => setPasswort(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="neu-passwort-2">{tr('Noch einmal')}</label>
                <input
                  id="neu-passwort-2"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={wiederholung}
                  onChange={(event) => setWiederholung(event.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                {busy ? '…' : tr('Passwort setzen')}
              </button>
            </form>
          )}
          {meldung && (
            <p
              role={zustand === 'fertig' ? 'status' : 'alert'}
              style={{
                margin: 0,
                color: zustand === 'fertig' ? undefined : 'var(--danger)',
              }}
            >
              {meldung}
            </p>
          )}
          {zustand !== 'laeuft' && zustand !== 'eingabe' && (
            <button type="button" className="btn btn-block" onClick={onFertig}>
              {tr('Zur App')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
