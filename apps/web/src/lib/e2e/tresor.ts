/**
 * Der Tresor auf dem Gerät (Migration 0116): einrichten, Schloss, öffnen,
 * automatisch sperren.
 *
 * Der Tresorschlüssel `T` (32 Zufallsbytes) ist der Schlüssel der einzigen
 * Epoche der Tresorsammlung; Dateien darin bekommen ihre Päckchen wie in
 * jeder verschlüsselten Sammlung. Wo `T` liegt:
 *
 *  * ohne Schloss: für das eigene Konto verpackt (wie jeder Sammlungsschlüssel);
 *  * mit Schloss NUR in Hüllen (AES-GCM):
 *     - Passwort → PBKDF2-HMAC-SHA256, ≥ 600 000 Runden, Zufallssalz;
 *     - je Passkey → WebAuthn-PRF (32 Bytes vom Authenticator) → HKDF;
 *     - auf Wunsch der Wiederherstellungsschlüssel → HKDF.
 *
 * Geöffnet liegt `T` nur im Speicher (`tresorSpeicher.ts`), bis zur
 * automatischen Sperre, „Jetzt sperren“ oder dem Schließen der App.
 */
import { request } from '../api.js';
import { useSession } from '../../state/session.js';
import { e2eApi } from './api.js';
import { kontoschluessel } from './konto.js';
import {
  aesEntschluesseln,
  aesVerschluesseln,
  auspacken,
  b64,
  epochenschluessel,
  oeffentlich,
  pruefen,
  sicherungEntschluesseln,
  signieren,
  unb64,
  verpacken,
  wiederherstellungsschluesselLesen,
  zufall,
} from './krypto.js';
import { sammlungVerteilText } from './sammlungen.js';
import {
  istOffen,
  oeffnenMit,
  sperren,
  tresorIdSetzen,
  tresorSchluessel,
} from './tresorSpeicher.js';
import { tr } from '../sprache.js';

export const PBKDF2_ITERATIONEN = 600_000;
export const VORGABE_AUTO_SPERRE_MIN = 5;

const enc = new TextEncoder();

export interface TresorPasskey {
  id: string;
  name: string;
  credentialId: string;
  erstelltAt: string;
}

export interface TresorStand {
  collectionId: string;
  eingerichtet: boolean;
  schloss: boolean;
  passwort: boolean;
  passkeys: TresorPasskey[];
  wiederherstellung: boolean;
  wiederherstellungVeraltet: boolean;
  autoSperreMin: number;
  belegtBytes: number;
  anzahl: number;
  hoechstensBytes: number | null;
  gesperrt: { seit: string; grund: string } | null;
}

interface KontoHuelle {
  verpackt: string;
  signatur: string;
}
interface PasswortHuelle {
  salz: string;
  iterationen: number;
  huelle: string;
}
interface PasskeyHuelle {
  credentialId: string;
  prfSalz: string;
  huelle: string;
  name: string;
}
export interface SchlossAenderung {
  konto?: KontoHuelle;
  passwort?: PasswortHuelle;
  passwortEntfernen?: boolean;
  wiederherstellung?: { huelle: string };
  wiederherstellungEntfernen?: boolean;
  passkeys?: PasskeyHuelle[];
  passkeysEntfernen?: string[];
}

export const tresorApi = {
  stand: () => request<TresorStand>('GET', '/tresor-sammlung'),
  einrichten: (body: SchlossAenderung) =>
    request<TresorStand>('POST', '/tresor-sammlung/einrichten', { body }),
  schloss: (body: SchlossAenderung) =>
    request<TresorStand>('PUT', '/tresor-sammlung/schloss', { body }),
  oeffnen: (body: { art: 'passwort' | 'passkey' | 'wiederherstellung'; credentialId?: string }) =>
    request<{ huelle: string; salz?: string; iterationen?: number; prfSalz?: string }>(
      'POST',
      '/tresor-sammlung/oeffnen',
      { body },
    ),
  einstellungen: (autoSperreMin: number) =>
    request<TresorStand>('PUT', '/tresor-sammlung/einstellungen', { body: { autoSperreMin } }),
};

// ---------------------------------------------------------------------------
// Hüllen (rein rechnerisch – getestet in tresor.test.ts)
// ---------------------------------------------------------------------------

const ZWECK = {
  passwort: 'initiative-e2e/tresor-passwort',
  passkey: 'initiative-e2e/tresor-passkey',
  wiederherstellung: 'initiative-e2e/tresor-wiederherstellung',
} as const;
type Zweck = keyof typeof ZWECK;

function kopie(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const k = new Uint8Array(bytes.byteLength);
  k.set(bytes);
  return k;
}

/** PBKDF2-HMAC-SHA256 → AES-GCM-Schlüssel (nicht exportierbar). */
export async function passwortSchluessel(
  passwort: string,
  salz: Uint8Array,
  iterationen = PBKDF2_ITERATIONEN,
): Promise<CryptoKey> {
  if (iterationen < PBKDF2_ITERATIONEN) throw new Error('Zu wenige Runden');
  const basis = await crypto.subtle.importKey(
    'raw',
    enc.encode(passwort.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: kopie(salz), iterations: iterationen },
    basis,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** HKDF-SHA256 aus Geheimbytes (PRF-Ausgabe, Wiederherstellungsschlüssel). */
export async function ableiten(
  geheim: Uint8Array,
  salz: Uint8Array,
  zweck: Zweck,
): Promise<CryptoKey> {
  const basis = await crypto.subtle.importKey('raw', kopie(geheim), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: kopie(salz), info: enc.encode(ZWECK[zweck]) },
    basis,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function huelleBauen(
  schluessel: CryptoKey,
  roh: Uint8Array,
  zweck: Zweck,
): Promise<string> {
  return b64(await aesVerschluesseln(schluessel, roh, ZWECK[zweck]));
}

export class FalschesSchloss extends Error {}

export async function huelleOeffnen(
  schluessel: CryptoKey,
  huelle: string,
  zweck: Zweck,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const roh = await aesEntschluesseln(schluessel, unb64(huelle), ZWECK[zweck]);
    if (roh.length !== 32) throw new Error(tr('Länge'));
    return roh;
  } catch {
    throw new FalschesSchloss(
      zweck === 'passwort'
        ? tr('Das Passwort stimmt nicht.')
        : zweck === 'passkey'
          ? tr('Dieser Passkey öffnet den Tresor nicht.')
          : tr('Dieser Wiederherstellungsschlüssel öffnet den Tresor nicht.'),
    );
  }
}

export async function passwortHuelle(roh: Uint8Array, passwort: string): Promise<PasswortHuelle> {
  const salz = zufall(16);
  const schluessel = await passwortSchluessel(passwort, salz, PBKDF2_ITERATIONEN);
  return {
    salz: b64(salz),
    iterationen: PBKDF2_ITERATIONEN,
    huelle: await huelleBauen(schluessel, roh, 'passwort'),
  };
}

// ---------------------------------------------------------------------------
// Passkeys mit PRF
// ---------------------------------------------------------------------------

type PrfErgebnis = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

/**
 * Kann dieses Gerät Passkeys mit PRF? `ja`, `nein` – oder `vielleicht`, wenn
 * der Browser es nicht vorab sagt (dann zeigt erst das Anlegen, ob es geht).
 */
export async function prfVerfuegbar(): Promise<'ja' | 'nein' | 'vielleicht'> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    return 'nein';
  }
  const pkc = window.PublicKeyCredential as unknown as {
    getClientCapabilities?: () => Promise<Record<string, boolean>>;
  };
  if (typeof pkc.getClientCapabilities === 'function') {
    try {
      const f = await pkc.getClientCapabilities();
      if (f['extension:prf'] === true) return 'ja';
      if (f['extension:prf'] === false) return 'nein';
    } catch {
      /* unbekannt */
    }
  }
  return 'vielleicht';
}

async function prfHolen(credentialId: string, salz: Uint8Array): Promise<Uint8Array> {
  const antwort = (await navigator.credentials.get({
    publicKey: {
      challenge: zufall(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: unb64(credentialId) }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: kopie(salz) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const prf = (antwort?.getClientExtensionResults() as PrfErgebnis | undefined)?.prf;
  const first = prf?.results?.first;
  if (!first)
    throw new Error(tr('Dieser Passkey kann den Tresor nicht öffnen (keine PRF-Unterstützung).'));
  return new Uint8Array(first);
}

/** Einen neuen Passkey nur für den Tresor anlegen und seine Hülle bauen. */
export async function passkeyHuelle(roh: Uint8Array, name: string): Promise<PasskeyHuelle> {
  const salz = zufall(32);
  const ich = useSession.getState().user;
  const neu = (await navigator.credentials.create({
    publicKey: {
      challenge: zufall(32),
      rp: { name: tr('Initiative – Tresor'), id: location.hostname },
      user: {
        id: zufall(16),
        name: tr('{username} (Tresor)', { username: ich?.username ?? 'tresor' }),
        displayName: tr('{displayName} – Tresor', {
          displayName: ich?.displayName ?? tr('Tresor'),
        }),
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      extensions: { prf: { eval: { first: kopie(salz) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!neu) throw new Error(tr('Kein Passkey angelegt'));
  const credentialId = b64(new Uint8Array(neu.rawId));
  const ergebnis = (neu.getClientExtensionResults() as PrfErgebnis).prf;
  if (ergebnis && ergebnis.enabled === false) {
    throw new Error(
      tr('Dieser Passkey unterstützt kein PRF – damit lässt sich der Tresor nicht schützen.'),
    );
  }
  // Manche Geräte liefern die PRF-Ausgabe erst bei der ersten Anmeldung.
  const prf = ergebnis?.results?.first
    ? new Uint8Array(ergebnis.results.first)
    : await prfHolen(credentialId, salz);
  const schluessel = await ableiten(prf, salz, 'passkey');
  return {
    credentialId,
    prfSalz: b64(salz),
    huelle: await huelleBauen(schluessel, roh, 'passkey'),
    name: name.trim() || tr('Passkey'),
  };
}

// ---------------------------------------------------------------------------
// Abläufe
// ---------------------------------------------------------------------------

function meineId(): string {
  const id = useSession.getState().user?.id;
  if (!id) throw new Error(tr('Nicht angemeldet'));
  return id;
}

async function kontoHuelle(collectionId: string, roh: Uint8Array): Promise<KontoHuelle> {
  const konto = await kontoschluessel();
  if (!konto)
    throw new Error(tr('Richte zuerst die Verschlüsselung ein (Einstellungen → Verschlüsselung).'));
  const ich = meineId();
  // Der eigene Schlüssel kommt von DIESEM Gerät, nie vom Server – der könnte
  // sonst seinen nennen und bekäme den Tresorschlüssel.
  const verpackt = await verpacken((await oeffentlich(konto)).ecdhPublic, roh, 'sammlung');
  return {
    verpackt,
    signatur: await signieren(
      konto.ecdsa.privateKey,
      sammlungVerteilText(collectionId, 1, ich, verpackt),
    ),
  };
}

/** Den Wiederherstellungsschlüssel prüfen (passt er zur Kontosicherung?) und lesen. */
export async function wiederherstellungLesen(eingabe: string): Promise<Uint8Array<ArrayBuffer>> {
  const roh = await wiederherstellungsschluesselLesen(eingabe);
  if (!roh) throw new FalschesSchloss(tr('Das ist kein gültiger Wiederherstellungsschlüssel.'));
  const { sicherung } = await e2eApi.sicherung();
  if (!sicherung) throw new Error(tr('Für dein Konto liegt keine Sicherung vor.'));
  try {
    await sicherungEntschluesseln(sicherung, roh);
  } catch {
    throw new FalschesSchloss(
      tr('Dieser Wiederherstellungsschlüssel gehört nicht zu deinem Konto.'),
    );
  }
  return roh;
}

async function wiederherstellungsHuelle(roh: Uint8Array, eingabe: string) {
  const wh = await wiederherstellungLesen(eingabe);
  return {
    huelle: await huelleBauen(
      await ableiten(wh, new Uint8Array(0), 'wiederherstellung'),
      roh,
      'wiederherstellung',
    ),
  };
}

/** Stand holen und die Kennung merken. */
export async function tresorLaden(): Promise<TresorStand> {
  const stand = await tresorApi.stand();
  tresorIdSetzen(stand.collectionId);
  return stand;
}

async function oeffnenMitRoh(roh: Uint8Array): Promise<void> {
  oeffnenMit(await epochenschluessel(roh));
  autoSperre.anfassen();
}

export interface Einrichtung {
  /** Leer: ohne Schloss (der Tresor öffnet sich mit dem Konto). */
  passwort?: string;
  /** Wiederherstellungsschlüssel – dann damit zurückholbar. */
  wiederherstellung?: string;
}

export async function einrichten(stand: TresorStand, e: Einrichtung): Promise<TresorStand> {
  const roh = zufall(32);
  const body: SchlossAenderung = e.passwort
    ? {
        passwort: await passwortHuelle(roh, e.passwort),
        ...(e.wiederherstellung
          ? { wiederherstellung: await wiederherstellungsHuelle(roh, e.wiederherstellung) }
          : {}),
      }
    : { konto: await kontoHuelle(stand.collectionId, roh) };
  const neu = await tresorApi.einrichten(body);
  await oeffnenMitRoh(roh);
  return neu;
}

/** Ohne Schloss: mit dem Konto öffnen (der Schlüssel bleibt nur im Speicher). */
export async function mitKontoOeffnen(stand: TresorStand): Promise<void> {
  if (istOffen()) return;
  const konto = await kontoschluessel();
  if (!konto)
    throw new Error(
      tr('Auf diesem Gerät fehlen deine Schlüssel (Einstellungen → Verschlüsselung).'),
    );
  const e2e = await e2eApi.sammlung(stand.collectionId);
  const p = e2e.schluessel.find((s) => s.epoche === 1);
  if (!p) throw new Error(tr('Der Tresorschlüssel fehlt.'));
  // Unterschrieben hat ihn die eigene Hand – geprüft mit dem Schlüssel dieses Geräts.
  const echt = await pruefen(
    (await oeffentlich(konto)).ecdsaPublic,
    sammlungVerteilText(stand.collectionId, 1, meineId(), p.verpackt),
    p.signatur,
  );
  if (!echt) throw new Error(tr('Die Unterschrift des Tresorschlüssels passt nicht.'));
  await oeffnenMitRoh(await auspacken(konto.ecdh.privateKey, p.verpackt, 'sammlung'));
}

export async function mitPasswortOeffnen(passwort: string): Promise<void> {
  const h = await tresorApi.oeffnen({ art: 'passwort' });
  if (!h.salz || !h.iterationen) throw new Error(tr('Kein Passwort hinterlegt'));
  const schluessel = await passwortSchluessel(passwort, unb64(h.salz), h.iterationen);
  await oeffnenMitRoh(await huelleOeffnen(schluessel, h.huelle, 'passwort'));
}

export async function mitPasskeyOeffnen(credentialId: string): Promise<void> {
  const h = await tresorApi.oeffnen({ art: 'passkey', credentialId });
  const salz = unb64(h.prfSalz ?? '');
  const prf = await prfHolen(credentialId, salz);
  await oeffnenMitRoh(
    await huelleOeffnen(await ableiten(prf, salz, 'passkey'), h.huelle, 'passkey'),
  );
}

export async function mitWiederherstellungOeffnen(eingabe: string): Promise<void> {
  const wh = await wiederherstellungLesen(eingabe);
  const h = await tresorApi.oeffnen({ art: 'wiederherstellung' });
  await oeffnenMitRoh(
    await huelleOeffnen(
      await ableiten(wh, new Uint8Array(0), 'wiederherstellung'),
      h.huelle,
      'wiederherstellung',
    ),
  );
}

function offenRoh(): Uint8Array {
  const s = tresorSchluessel();
  if (!s) throw new Error(tr('Entsperre den Tresor zuerst.'));
  return s.roh;
}

/** Passwort setzen oder ändern (der Tresor muss offen sein). */
export async function passwortSetzen(
  stand: TresorStand,
  passwort: string,
  wiederherstellung?: string | null,
): Promise<TresorStand> {
  const roh = offenRoh();
  return tresorApi
    .schloss({
      passwort: await passwortHuelle(roh, passwort),
      ...(wiederherstellung
        ? { wiederherstellung: await wiederherstellungsHuelle(roh, wiederherstellung) }
        : wiederherstellung === null
          ? { wiederherstellungEntfernen: true }
          : {}),
    })
    .finally(() => void stand);
}

export async function passkeyHinzufuegen(name: string): Promise<TresorStand> {
  return tresorApi.schloss({ passkeys: [await passkeyHuelle(offenRoh(), name)] });
}

export async function wiederherstellungSetzen(eingabe: string | null): Promise<TresorStand> {
  const roh = offenRoh();
  return tresorApi.schloss(
    eingabe
      ? { wiederherstellung: await wiederherstellungsHuelle(roh, eingabe) }
      : { wiederherstellungEntfernen: true },
  );
}

/** Ein Teil des Schlosses weg – war es das letzte, liegt der Schlüssel wieder beim Konto. */
export async function schlossTeilEntfernen(
  stand: TresorStand,
  teil: { passwort?: boolean; passkey?: string },
): Promise<TresorStand> {
  const roh = offenRoh();
  const bleibtPasswort = stand.passwort && !teil.passwort;
  const bleibenPasskeys = stand.passkeys.filter((p) => p.credentialId !== teil.passkey).length;
  const offen = !bleibtPasswort && bleibenPasskeys === 0;
  return tresorApi.schloss({
    ...(teil.passwort ? { passwortEntfernen: true } : {}),
    ...(teil.passkey ? { passkeysEntfernen: [teil.passkey] } : {}),
    ...(offen ? { konto: await kontoHuelle(stand.collectionId, roh) } : {}),
  });
}

// ---------------------------------------------------------------------------
// Automatische Sperre
// ---------------------------------------------------------------------------

export interface Uhr {
  setTimeout: (f: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
}

/** Im Hintergrund so lange warten, bevor gesperrt wird (Dateiauswahl, kurzer App-Wechsel). */
export const HINTERGRUND_MS = 15_000;

/**
 * Sperrt nach `minuten` ohne Bedienung und wenn die App länger als
 * [`HINTERGRUND_MS`] im Hintergrund war. Uhr einsetzbar (Tests).
 */
export class AutoSperre {
  private ruhe: unknown = null;
  private hinten: unknown = null;
  private ms = VORGABE_AUTO_SPERRE_MIN * 60_000;

  constructor(
    private readonly sperre: () => void,
    private readonly offen: () => boolean,
    private readonly uhr: Uhr = {
      setTimeout: (f, ms) => globalThis.setTimeout(f, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    },
  ) {}

  minutenSetzen(minuten: number): void {
    this.ms = Math.min(60, Math.max(1, Math.round(minuten))) * 60_000;
    if (this.offen()) this.anfassen();
  }

  /** Bedienung: Zeit neu beginnen. */
  anfassen(): void {
    if (this.ruhe != null) this.uhr.clearTimeout(this.ruhe);
    this.ruhe = null;
    if (!this.offen()) return;
    this.ruhe = this.uhr.setTimeout(() => this.jetzt(), this.ms);
  }

  versteckt(): void {
    if (!this.offen() || this.hinten != null) return;
    this.hinten = this.uhr.setTimeout(() => this.jetzt(), HINTERGRUND_MS);
  }

  sichtbar(): void {
    if (this.hinten != null) this.uhr.clearTimeout(this.hinten);
    this.hinten = null;
    this.anfassen();
  }

  jetzt(): void {
    if (this.ruhe != null) this.uhr.clearTimeout(this.ruhe);
    if (this.hinten != null) this.uhr.clearTimeout(this.hinten);
    this.ruhe = null;
    this.hinten = null;
    this.sperre();
  }
}

export const autoSperre = new AutoSperre(sperren, istOffen);

let verdrahtet = false;
/** Einmal je Sitzung: Bedienung, Hintergrund und Schließen beobachten. */
export function autoSperreVerdrahten(): void {
  if (verdrahtet || typeof document === 'undefined') return;
  verdrahtet = true;
  let zuletzt = 0;
  const anfassen = () => {
    const jetzt = Date.now();
    if (jetzt - zuletzt < 2000) return;
    zuletzt = jetzt;
    autoSperre.anfassen();
  };
  for (const art of ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const) {
    document.addEventListener(art, anfassen, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') autoSperre.versteckt();
    else autoSperre.sichtbar();
  });
  window.addEventListener('pagehide', () => sperren());
}

export { sperren as jetztSperren, istOffen as tresorOffen };
