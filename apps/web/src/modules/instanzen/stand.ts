import { create } from 'zustand';
import { ApiError, request } from '../../lib/api.js';
import {
  aktiveInstanz,
  appName,
  basisSymboleLesen,
  ersteWahl,
  markeAnwenden,
  vergessen,
  wechseln,
  type InstanzStand,
  type Mitgliedschaft,
} from '../../lib/instanz.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

/** „Anmelden und beitreten“: der Code wartet hier, bis die Anmeldung steht. */
const BEITRITT_SCHLUESSEL = 'initiative.beitritt';

export function beitrittVormerken(code: string): void {
  try {
    sessionStorage.setItem(BEITRITT_SCHLUESSEL, code.trim());
  } catch {
    /* privater Modus – dann tritt man danach in den Einstellungen bei */
  }
}

function vorgemerkt(): string | null {
  try {
    const code = sessionStorage.getItem(BEITRITT_SCHLUESSEL);
    if (code) sessionStorage.removeItem(BEITRITT_SCHLUESSEL);
    return code;
  } catch {
    return null;
  }
}

/** Ist ein Code vorgemerkt und die Anmeldung da: beitreten und hinüber. */
async function beitrittAusfuehren(): Promise<void> {
  const code = vorgemerkt();
  if (!code) return;
  try {
    const instanz = await instanzApi.beitreten(code);
    toast(tr('Willkommen in „{name}“', { name: instanz.name }), 'success');
    wechseln(instanz.slug);
  } catch (error) {
    // Schon Mitglied – etwa weil die Anmeldung den Code gleich mitgenommen
    // hat (Konto ohne Instanz): nichts mehr zu tun.
    if (error instanceof ApiError && error.status === 409) return;
    toast(error instanceof Error ? error.message : tr('Beitreten hat nicht geklappt'), 'error');
  }
}

/** Der vorgemerkte Code, ohne ihn zu verbrauchen (für die Anmeldung). */
export function beitrittVorgemerkt(): string | null {
  try {
    return sessionStorage.getItem(BEITRITT_SCHLUESSEL);
  } catch {
    return null;
  }
}

let beobachtet = false;
function beitrittBeobachten(): void {
  if (beobachtet) return;
  beobachtet = true;
  if (useSession.getState().status === 'authenticated') void beitrittAusfuehren();
  useSession.subscribe((jetzt, vorher) => {
    if (jetzt.status === 'authenticated' && vorher.status !== 'authenticated') {
      void beitrittAusfuehren();
    }
  });
}

/**
 * Was die App über ihre Instanz weiss: `stand` aus `GET /instanz` (null, bis
 * er da ist – oder für immer, wenn der Server ihn nicht kennt).
 */
interface InstanzZustand {
  stand: InstanzStand | null;
}

export const useInstanz = create<InstanzZustand>(() => ({ stand: null }));

/**
 * Der Name, unter dem die App auftritt: der der Instanz (auch einer
 * umbenannten ersten), sonst „Initiative“. „Initiative“ als Name der
 * Software (Versionszeile, Lizenzen) bleibt davon unberührt.
 */
export function useAppName(): string {
  const name = useInstanz((zustand) => (zustand.stand?.an ? zustand.stand.name : undefined));
  return name || appName();
}

/** Sind Instanzen auf diesem Server an? */
export function instanzenAn(): boolean {
  return useInstanz.getState().stand?.an === true;
}

/**
 * Beim Start: Stand holen und die Marke auflegen. Hat der Server keine
 * Instanzen (mehr), wird eine gemerkte Wahl vergessen – sonst stünden Token
 * und Daten unter einem Namen, den niemand mehr liest.
 */
export async function instanzLaden(): Promise<void> {
  let stand: InstanzStand;
  try {
    stand = await request<InstanzStand>('GET', '/instanz', { anonymous: true });
  } catch (error) {
    // Ein älterer Server kennt den Pfad nicht: wie ohne Instanzen.
    if (error instanceof ApiError && error.status === 404) {
      useInstanz.setState({ stand: { an: false } });
    }
    return;
  }
  // Vor dem Stand: Der Router beginnt damit neu (`App.tsx`).
  ersteWahl(stand);
  useInstanz.setState({ stand });
  if (!stand.an) {
    if (aktiveInstanz()) vergessen();
    return;
  }
  beitrittBeobachten();
  markeAnwenden(stand, await basisSymboleLesen());
}

export const instanzApi = {
  meine: () => request<{ items: Mitgliedschaft[] }>('GET', '/instanzen/meine').then((r) => r.items),
  beitreten: (code: string) =>
    request<{ id: number; slug: string; name: string }>('POST', '/instanzen/beitreten', {
      body: { code },
    }),
  markeSetzen: (body: {
    akzent?: string | null;
    hintergrundFuellen?: boolean;
    hintergrundFokus?: string | null;
  }) => request<void>('PATCH', '/instanz', { body }),
  bildSetzen: (art: BildArt, datei: Blob) =>
    request<void>('PUT', `/instanz/bild/${art}`, {
      body: datei,
      kopfzeilen: { 'content-type': datei.type || 'application/octet-stream' },
    }),
  bildLoeschen: (art: BildArt) => request<void>('DELETE', `/instanz/bild/${art}`),
  /* Nur globale Admins (Admin-Passwort). */
  alle: () =>
    request<{ items: InstanzVerwaltungDto[] }>('GET', '/admin/instanzen').then((r) => r.items),
  anlegen: (slug: string, name: string) =>
    request<InstanzVerwaltungDto>('POST', '/admin/instanzen', { body: { slug, name } }),
  aendern: (id: number, body: { name?: string; aktiv?: boolean; hosts?: string[] }) =>
    request<InstanzVerwaltungDto>('PATCH', `/admin/instanzen/${id}`, { body }),
  mitglieder: (id: number) =>
    request<{ items: InstanzMitgliedDto[] }>('GET', `/admin/instanzen/${id}/mitglieder`).then(
      (r) => r.items,
    ),
  adminSetzen: (id: number, konto: string, admin: boolean) =>
    request<void>(admin ? 'PUT' : 'DELETE', `/admin/instanzen/${id}/admins/${konto}`),
  /** Was beim Löschen geschieht – und ob es schon geht. */
  loeschenPruefen: (id: number) =>
    request<LoeschPruefung>('GET', `/admin/instanzen/${id}/loeschen`),
  loeschen: (id: number, kennung: string) =>
    request<LoeschBericht>('DELETE', `/admin/instanzen/${id}`, { body: { kennung } }),
  verlauf: () =>
    request<{ items: VerlaufEintrag[] }>('GET', '/admin/instanzen/protokoll').then((r) => r.items),
};

/** Die Bilder einer Instanz: Logo (App-Symbol), Hintergrund, Symbol für Mitteilungen. */
export type BildArt = 'logo' | 'hintergrund' | 'abzeichen';

export interface LoeschPruefung {
  id: number;
  slug: string;
  name: string;
  aktiv: boolean;
  leer: boolean;
  inhalt: {
    mitglieder: number;
    chats: number;
    nachrichten: number;
    anhaenge: number;
    sammlungen: number;
    termine: number;
  };
  abgeschaltetAt: string | null;
  /** Tage, bis eine abgeschaltete Instanz mit Inhalt gelöscht werden darf. */
  tageOffen: number;
  darf: boolean;
  grund: string | null;
  /** Konten, die nur hier Mitglied sind (sie behalten ihr Konto). */
  nurHier: number;
  auchWoanders: number;
  wirdGeloescht: boolean;
}

export interface LoeschBericht {
  umgezogen: number;
  geparkt: number;
  dateien: number;
}

export interface VerlaufEintrag {
  instanzId: number;
  slug: string;
  name: string;
  aktion: string;
  von: string | null;
  angaben: Record<string, unknown>;
  at: string;
}

export interface InstanzVerwaltungDto {
  id: number;
  slug: string;
  name: string;
  aktiv: boolean;
  hosts: string[];
  branding: Record<string, unknown>;
  mitglieder: number;
  admins: number;
  createdAt: string;
  abgeschaltetAt?: string | null;
  loeschenAb?: string | null;
  /** `https://<app>/i/<slug>/` – öffnet und installiert genau sie. */
  adresse?: string;
  /** Ob und wann sie sich löschen lässt (nicht für die erste). */
  loeschen?: LoeschPruefung | null;
}

export interface InstanzMitgliedDto {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
}
