import { tr } from '../sprache.js';

/**
 * Ende-zu-Ende-Verschlüsselung: die Bausteine, nur WebCrypto.
 *
 * Keine fremde Bibliothek – alles, was hier steht, kann jeder Browser (und
 * Node für die Tests) selbst: ECDH P-256, HKDF-SHA256, AES-256-GCM,
 * ECDSA P-256, HMAC-SHA256.
 *
 * ## Schlüssel
 *
 *  * **Kontoschlüssel** – je Konto ein ECDH-Paar (Schlüssel empfangen) und ein
 *    ECDSA-Paar (Schlüsselverteilung unterschreiben). Der private Teil liegt
 *    auf jedem Gerät, verschlüsselt mit einem nicht exportierbaren
 *    Geräteschlüssel (`schluesselbund.ts`), und – auf Wunsch – auf dem Server,
 *    verschlüsselt mit dem Wiederherstellungsschlüssel, den nur der Mensch
 *    kennt.
 *  * **Chat-Schlüssel je Epoche** – 32 Zufallsbytes. Daraus leitet HKDF ab:
 *    den Nachrichtenschlüssel (AES-GCM), den Suchschlüssel (HMAC, blinder
 *    Index) und den Dateischlüssel-Umschlag (AES-GCM).
 *  * **Dateischlüssel** – je Datei 32 Zufallsbytes, verpackt für jeden
 *    Behälter, in dem die Datei liegt.
 *
 * ## Verpacken für einen öffentlichen Schlüssel (ECIES)
 *
 *   Wegwerf-ECDH-Paar → gemeinsames Geheimnis mit dem Empfänger →
 *   HKDF(salt = Wegwerf-Schlüssel, info = Zweck) → AES-GCM.
 *   Format: `1` | Wegwerf-Schlüssel roh (65 Bytes) | IV (12) | Geheimtext.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

/** Neue Uint8Array mit eigenem ArrayBuffer (WebCrypto mag keine Ansichten auf SharedArrayBuffer). */
function frisch(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kopie = new Uint8Array(bytes.byteLength);
  kopie.set(bytes);
  return kopie;
}

export function zufall(laenge: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(laenge);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

// ---------------------------------------------------------------------------
// Kodierung
// ---------------------------------------------------------------------------

export function b64(bytes: Uint8Array | ArrayBuffer): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) {
    s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64(text: string): Uint8Array<ArrayBuffer> {
  const normal = text.replace(/-/g, '+').replace(/_/g, '/');
  const s = atob(normal + '='.repeat((4 - (normal.length % 4)) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

export function hex(bytes: Uint8Array | ArrayBuffer): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
}

function verbinden(...teile: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const laenge = teile.reduce((s, t) => s + t.length, 0);
  const out = new Uint8Array(laenge);
  let stelle = 0;
  for (const t of teile) {
    out.set(t, stelle);
    stelle += t.length;
  }
  return out;
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await subtle().digest('SHA-256', frisch(bytes)));
}

// ---------------------------------------------------------------------------
// Kontoschlüssel
// ---------------------------------------------------------------------------

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

export interface Kontoschluessel {
  ecdh: CryptoKeyPair;
  ecdsa: CryptoKeyPair;
}

/** Was der Server und die anderen sehen: beide öffentlichen Schlüssel (SPKI, base64url). */
export interface OeffentlicherSchluessel {
  ecdhPublic: string;
  ecdsaPublic: string;
}

/** Die privaten Schlüssel als Bytes (JSON aus zwei JWK) – nur verpackt speichern. */
export type Kontogeheimnis = Uint8Array<ArrayBuffer>;

export async function kontoErzeugen(): Promise<Kontoschluessel> {
  const ecdh = (await subtle().generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
  const ecdsa = (await subtle().generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { ecdh, ecdsa };
}

export async function kontoGeheimnis(k: Kontoschluessel): Promise<Kontogeheimnis> {
  const ecdh = await subtle().exportKey('jwk', k.ecdh.privateKey);
  const ecdsa = await subtle().exportKey('jwk', k.ecdsa.privateKey);
  return enc.encode(JSON.stringify({ v: 1, ecdh, ecdsa }));
}

/** Aus dem Geheimnis wieder ein Schlüsselpaar – die öffentlichen Teile stecken im JWK. */
export async function kontoAusGeheimnis(geheim: Kontogeheimnis): Promise<Kontoschluessel> {
  const { ecdh, ecdsa } = JSON.parse(dec.decode(geheim)) as {
    ecdh: JsonWebKey;
    ecdsa: JsonWebKey;
  };
  const oeffentlich = (jwk: JsonWebKey): JsonWebKey => ({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    ext: true,
  });
  return {
    ecdh: {
      privateKey: await subtle().importKey('jwk', ecdh, ECDH, true, ['deriveBits']),
      publicKey: await subtle().importKey('jwk', oeffentlich(ecdh), ECDH, true, []),
    },
    ecdsa: {
      privateKey: await subtle().importKey('jwk', ecdsa, ECDSA, true, ['sign']),
      publicKey: await subtle().importKey('jwk', oeffentlich(ecdsa), ECDSA, true, ['verify']),
    },
  };
}

export async function oeffentlich(k: Kontoschluessel): Promise<OeffentlicherSchluessel> {
  return {
    ecdhPublic: b64(await subtle().exportKey('spki', k.ecdh.publicKey)),
    ecdsaPublic: b64(await subtle().exportKey('spki', k.ecdsa.publicKey)),
  };
}

/** Fingerabdruck wie der Server ihn rechnet: SHA-256 über beide SPKI, hex. */
export async function fingerabdruck(o: OeffentlicherSchluessel): Promise<string> {
  return hex(await sha256(verbinden(unb64(o.ecdhPublic), unb64(o.ecdsaPublic))));
}

// ---------------------------------------------------------------------------
// Symmetrisch
// ---------------------------------------------------------------------------

async function hkdfBits(geheim: Uint8Array, salt: Uint8Array, info: string, bits = 256) {
  const basis = await subtle().importKey('raw', frisch(geheim), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await subtle().deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: frisch(salt), info: enc.encode(info) },
      basis,
      bits,
    ),
  );
}

async function aesSchluessel(roh: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', frisch(roh), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM: IV (12) | Geheimtext. Ohne `iv` ein zufälliger. */
export async function aesVerschluesseln(
  schluessel: CryptoKey,
  klartext: Uint8Array,
  aad = '',
  iv: Uint8Array<ArrayBuffer> = zufall(12),
): Promise<Uint8Array<ArrayBuffer>> {
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    schluessel,
    frisch(klartext),
  );
  return verbinden(iv, new Uint8Array(ct));
}

export async function aesEntschluesseln(
  schluessel: CryptoKey,
  paket: Uint8Array,
  aad = '',
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = frisch(paket.subarray(0, 12));
  const ct = frisch(paket.subarray(12));
  return new Uint8Array(
    await subtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      schluessel,
      ct,
    ),
  );
}

// ---------------------------------------------------------------------------
// Verpacken für einen öffentlichen Schlüssel
// ---------------------------------------------------------------------------

export async function verpacken(
  empfaengerEcdhPublic: string,
  klartext: Uint8Array,
  zweck: string,
): Promise<string> {
  const empfaenger = await subtle().importKey('spki', unb64(empfaengerEcdhPublic), ECDH, false, []);
  const wegwerf = (await subtle().generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
  const roh = new Uint8Array(await subtle().exportKey('raw', wegwerf.publicKey));
  const geteilt = new Uint8Array(
    await subtle().deriveBits({ name: 'ECDH', public: empfaenger }, wegwerf.privateKey, 256),
  );
  const schluessel = await aesSchluessel(await hkdfBits(geteilt, roh, `initiative-e2e/${zweck}`));
  const paket = await aesVerschluesseln(schluessel, klartext, zweck);
  return b64(verbinden(new Uint8Array([1]), roh, paket));
}

export async function auspacken(
  eigenerEcdhPrivate: CryptoKey,
  verpackt: string,
  zweck: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = unb64(verpackt);
  if (bytes[0] !== 1) throw new Error(tr('Unbekanntes Schlüsselformat'));
  const roh = frisch(bytes.subarray(1, 66));
  const wegwerf = await subtle().importKey('raw', roh, ECDH, false, []);
  const geteilt = new Uint8Array(
    await subtle().deriveBits({ name: 'ECDH', public: wegwerf }, eigenerEcdhPrivate, 256),
  );
  const schluessel = await aesSchluessel(await hkdfBits(geteilt, roh, `initiative-e2e/${zweck}`));
  return aesEntschluesseln(schluessel, bytes.subarray(66), zweck);
}

// ---------------------------------------------------------------------------
// Unterschriften
// ---------------------------------------------------------------------------

const SIGNATUR = { name: 'ECDSA', hash: 'SHA-256' } as const;

export async function signieren(privat: CryptoKey, text: string): Promise<string> {
  return b64(await subtle().sign(SIGNATUR, privat, enc.encode(text)));
}

export async function pruefen(
  ecdsaPublic: string,
  text: string,
  signatur: string,
): Promise<boolean> {
  try {
    const schluessel = await subtle().importKey('spki', unb64(ecdsaPublic), ECDSA, false, [
      'verify',
    ]);
    return await subtle().verify(SIGNATUR, schluessel, unb64(signatur), enc.encode(text));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Wiederherstellungsschlüssel
// ---------------------------------------------------------------------------

/** Crockford-Base32: ohne I, L, O, U – nichts zum Verwechseln beim Abtippen. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let wert = 0;
  let out = '';
  for (const b of bytes) {
    wert = (wert << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(wert >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(wert << (5 - bits)) & 31];
  return out;
}

function unbase32(text: string): Uint8Array<ArrayBuffer> | null {
  let bits = 0;
  let wert = 0;
  const out: number[] = [];
  for (const z of text) {
    const i = ALPHABET.indexOf(z);
    if (i < 0) return null;
    wert = ((wert << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((wert >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** 18 Zufallsbytes + 2 Prüfbytes = 32 Zeichen in 8 Vierergruppen. */
export async function wiederherstellungsschluesselErzeugen(): Promise<string> {
  const kern = zufall(18);
  const pruef = (await sha256(kern)).subarray(0, 2);
  const text = base32(verbinden(kern, pruef));
  return text.match(/.{4}/g)!.join('-');
}

/** Liest den Schlüssel, wie ein Mensch ihn abtippt; `null` bei Tippfehler. */
export async function wiederherstellungsschluesselLesen(
  eingabe: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const normal = eingabe
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (normal.length !== 32) return null;
  const bytes = unbase32(normal);
  if (!bytes || bytes.length !== 20) return null;
  const kern = bytes.subarray(0, 18);
  const pruef = (await sha256(kern)).subarray(0, 2);
  if (pruef[0] !== bytes[18] || pruef[1] !== bytes[19]) return null;
  return frisch(kern);
}

export async function sicherungVerschluesseln(
  geheim: Kontogeheimnis,
  wiederherstellung: Uint8Array,
): Promise<string> {
  const schluessel = await aesSchluessel(
    await hkdfBits(wiederherstellung, new Uint8Array(0), 'initiative-e2e/sicherung'),
  );
  return b64(await aesVerschluesseln(schluessel, geheim, 'sicherung'));
}

export async function sicherungEntschluesseln(
  sicherung: string,
  wiederherstellung: Uint8Array,
): Promise<Kontogeheimnis> {
  const schluessel = await aesSchluessel(
    await hkdfBits(wiederherstellung, new Uint8Array(0), 'initiative-e2e/sicherung'),
  );
  return aesEntschluesseln(schluessel, unb64(sicherung), 'sicherung');
}

// ---------------------------------------------------------------------------
// Sicherheitsnummer und Gerätecode
// ---------------------------------------------------------------------------

const EMOJIS = [
  '🐶',
  '🐱',
  '🦊',
  '🐻',
  '🐼',
  '🐨',
  '🐯',
  '🦁',
  '🐮',
  '🐷',
  '🐸',
  '🐵',
  '🐔',
  '🐧',
  '🐦',
  '🦆',
  '🦉',
  '🐴',
  '🦄',
  '🐝',
  '🐛',
  '🦋',
  '🐌',
  '🐢',
  '🐍',
  '🐙',
  '🦀',
  '🐬',
  '🐳',
  '🌵',
  '🌲',
  '🌻',
  '🍄',
  '🌙',
  '⭐',
  '🔥',
  '🌈',
  '❄️',
  '🍎',
  '🍋',
  '🍌',
  '🍉',
  '🍇',
  '🍓',
  '🥕',
  '🌽',
  '🍕',
  '🎂',
  '⚽',
  '🎸',
  '🎈',
  '🎁',
  '📚',
  '✏️',
  '🔑',
  '🔔',
  '⚓',
  '🚲',
  '🚀',
  '⛵',
  '🏠',
  '⏰',
  '☂️',
  '🎩',
];

export interface Sicherheitsnummer {
  /** 12 Gruppen à 5 Ziffern. */
  ziffern: string[];
  /** 8 Bilder – leichter zu vergleichen, wenn man nebeneinander sitzt. */
  emojis: string[];
}

/** Dieselbe Nummer auf beiden Seiten: die Fingerabdrücke werden sortiert. */
export async function sicherheitsnummer(a: string, b: string): Promise<Sicherheitsnummer> {
  const [x, y] = [a, b].sort();
  const h = await sha256(enc.encode(`initiative-sicherheitsnummer|${x}|${y}`));
  const h2 = await sha256(h);
  const alle = verbinden(h, h2);
  const ziffern: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const n =
      ((alle[i * 5] << 24) | (alle[i * 5 + 1] << 16) | (alle[i * 5 + 2] << 8) | alle[i * 5 + 3]) >>>
      0;
    ziffern.push(String(n % 100000).padStart(5, '0'));
  }
  const emojis = Array.from(h.subarray(0, 8), (b) => EMOJIS[b % 64]);
  return { ziffern, emojis };
}

/**
 * Zwölf Ziffern (drei Vierergruppen), die beide Geräte aus dem
 * Anfrageschlüssel rechnen.
 *
 * Nicht weniger: Der Code ist alles, was eine untergeschobene Anfrage des
 * Servers verrät. Bei sechs Ziffern (20 Bit) hätte ein Server, der mitlesen
 * will, sich vorab für JEDEN Code einen passenden Wegwerf-Schlüssel
 * ausrechnen können (eine Million Schlüssel – Sekunden), die echte Anfrage
 * gegen seine mit demselben Code getauscht und den Kontoschlüssel bekommen.
 * Mit 12 Ziffern (~40 Bit) ist weder die Tabelle noch das Suchen in den
 * 15 Minuten einer Anfrage machbar.
 */
export async function geraetecode(oeffentlicherSchluessel: string): Promise<string> {
  const h = await sha256(enc.encode(`initiative-geraet|${oeffentlicherSchluessel}`));
  let n = 0n;
  for (const b of h.subarray(0, 8)) n = (n << 8n) | BigInt(b);
  const ziffern = (n % 1_000_000_000_000n).toString().padStart(12, '0');
  return ziffern.match(/.{4}/g)!.join(' ');
}

// ---------------------------------------------------------------------------
// Chat-Schlüssel (je Epoche)
// ---------------------------------------------------------------------------

export interface Epochenschluessel {
  /** Die rohen 32 Bytes – nur zum Weiterverpacken. */
  roh: Uint8Array<ArrayBuffer>;
  nachricht: CryptoKey;
  /** HMAC-Schlüssel für den blinden Suchindex. */
  suche: CryptoKey;
  /** Umschlag für Dateischlüssel. */
  datei: CryptoKey;
}

export async function epochenschluessel(roh: Uint8Array): Promise<Epochenschluessel> {
  const salt = new Uint8Array(0);
  const suche = await subtle().importKey(
    'raw',
    await hkdfBits(roh, salt, 'initiative-e2e/suche'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return {
    roh: frisch(roh),
    nachricht: await aesSchluessel(await hkdfBits(roh, salt, 'initiative-e2e/nachricht')),
    suche,
    datei: await aesSchluessel(await hkdfBits(roh, salt, 'initiative-e2e/datei')),
  };
}

/** Der Text, den der Verteiler eines Epochenschlüssels unterschreibt. */
export function verteilText(
  conversationId: string,
  epoche: number,
  userId: string,
  verpackt: string,
): string {
  return `initiative-e2e/verteilen|${conversationId}|${epoche}|${userId}|${verpackt}`;
}

/** Zusatzdaten einer Nachricht: An Chat und Absender gebunden – der Server kann sie nicht umhängen. */
export function nachrichtAad(conversationId: string, epoche: number, senderId: string): string {
  return `initiative-e2e/nachricht|${conversationId}|${epoche}|${senderId}`;
}

// ---------------------------------------------------------------------------
// Unterschrift je Absender (Stufe 6)
// ---------------------------------------------------------------------------

/**
 * Der Text, den der Absender einer verschlüsselten Nachricht unterschreibt
 * (Server: `services::verschluesselung::absender_text`). Chat, Epoche,
 * Absender, Bot und Nachrichtenkennung stehen darin – eine Unterschrift passt
 * nur genau zu dieser Nachricht in genau diesem Chat. `senderId`/`botId`
 * leer, wenn es keinen gibt.
 */
export function absenderText(t: {
  conversationId: string;
  epoche: number;
  senderId: string | null;
  botId: string | null;
  i: string;
  c: string;
}): string {
  return `initiative-e2e/absender|1|${t.conversationId}|${t.epoche}|${t.senderId ?? ''}|${t.botId ?? ''}|${t.i}|${t.c}`;
}

/** Eine Nachrichtenkennung, wie der Server sie annimmt (base64url, höchstens 64). */
export function gueltigeKennung(i: unknown): i is string {
  return typeof i === 'string' && i.length > 0 && i.length <= 64 && /^[A-Za-z0-9_-]+$/.test(i);
}

const signaturSchluessel = new Map<string, Promise<CryptoKey | null>>();

/** Öffentlichen Signaturschlüssel einmal importieren und merken. */
function signaturSchluesselImport(spki: string): Promise<CryptoKey | null> {
  let k = signaturSchluessel.get(spki);
  if (!k) {
    k = subtle()
      .importKey('spki', unb64(spki), ECDSA, false, ['verify'])
      .catch(() => null);
    signaturSchluessel.set(spki, k);
  }
  return k;
}

/** Wie [`pruefen`], aber mit gemerkten Schlüsseln – für lange Verläufe. */
export async function pruefenSchnell(
  ecdsaPublic: string,
  text: string,
  signatur: string,
): Promise<boolean> {
  try {
    const k = await signaturSchluesselImport(ecdsaPublic);
    if (!k) return false;
    const sig = unb64(signatur);
    if (sig.length !== 64) return false;
    return await subtle().verify(SIGNATUR, k, sig, enc.encode(text));
  } catch {
    return false;
  }
}

export async function textVerschluesseln(
  schluessel: CryptoKey,
  inhalt: unknown,
  aad: string,
): Promise<string> {
  return b64(await aesVerschluesseln(schluessel, enc.encode(JSON.stringify(inhalt)), aad));
}

export async function textEntschluesseln<T>(
  schluessel: CryptoKey,
  paket: string,
  aad: string,
): Promise<T> {
  return JSON.parse(dec.decode(await aesEntschluesseln(schluessel, unb64(paket), aad))) as T;
}

// ---------------------------------------------------------------------------
// Blinder Suchindex
// ---------------------------------------------------------------------------

/** HMAC eines Such-Token, gekürzt auf 128 Bit (hex) – mehr braucht Gleichheit nicht. */
export async function blindToken(suche: CryptoKey, token: string): Promise<string> {
  const mac = new Uint8Array(await subtle().sign('HMAC', suche, enc.encode(token)));
  return hex(mac.subarray(0, 16));
}

export async function blindTokens(suche: CryptoKey, token: Iterable<string>): Promise<string[]> {
  return Promise.all(Array.from(token, (t) => blindToken(suche, t)));
}

// ---------------------------------------------------------------------------
// Dateien
// ---------------------------------------------------------------------------

/** Größe eines Klartext-Stücks beim Verschlüsseln von Dateien (1 MiB). */
export const DATEI_STUECK = 1024 * 1024;
/** Je Stück kommen IV (12) und Tag (16) dazu. */
export const DATEI_ZUSATZ = 28;

export async function dateischluesselErzeugen(): Promise<{
  roh: Uint8Array<ArrayBuffer>;
  schluessel: CryptoKey;
}> {
  const roh = zufall(32);
  return { roh, schluessel: await aesSchluessel(roh) };
}

export async function dateischluessel(roh: Uint8Array): Promise<CryptoKey> {
  return aesSchluessel(roh);
}

/**
 * Der Schlüssel für das, was Geräte aus dem INHALT einer Datei lesen (Text,
 * Stellen, Vektoren; `lib/geheimIndex`): aus dem Dateischlüssel abgeleitet –
 * wer die Datei öffnen kann, kann auch das öffnen, und sonst niemand.
 */
export async function inhaltsschluessel(dateiRoh: Uint8Array): Promise<CryptoKey> {
  return aesSchluessel(await hkdfBits(dateiRoh, new Uint8Array(0), 'initiative-e2e/inhalt'));
}

/**
 * Eine Datei stückweise: Jedes Stück (1 MiB) für sich mit AES-GCM, Stücknummer
 * und „letztes“ als Zusatzdaten – kein Stück lässt sich vertauschen,
 * weglassen oder anhängen. Passt zum fortsetzbaren Upload: das Ergebnis ist
 * ein gewöhnlicher Blob.
 *
 * Der IV ist die Stücknummer (je Datei ein eigener Schlüssel, also nie
 * doppelt). So ergibt ein zweites Verschlüsseln derselben Datei mit demselben
 * Schlüssel genau dieselben Bytes – ein abgebrochener Upload lässt sich nach
 * einem Neustart fortsetzen, ohne Schon-Gesendetes neu zu schicken.
 */
export async function dateiVerschluesseln(schluessel: CryptoKey, datei: Blob): Promise<Blob> {
  const teile: BlobPart[] = [];
  const anzahl = Math.max(1, Math.ceil(datei.size / DATEI_STUECK));
  for (let i = 0; i < anzahl; i += 1) {
    const stueck = new Uint8Array(
      await datei.slice(i * DATEI_STUECK, (i + 1) * DATEI_STUECK).arrayBuffer(),
    );
    const iv = new Uint8Array(12);
    iv[0] = 1;
    new DataView(iv.buffer).setUint32(8, i);
    teile.push(await aesVerschluesseln(schluessel, stueck, `datei|${i}|${i === anzahl - 1}`, iv));
  }
  return new Blob(teile, { type: 'application/octet-stream' });
}

export async function dateiEntschluesseln(
  schluessel: CryptoKey,
  geheim: Blob,
  typ = 'application/octet-stream',
): Promise<Blob> {
  const teile: BlobPart[] = [];
  const gross = DATEI_STUECK + DATEI_ZUSATZ;
  const anzahl = Math.max(1, Math.ceil(geheim.size / gross));
  for (let i = 0; i < anzahl; i += 1) {
    const stueck = new Uint8Array(await geheim.slice(i * gross, (i + 1) * gross).arrayBuffer());
    teile.push(await aesEntschluesseln(schluessel, stueck, `datei|${i}|${i === anzahl - 1}`));
  }
  return new Blob(teile, { type: typ });
}

/** Klartextgröße zu einer Geheimtextgröße (für Fortschritt und Anzeige). */
export function klartextGroesse(geheim: number): number {
  const gross = DATEI_STUECK + DATEI_ZUSATZ;
  const anzahl = Math.max(1, Math.ceil(geheim / gross));
  return geheim - anzahl * DATEI_ZUSATZ;
}
