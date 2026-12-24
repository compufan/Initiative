import { create } from 'zustand';
import type { AuthSession, SelfUserDto } from '@initiative/shared';
import { ApiError, api, getTokens, onTokenChange, setTokens } from '../lib/api.js';
import { realtime, type ConnectionState } from '../lib/realtime.js';
import { grenzenLaden, grenzenZuruecksetzen } from '../lib/uploadGrenzen.js';
import { clearOfflineData, readMeta, writeMeta } from '../lib/db.js';
import { toast } from './ui.js';
import { gebiet, tr } from '../lib/sprache.js';

export type SessionStatus = 'loading' | 'anonymous' | 'authenticated';

interface SessionState {
  status: SessionStatus;
  user: SelfUserDto | null;
  connection: ConnectionState;
  error: string | null;
  bootstrap: () => Promise<void>;
  /**
   * Mit eingeschaltetem zweiten Faktor kommt keine Sitzung, sondern die
   * Kennung der Anfrage – der Anmeldebildschirm fragt dann nach dem Code.
   */
  /** `beitritt`: Einladungscode für ein Konto ohne Instanz (`keine_mitgliedschaft`). */
  login: (username: string, password: string, beitritt?: string | null) => Promise<string | null>;
  register: (input: {
    username: string;
    password: string;
    displayName: string;
    inviteCode?: string;
    email?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  applySession: (session: AuthSession) => void;
  setUser: (user: SelfUserDto) => void;
  refreshUser: () => Promise<void>;
}

/** Schluessel des lokal hinterlegten Profils. */
const USER_CACHE_KEY = 'session.user';

/**
 * Das gezeigte Profil sicher ablegen, bevor die Seite neu lädt. Riss das Laden
 * das Schreiben ab, startete die App mit dem alten Profil – und die eben
 * gewählte Sprache sprang zurück. Höchstens eine Sekunde: Eine klemmende
 * Ablage darf das Neuladen nicht aufhalten.
 */
export async function profilSichern(): Promise<void> {
  const { user } = useSession.getState();
  if (!user) return;
  await Promise.race([
    writeMeta(USER_CACHE_KEY, user).catch(() => undefined),
    new Promise((weiter) => setTimeout(weiter, 1_000)),
  ]);
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'loading',
  user: null,
  connection: 'idle',
  error: null,

  async bootstrap() {
    if (!getTokens()) {
      set({ status: 'anonymous', user: null });
      return;
    }
    // Zuerst das zuletzt bekannte Profil einsetzen. Ohne das steht die App
    // still, bis der Server antwortet – und ohne eigene Kennung wirkt keine
    // Nachricht als eigene, weil `isMine` daran haengt.
    const cached = await readMeta<SelfUserDto>(USER_CACHE_KEY);
    if (cached) set({ status: 'authenticated', user: cached });

    try {
      const user = await api.auth.me();
      set({ status: 'authenticated', user, error: null });
      void writeMeta(USER_CACHE_KEY, user);
      realtime.connect();
      void grenzenLaden(api.media.grenzen);
    } catch (error) {
      // Nur eine echte Abweisung beendet die Sitzung. Ein Netzwerkfehler oder
      // ein Serverfehler ist voruebergehend – wer dabei ausgeloggt wird, muss
      // sich nach jeder Stoerung neu anmelden.
      const rejected = error instanceof ApiError && (error.status === 401 || error.status === 403);
      if (!rejected) {
        set({
          status: 'authenticated',
          error: cached
            ? null
            : tr('Der Server ist gerade nicht erreichbar. Es werden gespeicherte Daten angezeigt.'),
        });
        realtime.connect();
        return;
      }
      setTokens(null);
      void writeMeta(USER_CACHE_KEY, null);
      set({ status: 'anonymous', user: null });
    }
  },

  async login(username, password, beitritt) {
    set({ error: null });
    const antwort = await api.auth.login({ username, password }, beitritt);
    if ('zweiterFaktor' in antwort) return antwort.zweiterFaktor.anfrage;
    get().applySession(antwort);
    return null;
  },

  async register(input) {
    set({ error: null });
    const session = await api.auth.register(input);
    get().applySession(session);
  },

  applySession(session) {
    setTokens(session);
    set({ status: 'authenticated', user: session.user, error: null });
    void writeMeta(USER_CACHE_KEY, session.user);
    realtime.reconnect();
    void grenzenLaden(api.media.grenzen);
    if (session.passwortHinweis) {
      // WARUM: Hat jemand anderes den Code eingelöst, ist das der Moment, in
      // dem der Kontoinhaber davon erfahren kann.
      toast(
        tr(
          'Dein Passwort wurde über einen Admin-Code zurückgesetzt am {passwortHinweis}. Warst du das nicht, melde dich beim Admin.',
          { passwortHinweis: new Date(session.passwortHinweis).toLocaleString(gebiet()) },
        ),
        'error',
      );
    }
  },

  async logout() {
    const tokens = getTokens();
    realtime.disconnect();
    abmeldenLaeuft = true;
    try {
      // Das Push-Abo ZUERST loesen, solange der Token noch gilt. Danach kaeme
      // der Server nicht mehr an die Anfrage – und das Geraet bekaeme weiter
      // Benachrichtigungen fuer ein Konto, von dem es sich abgemeldet hat.
      await pushAbmelden().catch(() => {});

      // Widerruft den Erneuerungs-Keks beim Server (`DELETE /auth/refresh`);
      // der Token selbst ist für die Seite unsichtbar.
      if (tokens) await api.auth.logout().catch(() => {});
      setTokens(null);
      grenzenZuruecksetzen();
      await clearOfflineData();
      await medienSpeicherLeeren();
      set({ status: 'anonymous', user: null });
    } finally {
      abmeldenLaeuft = false;
    }
  },

  setUser(user) {
    set({ user });
    void writeMeta(USER_CACHE_KEY, user);
  },

  async refreshUser() {
    try {
      set({ user: await api.auth.me() });
    } catch {
      /* keep the cached user */
    }
  },
}));

realtime.onStateChange((connection) => useSession.setState({ connection }));

/** Läuft gerade `logout`? Dann räumt das selbst auf, in seiner Reihenfolge. */
let abmeldenLaeuft = false;

/*
 * Die Sitzung endet auch OHNE `logout`.
 *
 * Der Server lehnt die Erneuerung ab (abgelaufen, auf einem anderen Gerät
 * alle Sitzungen beendet, Konto gelöscht), oder ein anderer Tab meldet sich
 * ab. In beiden Fällen sind die Token weg – bisher blieb die Oberfläche aber
 * auf `authenticated` stehen: Chats, Fotos und Termine blieben sichtbar, jede
 * Anfrage lief ohne Token ins Leere, und die lokalen Daten blieben liegen,
 * bis sich jemand ausdrücklich abmeldete. Auf einem geteilten Gerät ist das
 * genau der Fall, der nicht vorkommen darf.
 */
onTokenChange((next) => {
  if (next || abmeldenLaeuft) return;
  if (useSession.getState().status !== 'authenticated') return;
  realtime.disconnect();
  useSession.setState({ status: 'anonymous', user: null });
  void (async () => {
    await clearOfflineData().catch(() => {});
    await medienSpeicherLeeren().catch(() => {});
  })();
});

/** Convenience selector – the id of the signed-in user (empty when anonymous). */
export function useMyId(): string {
  return useSession((state) => state.user?.id ?? '');
}

/** Der eigene Anzeigename – etwa fuer einen Verwendungszweck. */
export function useMyName(): string {
  return useSession((state) => state.user?.displayName ?? '');
}

/**
 * Das Push-Abo dieses Geräts lösen.
 *
 * Ohne das läuft es weiter: Der Browser behält die Anmeldung beim Push-Dienst,
 * der Server behält die Adresse – und das Gerät bekäme Benachrichtigungen für
 * ein Konto, von dem es sich gerade abgemeldet hat.
 */
async function pushAbmelden(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const abo = await registration?.pushManager.getSubscription();
  if (!abo) return;
  // Erst beim Server abmelden (dafür braucht es den noch gültigen Token),
  // dann beim Browser.
  await api.push.unsubscribe(abo.endpoint).catch(() => {});
  await abo.unsubscribe().catch(() => {});
}

/**
 * Den Medien-Zwischenspeicher des Service Workers leeren.
 *
 * `clearOfflineData` räumt die eigene Datenbank – die Bilder und Videos liegen
 * aber woanders: in einem Cache, den der Service Worker führt. Der überlebte
 * das Abmelden bisher. Wer sein Gerät weitergibt oder sich auf einem fremden
 * abmeldet, ließ Fotos zurück, die auf dem Server längst nicht mehr für ihn
 * bestimmt sind.
 */
async function medienSpeicherLeeren(): Promise<void> {
  if (!('caches' in window)) return;
  const namen = await caches.keys();
  await Promise.all(
    namen.filter((name) => name.includes('media')).map((name) => caches.delete(name)),
  );
}
