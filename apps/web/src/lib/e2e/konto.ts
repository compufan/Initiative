/**
 * Das eigene Schlüsselpaar: einrichten, wiederherstellen, an ein neues Gerät
 * weitergeben, Kontakte prüfen.
 */
import { e2eApi, type EigenesKontoDto, type GeraeteAnfrageDto, type KontoDto } from './api.js';
import {
  auspacken,
  b64,
  fingerabdruck,
  geraetecode,
  kontoAusGeheimnis,
  kontoErzeugen,
  kontoGeheimnis,
  oeffentlich,
  sicherungEntschluesseln,
  sicherungVerschluesseln,
  verpacken,
  wiederherstellungsschluesselErzeugen,
  wiederherstellungsschluesselLesen,
  type Kontoschluessel,
} from './krypto.js';
import { allesLoeschen, geheimAblegen, geheimLesen, lesen, schreiben } from './schluesselbund.js';
import { tr } from '../sprache.js';

let geladen: Promise<Kontoschluessel | null> | null = null;

/** Die eigenen Schlüssel auf diesem Gerät – `null`, wenn (noch) keine da sind. */
export function kontoschluessel(): Promise<Kontoschluessel | null> {
  if (!geladen) {
    geladen = (async () => {
      const geheim = await geheimLesen('konto').catch(() => undefined);
      return geheim ? kontoAusGeheimnis(geheim) : null;
    })();
    geladen.catch(() => (geladen = null));
  }
  return geladen;
}

async function lokalAblegen(geheim: Uint8Array, fp: string): Promise<void> {
  await geheimAblegen('konto', geheim);
  await schreiben('konto-fingerabdruck', fp);
  geladen = null;
}

export interface KontoStand {
  /** Hat das Konto (auf dem Server) Schlüssel? */
  server: EigenesKontoDto | null;
  /** Liegen sie auf diesem Gerät – und sind es dieselben? */
  lokal: boolean;
  /** Hat der Mensch bestätigt, den Wiederherstellungsschlüssel notiert zu haben? */
  notiert: boolean;
}

export async function kontoStand(): Promise<KontoStand> {
  const server = await e2eApi.konto();
  const fp = await lesen<string>('konto-fingerabdruck');
  const lokal = !!server && fp === server.fingerabdruck && !!(await kontoschluessel());
  const notiert = !!(await lesen<boolean>('notiert'));
  return { server, lokal, notiert: notiert && !!server?.hatSicherung };
}

/**
 * Schlüssel erzeugen (oder ersetzen) und den Wiederherstellungsschlüssel
 * liefern – der Mensch muss ihn sich notieren, der Server sieht ihn nie.
 * Ersetzen geht nur mit dem Passwort.
 */
export async function einrichten(passwort?: string): Promise<string> {
  const konto = await kontoErzeugen();
  const geheim = await kontoGeheimnis(konto);
  const pub = await oeffentlich(konto);
  const wiederherstellung = await wiederherstellungsschluesselErzeugen();
  const roh = (await wiederherstellungsschluesselLesen(wiederherstellung))!;
  const sicherung = await sicherungVerschluesseln(geheim, roh);
  const dto = await e2eApi.kontoSetzen({ ...pub, sicherung, passwort });
  await lokalAblegen(geheim, dto.fingerabdruck);
  await schreiben('notiert', false);
  return wiederherstellung;
}

/** Neuer Wiederherstellungsschlüssel (der alte gilt danach nicht mehr). */
export async function neueSicherung(): Promise<string> {
  const konto = await kontoschluessel();
  if (!konto) throw new Error(tr('Auf diesem Gerät sind keine Schlüssel'));
  const wiederherstellung = await wiederherstellungsschluesselErzeugen();
  const roh = (await wiederherstellungsschluesselLesen(wiederherstellung))!;
  await e2eApi.sicherungSetzen(await sicherungVerschluesseln(await kontoGeheimnis(konto), roh));
  await schreiben('notiert', false);
  return wiederherstellung;
}

export async function alsNotiertMarkieren(): Promise<void> {
  await schreiben('notiert', true);
}

export class FalscherSchluessel extends Error {
  constructor() {
    super(tr('Dieser Wiederherstellungsschlüssel passt nicht'));
  }
}

/** Mit dem Wiederherstellungsschlüssel auf diesem Gerät einrichten. */
export async function wiederherstellen(eingabe: string): Promise<void> {
  const roh = await wiederherstellungsschluesselLesen(eingabe);
  if (!roh) throw new FalscherSchluessel();
  const [{ sicherung }, server] = await Promise.all([e2eApi.sicherung(), e2eApi.konto()]);
  if (!sicherung || !server) throw new Error(tr('Für dieses Konto liegt keine Sicherung vor'));
  let geheim: Uint8Array<ArrayBuffer>;
  try {
    geheim = await sicherungEntschluesseln(sicherung, roh);
  } catch {
    throw new FalscherSchluessel();
  }
  const konto = await kontoAusGeheimnis(geheim);
  const fp = await fingerabdruck(await oeffentlich(konto));
  if (fp !== server.fingerabdruck) throw new FalscherSchluessel();
  await lokalAblegen(geheim, fp);
  await schreiben('notiert', true);
}

// ---------------------------------------------------------------------------
// Neues Gerät: Anfrage und Freigabe
// ---------------------------------------------------------------------------

export interface LaufendeAnfrage {
  id: string;
  code: string;
  /** Wartet auf die Freigabe und richtet das Gerät dann ein. */
  fertig: Promise<void>;
  abbrechen: () => void;
}

function geraetName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone|iPad/.test(ua)) return 'iPhone/iPad';
  if (/Android/.test(ua)) return tr('Android');
  if (/Mac/.test(ua)) return tr('Mac');
  if (/Windows/.test(ua)) return tr('Windows');
  if (/Linux/.test(ua)) return tr('Linux');
  return tr('Neues Gerät');
}

export async function geraetAnfragen(warten = 2000): Promise<LaufendeAnfrage> {
  const wegwerf = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const pub = b64(await crypto.subtle.exportKey('spki', wegwerf.publicKey));
  const anfrage = await e2eApi.anfrageAnlegen(pub, geraetName());
  const code = await geraetecode(pub);
  let aus = false;
  const fertig = (async () => {
    const server = await e2eApi.konto();
    while (!aus) {
      const stand = await e2eApi.anfrage(anfrage.id);
      if (stand.antwort) {
        const geheim = await auspacken(wegwerf.privateKey, stand.antwort, 'geraet');
        const konto = await kontoAusGeheimnis(geheim);
        const fp = await fingerabdruck(await oeffentlich(konto));
        if (!server || fp !== server.fingerabdruck) {
          throw new Error(tr('Die Freigabe passt nicht zu deinem Konto'));
        }
        await lokalAblegen(geheim, fp);
        await schreiben('notiert', !!server.hatSicherung);
        await e2eApi.anfrageLoeschen(anfrage.id).catch(() => undefined);
        return;
      }
      await new Promise((r) => setTimeout(r, warten));
    }
    throw new Error('abgebrochen');
  })();
  return {
    id: anfrage.id,
    code,
    fertig,
    abbrechen: () => {
      aus = true;
      void e2eApi.anfrageLoeschen(anfrage.id).catch(() => undefined);
    },
  };
}

export async function anfrageCode(anfrage: GeraeteAnfrageDto): Promise<string> {
  return geraetecode(anfrage.oeffentlich);
}

/** Auf dem vorhandenen Gerät: den Kontoschlüssel für das neue verpacken. */
export async function geraetFreigeben(anfrage: GeraeteAnfrageDto): Promise<void> {
  const konto = await kontoschluessel();
  if (!konto) throw new Error(tr('Auf diesem Gerät sind keine Schlüssel'));
  const verpackt = await verpacken(anfrage.oeffentlich, await kontoGeheimnis(konto), 'geraet');
  await e2eApi.anfrageBeantworten(anfrage.id, verpackt);
}

// ---------------------------------------------------------------------------
// Kontakte: Fingerabdrücke merken, Wechsel melden
// ---------------------------------------------------------------------------

export interface KontaktStand {
  fingerabdruck: string;
  /** Von Hand per Sicherheitsnummer bestätigt. */
  verifiziert: boolean;
  /** Der Schlüssel hat sich seit dem letzten Mal geändert. */
  gewechselt: boolean;
  /** Der frühere Schlüssel war von Hand geprüft – dann wird der neue nicht still benutzt. */
  warGeprueft?: boolean;
}

/**
 * Was dieses Gerät über den Schlüssel eines Kontakts weiß („Vertrauen beim
 * ersten Kontakt“). Ein neuer Fingerabdruck wird gemerkt, aber als
 * `gewechselt` gemeldet, bis der Mensch ihn bestätigt.
 */
export async function kontaktPruefen(konto: KontoDto): Promise<KontaktStand> {
  // Selbst gerechnet (beide Schlüssel), nie die Angabe des Servers.
  const fp = await fingerabdruck(konto);
  await signaturSchluesselMerken(konto.userId, konto.ecdsaPublic);
  const schluessel = `kontakt:${konto.userId}`;
  const alt = await lesen<KontaktStand>(schluessel);
  if (!alt) {
    const neu = { fingerabdruck: fp, verifiziert: false, gewechselt: false };
    await schreiben(schluessel, neu);
    return neu;
  }
  if (alt.fingerabdruck === fp) return alt;
  const neu = {
    fingerabdruck: fp,
    verifiziert: false,
    gewechselt: true,
    warGeprueft: alt.verifiziert || !!alt.warGeprueft,
  };
  await schreiben(schluessel, neu);
  return neu;
}

/**
 * Vor dem Verteilen eines neuen Schlüssels: Hat sich der Schlüssel eines von
 * Hand geprüften Kontakts geändert, geht nichts an den neuen, bis jemand die
 * Sicherheitsnummer verglichen hat. Sonst wäre die Prüfung wertlos – ein
 * Server könnte danach einfach seinen eigenen Schlüssel nennen.
 */
export async function empfaengerPruefen(mitglieder: KontoDto[]): Promise<void> {
  for (const m of mitglieder) {
    if ((await kontaktPruefen(m)).warGeprueft) {
      throw new Error(
        tr(
          'Jemand, dessen Sicherheitsnummer du geprüft hattest, hat einen neuen Schlüssel. Vergleicht die Nummer noch einmal: Chat-Info → Verschlüsselung.',
        ),
      );
    }
  }
}

export async function kontaktBestaetigen(konto: KontoDto, verifiziert: boolean): Promise<void> {
  await schreiben(`kontakt:${konto.userId}`, {
    fingerabdruck: await fingerabdruck(konto),
    verifiziert,
    gewechselt: false,
  });
}

/** So viele frühere Signaturschlüssel je Kontakt merkt sich das Gerät. */
const SIGNATUR_VERLAUF_MAX = 20;

/**
 * Signaturschlüssel, die dieses Gerät schon einmal als Teil des
 * Fingerabdrucks eines Kontakts gesehen hat (über [`kontaktPruefen`]). Ein
 * früherer Schlüssel, den der Server nennt, gilt nur, wenn er hier steht –
 * sonst könnte der Server einen „früheren“ unterschieben, an der
 * Sicherheitsnummer vorbei. So bleiben ältere Nachrichten prüfbar.
 */
async function signaturSchluesselMerken(userId: string, ecdsaPublic: string): Promise<void> {
  const k = `kontakt-signatur:${userId}`;
  const liste = (await lesen<string[]>(k)) ?? [];
  if (liste.includes(ecdsaPublic)) return;
  await schreiben(k, [...liste, ecdsaPublic].slice(-SIGNATUR_VERLAUF_MAX));
}

export async function signaturSchluesselBekannt(
  userId: string,
  ecdsaPublic: string,
): Promise<boolean> {
  return ((await lesen<string[]>(`kontakt-signatur:${userId}`)) ?? []).includes(ecdsaPublic);
}

/** Abmelden: alle Schlüssel dieses Geräts weg. */
export async function schluesselVergessen(): Promise<void> {
  geladen = null;
  await allesLoeschen();
}
