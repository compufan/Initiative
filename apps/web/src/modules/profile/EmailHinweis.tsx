import { LangText } from '../../components/LangText.js';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * Nachfragen und Erinnern rund um die E-Mail-Adresse.
 *
 * * Konto ohne Adresse (aus der Zeit vor der Pflicht): ein freundliches Blatt
 *   beim Öffnen, mit „Später“ für eine Woche Ruhe.
 * * Adresse noch nicht bestätigt: ein schmaler, deutlicher Hinweis oben, der
 *   zu den Einstellungen führt. Weggeklickt bleibt er nur bis zum nächsten
 *   Start weg – unbestätigt ist die Adresse für den Reset wertlos.
 */
export function EmailHinweis() {
  const user = useSession((state) => state.user);
  const setUser = useSession((state) => state.setUser);
  const [weg, setWeg] = useState(false);
  const [adresse, setAdresse] = useState('');
  const [passwort, setPasswort] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user || weg) return null;

  // Ob gefragt wird, entscheidet der Server (`emailNachfragen`): Er kennt die
  // Pflicht der Instanz und das „Später“.
  const fragen = !user.email && user.emailNachfragen === true;

  async function spaeter() {
    setBusy(true);
    try {
      setUser(await api.auth.emailSpaeter());
    } catch {
      // Nicht schlimm: Dann fragt das Blatt beim nächsten Start wieder.
    } finally {
      setBusy(false);
      setWeg(true);
    }
  }

  async function speichern(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      setUser(await api.auth.emailSetzen({ email: adresse.trim(), passwort }));
      toast(tr('Danke! Bitte bestätige die Adresse über den Link in unserer Mail.'), 'success');
    } catch (fehler) {
      toast(errorMessage(fehler, tr('Adresse konnte nicht gespeichert werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (fragen) {
    return (
      <Sheet open onClose={() => void spaeter()} title={tr('Deine E-Mail-Adresse')}>
        <form className="stack" onSubmit={speichern}>
          <LangText className="prf-hint">
            {tr(
              'Damit du ein vergessenes Passwort selbst zurücksetzen kannst, brauchen wir jetzt deine E-Mail-Adresse. Wir nutzen sie nur dafür und für Sicherheitshinweise – keine Werbung, andere Mitglieder sehen sie nicht.',
            )}
          </LangText>
          <div className="field">
            <label htmlFor="email-frage">{tr('E-Mail-Adresse')}</label>
            <input
              id="email-frage"
              className="input"
              type="email"
              autoComplete="email"
              required
              value={adresse}
              onChange={(event) => setAdresse(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="email-frage-passwort">{tr('Dein Passwort')}</label>
            <input
              id="email-frage-passwort"
              className="input"
              type="password"
              autoComplete="current-password"
              required
              value={passwort}
              onChange={(event) => setPasswort(event.target.value)}
            />
            <p className="prf-hint">
              {tr(
                'Zur Sicherheit: Über diese Adresse lässt sich später dein Passwort zurücksetzen.',
              )}
            </p>
          </div>
          <div className="prf-dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void spaeter()}
            >
              {tr('Später erinnern')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {tr('Speichern')}
            </button>
          </div>
        </form>
      </Sheet>
    );
  }

  if (user.email && !user.emailBestaetigt) {
    return (
      <div
        role="status"
        data-testid="email-hinweis"
        style={{
          position: 'fixed',
          top: 'calc(env(safe-area-inset-top, 0px) + 8px)',
          left: 16,
          right: 16,
          zIndex: 40,
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          padding: '8px 12px',
          borderRadius: 12,
          background: 'var(--surface-2)',
          border: '1px solid var(--danger)',
          boxShadow: 'var(--shadow)',
          fontSize: '0.85rem',
        }}
      >
        <span style={{ flex: 1 }}>
          {trx(
            'Bitte bestätige deine E-Mail-Adresse – sonst kann sie kein Passwort zurücksetzen. <a>Mehr</a>',
            { a: (x) => <Link to="/profil/einstellungen#email">{x}</Link> },
          )}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label={tr('Hinweis ausblenden')}
          data-tipp={tr('Bis zum nächsten Start ausblenden')}
          onClick={() => setWeg(true)}
        >
          ✕
        </button>
      </div>
    );
  }
  return null;
}
