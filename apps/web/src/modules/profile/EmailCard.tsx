import { useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../../lib/api.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { BotMailSchalter } from '../bots/BotMailSchalter.js';

/**
 * Die eigene E-Mail-Adresse: Zustand, setzen/ändern, Bestätigung erneut senden.
 *
 * Steht dauerhaft in den Einstellungen (`#email`) – auch wer beim Nachfragen
 * „Später“ gewählt hat, findet den Hinweis hier wieder.
 */
export function EmailCard() {
  const user = useSession((state) => state.user);
  const setUser = useSession((state) => state.setUser);
  // `#email-aendern` (aus dem Profil) öffnet gleich das Formular.
  const { hash } = useLocation();
  const [offen, setOffen] = useState(hash === '#email-aendern');
  const [adresse, setAdresse] = useState('');
  const [passwort, setPasswort] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  const bestaetigt = Boolean(user.email && user.emailBestaetigt);

  async function speichern(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const neu = await api.auth.emailSetzen({
        email: adresse.trim(),
        passwort: bestaetigt ? passwort : undefined,
      });
      setUser(neu);
      setOffen(false);
      setAdresse('');
      setPasswort('');
      toast(
        bestaetigt
          ? 'Bestätigungslink an die neue Adresse ist unterwegs. Bis du ihn öffnest, gilt die bisherige.'
          : 'Wir haben dir einen Bestätigungslink geschickt.',
        'success',
      );
    } catch (fehler) {
      toast(errorMessage(fehler, 'Adresse konnte nicht gespeichert werden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function erneut() {
    setBusy(true);
    try {
      await api.auth.emailErneut();
      toast('Bestätigungslink ist unterwegs.', 'success');
    } catch (fehler) {
      toast(errorMessage(fehler, 'Konnte nicht senden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function verwerfen() {
    setBusy(true);
    try {
      setUser(await api.auth.emailAenderungVerwerfen());
    } catch (fehler) {
      toast(errorMessage(fehler, 'Konnte nicht verwerfen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" id="email" aria-labelledby="email-titel">
      <h2 className="prf-block-title" id="email-titel">
        E-Mail-Adresse
      </h2>
      {!user.email ? (
        <p className="prf-hint" role="alert" style={{ color: 'var(--danger)' }}>
          Noch keine Adresse hinterlegt. Ohne sie lässt sich ein vergessenes Passwort nur über einen
          Admin zurücksetzen.
        </p>
      ) : (
        <p className="prf-hint" data-testid="email-zustand">
          <strong>{user.email}</strong> –{' '}
          {bestaetigt ? (
            'bestätigt'
          ) : (
            <span style={{ color: 'var(--danger)' }}>
              noch nicht bestätigt. Bitte öffne den Link aus unserer Mail; bis dahin kann diese
              Adresse kein Passwort zurücksetzen.
            </span>
          )}
        </p>
      )}
      {user.emailNeu && (
        <p className="prf-hint">
          Neue Adresse <strong>{user.emailNeu}</strong> wartet auf Bestätigung. Bis dahin gilt die
          bisherige.{' '}
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void verwerfen()}
          >
            Änderung verwerfen
          </button>
        </p>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {(user.emailNeu || (user.email && !bestaetigt)) && (
          <button type="button" className="btn" disabled={busy} onClick={() => void erneut()}>
            Link erneut senden
          </button>
        )}
        {!offen && (
          <button type="button" className="btn btn-ghost" onClick={() => setOffen(true)}>
            {user.email ? 'Adresse ändern' : 'Adresse hinterlegen'}
          </button>
        )}
      </div>
      {offen && (
        <form className="stack" id="email-aendern" onSubmit={speichern}>
          <div className="field">
            <label htmlFor="email-neu">{user.email ? 'Neue Adresse' : 'Adresse'}</label>
            <input
              id="email-neu"
              className="input"
              type="email"
              autoComplete="email"
              required
              autoFocus={hash === '#email-aendern'}
              value={adresse}
              onChange={(event) => setAdresse(event.target.value)}
            />
          </div>
          {bestaetigt && (
            <div className="field">
              <label htmlFor="email-passwort">Dein Passwort</label>
              <input
                id="email-passwort"
                className="input"
                type="password"
                autoComplete="current-password"
                required
                value={passwort}
                onChange={(event) => setPasswort(event.target.value)}
              />
              <p className="prf-hint">
                Zur Sicherheit: Die bisherige Adresse bekommt einen Hinweis und bleibt gültig, bis
                die neue bestätigt ist.
              </p>
            </div>
          )}
          <div className="row" style={{ gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Speichern
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setOffen(false)}>
              Abbrechen
            </button>
          </div>
        </form>
      )}
      <BotMailSchalter />
    </section>
  );
}
