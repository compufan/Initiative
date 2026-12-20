import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, API_BASE, api } from '../lib/api.js';
import { loginWithPasskey, passkeysUsable } from '../lib/passkeys.js';
import { useSession } from '../state/session.js';

/** `code`: Passwort vergessen – Einmal-Code vom Admin einlösen. */
type Mode = 'login' | 'register' | 'code';

/** Sign-in / sign-up. Deliberately minimal: username + password, no e-mail. */
export function AuthScreen() {
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [adminCode, setAdminCode] = useState('');
  /** Nach dem Einlösen zurück zur Anmeldung, mit diesem Satz darüber. */
  const [erfolg, setErfolg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [biometricsReady, setBiometricsReady] = useState(false);

  const login = useSession((state) => state.login);
  const register = useSession((state) => state.register);
  const applySession = useSession((state) => state.applySession);

  useEffect(() => {
    let cancelled = false;
    void passkeysUsable().then((value) => {
      if (!cancelled) setBiometricsReady(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Anmelden mit Face ID, Fingerabdruck oder Geräte-PIN. */
  async function signInWithDevice() {
    if (!username.trim()) {
      setError('Bitte zuerst den Benutzernamen eintragen.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      applySession(await loginWithPasskey(username.trim()));
    } catch (caught) {
      const name = caught instanceof DOMException ? caught.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setError(null);
      } else if (caught instanceof ApiError) {
        setError(caught.message);
      } else {
        setError('Anmeldung mit diesem Gerät hat nicht geklappt.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        await login(username, password);
      } else if (mode === 'code') {
        await api.auth.passwortCodeEinloesen({
          username: username.trim(),
          code: adminCode,
          newPassword: password,
        });
        setAdminCode('');
        setPassword('');
        setMode('login');
        setErfolg('Neues Passwort gesetzt. Melde dich jetzt damit an.');
      } else {
        await register({
          username,
          password,
          displayName: displayName.trim() || username,
          inviteCode: inviteCode.trim() || undefined,
        });
      }
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : 'Etwas ist schiefgelaufen. Bitte erneut versuchen.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell" style={{ justifyContent: 'center' }}>
      <div className="page-body" style={{ maxWidth: 420, width: '100%', margin: '0 auto' }}>
        <div style={{ textAlign: 'center', marginBottom: 'var(--space-4)' }}>
          <div
            aria-hidden="true"
            style={{
              width: 72,
              height: 72,
              borderRadius: 22,
              margin: '0 auto var(--space-3)',
              background: 'linear-gradient(140deg, var(--accent), var(--accent-2))',
              display: 'grid',
              placeItems: 'center',
              fontSize: 36,
              boxShadow: 'var(--shadow)',
            }}
          >
            ⚡
          </div>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Initiative</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            Chatten, planen, spielen – alles an einem Ort.
          </p>
        </div>

        <form className="card stack" onSubmit={submit}>
          <div className="field">
            <label htmlFor="username">Benutzername</label>
            <input
              id="username"
              className="input"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              required
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </div>

          {mode === 'register' && (
            <div className="field">
              <label htmlFor="displayName">Anzeigename</label>
              <input
                id="displayName"
                className="input"
                autoComplete="nickname"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Wie sollen dich andere sehen?"
              />
            </div>
          )}

          {mode === 'code' && (
            <div className="field">
              <label htmlFor="adminCode">Code vom Admin</label>
              <input
                id="adminCode"
                className="input"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                required
                placeholder="XXXX-XXXX-XXXX"
                value={adminCode}
                onChange={(event) => setAdminCode(event.target.value)}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="password">{mode === 'code' ? 'Neues Passwort' : 'Passwort'}</label>
            <input
              id="password"
              className="input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'login' ? undefined : 8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          {mode === 'register' && (
            <div className="field">
              <label htmlFor="invite">Einladungscode (falls nötig)</label>
              <input
                id="invite"
                className="input"
                value={inviteCode}
                onChange={(event) => setInviteCode(event.target.value)}
              />
            </div>
          )}

          {erfolg && mode === 'login' && (
            <p className="muted" style={{ margin: 0, fontSize: '0.9rem' }} role="status">
              {erfolg}
            </p>
          )}

          {error && (
            <p style={{ color: 'var(--danger)', margin: 0, fontSize: '0.9rem' }} role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy
              ? '…'
              : mode === 'login'
                ? 'Anmelden'
                : mode === 'code'
                  ? 'Passwort neu setzen'
                  : 'Konto erstellen'}
          </button>
        </form>

        {mode === 'login' && biometricsReady && (
          <button
            type="button"
            className="btn btn-block"
            disabled={busy}
            onClick={() => void signInWithDevice()}
          >
            🔐 Mit diesem Gerät anmelden
          </button>
        )}

        <button
          type="button"
          className="btn btn-ghost btn-block"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(null);
            setErfolg(null);
          }}
        >
          {mode === 'login' ? 'Noch kein Konto? Registrieren' : 'Schon registriert? Anmelden'}
        </button>

        {mode === 'login' && (
          /*
            Ohne E-Mail gibt es keinen Rücksetz-Link. Der Weg zurück ins
            Konto führt über einen Admin, der einen Einmal-Code ausstellt.
          */
          <button
            type="button"
            className="btn btn-ghost btn-block"
            onClick={() => {
              setMode('code');
              setPassword('');
              setError(null);
              setErfolg(null);
            }}
          >
            Passwort vergessen? Code vom Admin einlösen
          </button>
        )}

        {/*
          Impressum und Datenschutz gehören VOR die Anmeldung.
          § 5 DDG verlangt „leicht erkennbar, unmittelbar erreichbar und
          ständig verfügbar“, und Art. 13 DSGVO will informieren, BEVOR
          Daten erhoben werden. Beides stand bisher nur unter Profil →
          Einstellungen – also erst hinter der Registrierung, bei der schon
          Benutzername und Passwort erhoben werden.
        */}
        <p className="muted" style={{ textAlign: 'center', fontSize: '0.82rem', margin: 0 }}>
          <a href={`${API_BASE}/impressum`} target="_blank" rel="noreferrer noopener">
            Impressum
          </a>
          {' · '}
          <a href={`${API_BASE}/datenschutz`} target="_blank" rel="noreferrer noopener">
            Datenschutz
          </a>
        </p>
      </div>
    </div>
  );
}
