import { eingabeFehler, nameProblem } from '../lib/anmeldeFehler.js';
import { rechtsSeite } from '../lib/rechtliches.js';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api.js';
import { loginWithPasskey, passkeysUsable } from '../lib/passkeys.js';
import { useSession } from '../state/session.js';
import {
  beitrittVorgemerkt,
  beitrittVormerken,
  useAppName,
  useInstanz,
} from '../modules/instanzen/stand.js';
import { sprachWahl, tr, VOR_ANMELDUNG, wahlMerken, type SprachWahl } from '../lib/sprache.js';
import { SPRACH_NAMEN } from '../modules/profile/sprachNamen.js';

/**
 * `vergessen`: Link zum Zurücksetzen per E-Mail anfordern (der Regelweg).
 * `code`: Notfall – Einmal-Code vom Admin einlösen, für wen keinen Zugriff
 * mehr auf seine E-Mails hat.
 */
type Mode = 'login' | 'register' | 'vergessen' | 'code' | 'faktor';

/** Anmelden (Benutzername oder E-Mail), Registrieren mit Einladungscode und E-Mail. */
export function AuthScreen() {
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [email, setEmail] = useState('');
  /**
   * Pflichtfelder laut Server. Vorgabe „Pflicht“, falls die Abfrage
   * scheitert: lieber ein Feld zu viel ausfüllen lassen als eine Absage.
   * In Entwicklung/Tests ist die Adresse freiwillig (`REGISTRIERUNG_MAIL_PFLICHT`).
   */
  const [pflicht, setPflicht] = useState({ mailPflicht: true, einladung: true });
  const [adminCode, setAdminCode] = useState('');
  /** Zweiter Faktor: Kennung der Anfrage nach richtigem Passwort, und der Code. */
  const [anfrage, setAnfrage] = useState<string | null>(null);
  const [faktorCode, setFaktorCode] = useState('');
  /** Nach dem Einlösen zurück zur Anmeldung, mit diesem Satz darüber. */
  const [erfolg, setErfolg] = useState<string | null>(null);
  /**
   * „Anmelden und beitreten“: Die Adresse gehört schon zu einem Konto (in
   * einer anderen Instanz). Statt eines zweiten Kontos meldet man sich an,
   * und der Code bringt einen danach in die neue Instanz.
   */
  const [beitritt, setBeitritt] = useState<string | null>(null);
  /**
   * Das Konto gehört zu keiner Instanz mehr (seine wurde gelöscht): Es
   * bleibt bestehen und tritt mit einem Einladungscode einer anderen bei.
   */
  const [ohneInstanz, setOhneInstanz] = useState(false);
  const [ohneCode, setOhneCode] = useState('');
  const instanz = useInstanz((zustand) => zustand.stand);
  const appName = useAppName();
  const [error, setError] = useState<string | null>(null);
  /**
   * Hinweis und Fehler hängen am Feld (WCAG 3.3.1): Wer im Passwortfeld steht,
   * hört „Benutzername oder Passwort falsch“ dort, nicht irgendwo darunter.
   */
  const beschrieben = (hinweis?: string) =>
    [hinweis, error ? 'auth-fehler' : undefined].filter(Boolean).join(' ') || undefined;
  const [busy, setBusy] = useState(false);

  const [biometricsReady, setBiometricsReady] = useState(false);

  const login = useSession((state) => state.login);
  const register = useSession((state) => state.register);
  const applySession = useSession((state) => state.applySession);

  useEffect(() => {
    void api.auth
      .registrierung()
      .then(setPflicht)
      .catch(() => undefined);
  }, []);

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
      setError(tr('Bitte zuerst den Benutzernamen eintragen.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (beitritt) beitrittVormerken(beitritt);
      applySession(await loginWithPasskey(username.trim()));
    } catch (caught) {
      const name = caught instanceof DOMException ? caught.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setError(null);
      } else if (caught instanceof ApiError) {
        setError(caught.message);
      } else {
        setError(tr('Anmeldung mit diesem Gerät hat nicht geklappt.'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = mode === 'register' ? nameProblem(username) : null;
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        if (beitritt) beitrittVormerken(beitritt);
        const code = (ohneInstanz ? ohneCode : null) || beitritt || beitrittVorgemerkt();
        const offen = await login(username, password, code);
        if (offen) {
          setAnfrage(offen);
          setFaktorCode('');
          setMode('faktor');
        }
      } else if (mode === 'faktor' && anfrage) {
        try {
          applySession(
            await api.auth.loginZweiterFaktor(
              { anfrage, code: faktorCode },
              (ohneInstanz ? ohneCode : null) || beitritt || beitrittVorgemerkt(),
            ),
          );
        } catch (caught) {
          // Abgelaufen oder zu oft vertippt: zurück zum Passwort.
          if (caught instanceof ApiError && /abgelaufen/.test(caught.original)) {
            setAnfrage(null);
            setPassword('');
            setMode('login');
          }
          throw caught;
        }
      } else if (mode === 'vergessen') {
        const antwort = await api.auth.passwortVergessen(email.trim());
        setMode('login');
        setErfolg(
          tr(
            '{hinweis} Schau in dein Postfach (auch in den Spam-Ordner); der Link gilt eine Stunde.',
            { hinweis: antwort.hinweis },
          ),
        );
      } else if (mode === 'code') {
        await api.auth.passwortCodeEinloesen({
          username: username.trim(),
          code: adminCode,
          newPassword: password,
        });
        setAdminCode('');
        setPassword('');
        setMode('login');
        setErfolg(tr('Neues Passwort gesetzt. Melde dich jetzt damit an.'));
      } else {
        await register({
          username,
          password,
          displayName: displayName.trim() || username,
          inviteCode: inviteCode.trim() || undefined,
          email: email.trim() || undefined,
        });
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'keine_mitgliedschaft') {
        setOhneInstanz(true);
        if (mode === 'faktor') setMode('login');
        setError(
          ohneCode.trim()
            ? caught.message
            : tr(
                'Dein Konto gibt es noch, aber es gehört zu keiner Instanz mehr. Gib einen Einladungscode ein, um einer beizutreten.',
              ),
        );
        return;
      }
      if (caught instanceof ApiError && caught.code === 'konto_vorhanden' && inviteCode.trim()) {
        setBeitritt(inviteCode.trim());
        setUsername(email.trim());
        setPassword('');
        setMode('login');
        setError(null);
        setErfolg(
          tr(
            'Zu dieser E-Mail-Adresse gibt es schon ein Konto. Melde dich damit an – der Einladungscode macht dich danach Mitglied der neuen Instanz, ohne zweites Konto.',
          ),
        );
        return;
      }
      setError(
        caught instanceof ApiError
          ? eingabeFehler(caught, username)
          : tr('Etwas ist schiefgelaufen. Bitte erneut versuchen.'),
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
            {instanz?.an && instanz.logo ? (
              <img
                src={`${instanz.logo}&kante=192`}
                alt=""
                style={{ width: 56, height: 56, objectFit: 'contain' }}
              />
            ) : (
              '⚡'
            )}
          </div>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>{appName}</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {tr('Chatten, planen, spielen – alles an einem Ort.')}
          </p>
        </div>
        <form className="card stack" onSubmit={submit}>
          {mode === 'vergessen' && (
            <p className="muted" style={{ margin: 0, fontSize: '0.9rem' }}>
              {tr(
                'Wir schicken dir einen Link an deine bestätigte E-Mail-Adresse. Damit setzt du selbst ein neues Passwort.',
              )}
            </p>
          )}
          {(mode === 'register' || mode === 'vergessen') && (
            <div className="field">
              <label htmlFor="email">{tr('E-Mail-Adresse')}</label>
              <input
                id="email"
                className="input"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                required={mode === 'vergessen' || pflicht.mailPflicht}
                aria-describedby={beschrieben(mode === 'register' ? 'email-hinweis' : undefined)}
                aria-invalid={error ? true : undefined}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              {mode === 'register' && (
                <p
                  id="email-hinweis"
                  className="muted"
                  style={{ margin: '4px 0 0', fontSize: '0.8rem' }}
                >
                  {tr(
                    'Nur für Anmeldung, Bestätigung, Passwort-Reset und Sicherheitshinweise. Andere sehen sie nicht.',
                  )}
                </p>
              )}
            </div>
          )}
          {mode === 'faktor' && (
            <div className="field">
              <label htmlFor="faktorCode">{tr('Code aus der Authenticator-App')}</label>
              <input
                id="faktorCode"
                className="input"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                required
                placeholder="123456"
                aria-describedby={beschrieben('faktor-hinweis')}
                aria-invalid={error ? true : undefined}
                value={faktorCode}
                onChange={(event) => setFaktorCode(event.target.value)}
              />
              <p
                id="faktor-hinweis"
                className="muted"
                style={{ margin: '4px 0 0', fontSize: '0.8rem' }}
              >
                {tr(
                  'Für dein Konto ist ein zweiter Faktor eingeschaltet. Handy nicht zur Hand? Dann gib einen deiner Ersatzcodes ein (XXXX-XXXX-XXXX).',
                )}
              </p>
            </div>
          )}
          {mode !== 'vergessen' && mode !== 'faktor' && (
            <div className="field">
              <label htmlFor="username">
                {mode === 'login' ? tr('Benutzername oder E-Mail') : tr('Benutzername')}
              </label>
              <input
                id="username"
                className="input"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                required
                aria-describedby={beschrieben()}
                aria-invalid={error ? true : undefined}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
          )}
          {mode === 'register' && (
            <div className="field">
              <label htmlFor="displayName">{tr('Anzeigename')}</label>
              <input
                id="displayName"
                className="input"
                autoComplete="nickname"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder={tr('Wie sollen dich andere sehen?')}
              />
            </div>
          )}
          {mode === 'code' && (
            <div className="field">
              <label htmlFor="adminCode">{tr('Code vom Admin')}</label>
              <input
                id="adminCode"
                className="input"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                required
                placeholder={tr('XXXX-XXXX-XXXX')}
                value={adminCode}
                onChange={(event) => setAdminCode(event.target.value)}
              />
            </div>
          )}
          {mode !== 'vergessen' && mode !== 'faktor' && (
            <div className="field">
              <label htmlFor="password">
                {mode === 'code' ? tr('Neues Passwort') : tr('Passwort')}
              </label>
              <input
                id="password"
                className="input"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                minLength={mode === 'login' ? undefined : 8}
                aria-describedby={beschrieben()}
                aria-invalid={error ? true : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          )}
          {mode === 'login' && ohneInstanz && (
            <div className="field">
              <label htmlFor="ohne-instanz-code">{tr('Einladungscode einer Instanz')}</label>
              <input
                id="ohne-instanz-code"
                className="input"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                required
                placeholder={tr('XXXX-XXXX-XXXX')}
                aria-describedby={beschrieben()}
                value={ohneCode}
                onChange={(event) => setOhneCode(event.target.value)}
              />
            </div>
          )}
          {mode === 'register' && (
            <div className="field">
              <label htmlFor="invite">{tr('Einladungscode')}</label>
              <input
                id="invite"
                className="input"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                placeholder={tr('XXXX-XXXX-XXXX')}
                required={pflicht.einladung}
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
            <p
              id="auth-fehler"
              style={{ color: 'var(--danger)', margin: 0, fontSize: '0.9rem' }}
              role="alert"
            >
              {error}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{`${
            busy
              ? '…'
              : mode === 'login'
                ? beitritt
                  ? tr('Anmelden und beitreten')
                  : tr('Anmelden')
                : mode === 'faktor'
                  ? tr('Bestätigen')
                  : mode === 'code'
                    ? tr('Passwort neu setzen')
                    : mode === 'vergessen'
                      ? tr('Link schicken')
                      : tr('Konto erstellen')
          }`}</button>
        </form>
        {mode === 'login' && biometricsReady && (
          <button
            type="button"
            className="btn btn-block"
            disabled={busy}
            onClick={() => void signInWithDevice()}
          >
            {tr('🔐 Mit diesem Gerät anmelden')}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-block"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setPassword('');
            setError(null);
            setErfolg(null);
            setBeitritt(null);
          }}
        >
          {mode === 'login'
            ? tr('Noch kein Konto? Registrieren')
            : mode === 'faktor'
              ? tr('Abbrechen')
              : tr('Schon registriert? Anmelden')}
        </button>
        {mode === 'login' && (
          <button
            type="button"
            className="btn btn-ghost btn-block"
            onClick={() => {
              setMode('vergessen');
              setPassword('');
              setError(null);
              setErfolg(null);
            }}
          >
            {tr('Passwort vergessen?')}
          </button>
        )}
        {(mode === 'login' || mode === 'vergessen') && (
          /*
            Der Notfallweg für Mitglieder ohne Zugriff auf ihre E-Mails: Ein
            Admin prüft persönlich und stellt einen Einmal-Code aus. Bewusst
            klein – der Regelweg ist der Link per E-Mail.
          */
          <p style={{ textAlign: 'center', margin: 0 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ fontSize: '0.8rem', opacity: 0.75 }}
              data-tipp={tr(
                'Nur wenn du keinen Zugriff mehr auf deine E-Mails hast: Ein Admin prüft persönlich, wer du bist, und gibt dir einen Einmal-Code.',
              )}
              onClick={() => {
                setMode('code');
                setPassword('');
                setError(null);
                setErfolg(null);
              }}
            >
              {tr('Notfall-Code vom Admin')}
            </button>
          </p>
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
          <a href={rechtsSeite('impressum')} target="_blank" rel="noreferrer noopener">
            {tr('Impressum')}
          </a>
          {' · '}
          <a href={rechtsSeite('datenschutz')} target="_blank" rel="noreferrer noopener">
            {tr('Datenschutz')}
          </a>
        </p>
        <p style={{ textAlign: 'center', margin: 0 }}>
          <select
            className="input"
            style={{ width: 'auto', fontSize: '0.82rem', minHeight: 40, padding: '6px 10px' }}
            aria-label="Sprache / Language"
            defaultValue={sprachWahl()}
            onChange={(event) => {
              if (wahlMerken(event.target.value as SprachWahl, VOR_ANMELDUNG)) {
                window.location.reload();
              }
            }}
          >
            {SPRACH_NAMEN.map((option) => (
              <option key={option.value} value={option.value}>
                {option.value === 'auto' ? '🌐 ' : ''}
                {option.label}
              </option>
            ))}
          </select>
        </p>
      </div>
    </div>
  );
}
