import { DEFAULT_USER_SETTINGS, type SelfUserDto, type UserSettings } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { beiNachspielen, sofortOderSpaeter, tiefMischen } from '../../lib/warteschlange.js';
import type { ConnectionState } from '../../lib/realtime.js';
import { useSession } from '../../state/session.js';
import { useUi, type ThemePreference } from '../../state/ui.js';
import { gebiet, tr } from '../../lib/sprache.js';

/**
 * Shared helpers of the profile module.
 *
 * Everything that profile screen and settings screen need in the same shape –
 * writing back to the account, the German wording of the connection state and
 * the little clipboard/URL utilities of the calendar subscription.
 */

export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION ?? '0.1.0';
/**
 * Kurzer Commit-Hash des Frontend-Builds, aus `/stand.txt`.
 *
 * Bewusst NICHT ins Bündel eingebaut: Ein Commit im JS ändert bei jedem
 * Push (auch einem, der nur den Server betrifft) das Bündel, damit die
 * Precache-Liste und damit sw.js – und die App meldete „Neue Version“,
 * obwohl sich an ihr nichts geändert hatte. `stand.txt` ist nicht im
 * Precache (siehe globPatterns) und kommt ohne Cache vom Server.
 */
let appStand: Promise<string> | null = null;
/** Inhalt von `stand.txt` → kurze Kennung, oder `dev`, wenn es keine ist. */
export function stand(text: string): string {
  const kennung = text.trim();
  return /^[0-9a-f]{7,40}$/i.test(kennung) ? kennung.slice(0, 12) : 'dev';
}
export function ladeAppStand(): Promise<string> {
  appStand ??= fetch('/stand.txt', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : 'dev'))
    // Fehlt die Datei (Entwicklung, alter Bau), liefert die SPA-Weiche
    // index.html mit 200 – dann stünde „<!doctype ht“ als Stand da. Nur eine
    // Git-Kennung zählt.
    .then(stand)
    .catch(() => 'dev');
  return appStand;
}
export const REPO_URL: string =
  import.meta.env.VITE_REPO_URL ?? 'https://github.com/compufan/Initiative';

/** Same key the UI store uses – read here to detect a device without a choice. */
const THEME_KEY = 'initiative.theme';
/* Derselbe Schluessel wie in `state/ui.ts` – hier wird nur GEFRAGT, ob er steht. */
const MARKE_KEY = 'initiative.marke';

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Patch the own account and keep the session store in sync.
 *
 * Offline wartet die Änderung auf dem Gerät (`lib/warteschlange.ts`) und gilt
 * hier schon: Mehrere Änderungen werden zu einer gemischt; der Server mischt
 * sie unter Zeilensperre in den aktuellen Stand (`users::update_me`).
 */
export async function patchMe(patch: Record<string, unknown>): Promise<SelfUserDto> {
  const vorher = useSession.getState().user;
  const optimistisch = (vorher ? tiefMischen(vorher, patch) : null) as SelfUserDto | null;
  const user = optimistisch
    ? await sofortOderSpaeter<SelfUserDto>(
        {
          schluessel: 'profil',
          art: 'profil',
          methode: 'PATCH',
          pfad: '/users/me',
          body: patch,
          bezeichnung: tr('Einstellung'),
          zusammenfuehren: 'tief',
        },
        optimistisch,
      )
    : await api.users.updateMe(patch);
  useSession.getState().setUser(user);
  return user;
}

beiNachspielen('profil', {
  ok: (_auftrag, antwort) => useSession.getState().setUser(antwort as SelfUserDto),
  // Abgelehnt: den Stand des Servers holen.
  abgelehnt: () => {
    void api.auth.me().then(
      (user) => useSession.getState().setUser(user),
      () => {},
    );
  },
});

/** Notification flags with the defaults filled in for older accounts. */
export function notificationSettings(user: SelfUserDto | null): UserSettings['notifications'] {
  return { ...DEFAULT_USER_SETTINGS.notifications, ...(user?.settings?.notifications ?? {}) };
}

/** Wie viel Mitteilungen verraten – ohne eigene Wahl gilt die alte Vorschau. */
export function mitteilungsInhalt(
  settings: UserSettings['notifications'],
): NonNullable<UserSettings['notifications']['inhalt']> {
  return settings.inhalt ?? (settings.previews ? 'voll' : 'nichts');
}

export interface ConnectionInfo {
  label: string;
  description: string;
  tone: 'online' | 'pending' | 'offline';
}

export function connectionInfo(state: ConnectionState): ConnectionInfo {
  switch (state) {
    case 'online':
      return {
        label: tr('Online'),
        description: tr('Neue Nachrichten kommen sofort an.'),
        tone: 'online',
      };
    case 'connecting':
    case 'idle':
      return {
        label: tr('Verbindet …'),
        description: tr('Die Verbindung wird gerade aufgebaut.'),
        tone: 'pending',
      };
    default:
      return {
        label: tr('Offline'),
        description: tr('Was du schreibst, wird gesendet, sobald du wieder Empfang hast.'),
        tone: 'offline',
      };
  }
}

const monthYearFormat = new Intl.DateTimeFormat(gebiet(), { month: 'long', year: 'numeric' });

export function memberSince(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return tr('Mitglied seit {monthYearFormat}', { monthYearFormat: monthYearFormat.format(date) });
}

export function absoluteUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return url;
  if (typeof window === 'undefined') return url;
  return `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

/** Clipboard with the legacy fallback iOS still needs outside a user gesture. */
export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the textarea path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand('copy');
    } finally {
      // Auch wenn `execCommand` wirft – das Feld bleibt sonst unsichtbar im Dokument hängen.
      area.remove();
    }
  } catch {
    return false;
  }
}

/**
 * A device that has never picked a look adopts the one stored with the account,
 * so a freshly installed PWA starts out exactly like the phone next to it.
 *
 * Gilt fuer das Farbschema UND fuer das Zeichen der Gruppe. Letzteres fehlte
 * hier: Es wurde nur lokal gemerkt, und auf dem zweiten Geraet fing es wieder
 * bei „dezent" an – waehrend das Thema daneben mitwanderte. Zwei Schalter
 * nebeneinander, von denen einer dem Konto folgt und der andere nicht, sind
 * kein Entwurf, sondern ein Versaeumnis.
 */
export function adoptAccountTheme(): void {
  let themaGemerkt: string | null = null;
  let markeGemerkt: string | null = null;
  try {
    themaGemerkt = localStorage.getItem(THEME_KEY);
    markeGemerkt = localStorage.getItem(MARKE_KEY);
  } catch {
    return;
  }
  const einstellungen = useSession.getState().user?.settings;

  if (!themaGemerkt) {
    const theme: ThemePreference | undefined = einstellungen?.theme;
    if (theme && theme !== useUi.getState().theme) useUi.getState().setTheme(theme);
  }

  if (!markeGemerkt) {
    const marke = einstellungen?.marke;
    if (
      (marke === 'aus' || marke === 'dezent' || marke === 'deutlich') &&
      marke !== useUi.getState().marke
    ) {
      useUi.getState().setMarke(marke);
    }
  }
}
