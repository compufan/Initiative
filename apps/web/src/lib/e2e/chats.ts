/**
 * Verschlüsselte Chats auf dem Gerät: Epochenschlüssel holen und prüfen,
 * neue Epochen anlegen, Nachrichten ver- und entschlüsseln.
 *
 * Ablauf beim Senden (`fuerSenden`):
 *   1. Stand des Chats holen (Server: an/aus, aktuelle Epoche, neu nötig?).
 *   2. Ist eine neue Epoche nötig (jemand kam oder ging), legt DIESES Gerät
 *      sie an: 32 Zufallsbytes, für jedes Mitglied mit dessen öffentlichem
 *      Schlüssel verpackt und unterschrieben. Ein anderes Gerät war
 *      schneller (409) → neu laden, dessen Epoche übernehmen.
 *   3. Mit dem Nachrichtenschlüssel der Epoche verschlüsseln; Chat, Epoche
 *      und Absender stecken als Zusatzdaten drin.
 *
 * Beim Empfangen prüft das Gerät die Unterschrift des Verteilers: Nur ein
 * Mitglied mit bekanntem Schlüssel kann einen Epochenschlüssel ausgeben –
 * der Server kann keinen eigenen unterschieben.
 */
import { ApiError } from '../api.js';
import { E2eAusFehler } from '../e2eHaken.js';
import { absenderVergessen } from './absender.js';
import { e2eApi, type ChatE2eDto, type KontoDto } from './api.js';
import { empfaengerPruefen, kontaktPruefen, kontoschluessel } from './konto.js';
import {
  absenderText,
  auspacken,
  epochenschluessel,
  gueltigeKennung,
  nachrichtAad,
  pruefen,
  signieren,
  textEntschluesseln,
  textVerschluesseln,
  verpacken,
  verteilText,
  zufall,
  type Epochenschluessel,
} from './krypto.js';
import { kreisPruefen, kreisVergessen } from './kreis.js';
import { entfernen, geheimAblegen, geheimLesen, lesen, schreiben } from './schluesselbund.js';
import { tr } from '../sprache.js';

/** Was in einer verschlüsselten Nachricht steckt. */
export interface Geheiminhalt {
  body?: string | null;
  /** Zusatzangaben, die nicht beim Server liegen sollen (Link-Vorschau, Dateien …). */
  meta?: Record<string, unknown>;
}

export interface E2eNutzlast {
  e: number;
  c: string;
  /** Kennung der Nachricht, die die Unterschrift bindet (Stufe 6). */
  i?: string;
  /** Unterschrift des Absenders über `absenderText` (Stufe 6). */
  s?: string;
  /** Hat ein Bot unterschrieben (seine Nachricht, sein Wortfilter): dessen Kennung. */
  b?: string;
}

const staende = new Map<string, ChatE2eDto>();
const schluessel = new Map<string, Promise<Epochenschluessel | null>>();
const hoerer = new Set<(conversationId: string) => void>();

/** Benachrichtigt, wenn sich der Stand eines Chats geändert hat. */
export function aufStandHoeren(f: (conversationId: string) => void): () => void {
  hoerer.add(f);
  return () => hoerer.delete(f);
}

export function standImSpeicher(conversationId: string): ChatE2eDto | undefined {
  return staende.get(conversationId);
}

function merken(conversationId: string, stand: ChatE2eDto): ChatE2eDto {
  staende.set(conversationId, stand);
  // Wer jetzt Schlüssel bekommt, mit dem Gemerkten vergleichen (Hinweis im Chat).
  void kreisPruefen(conversationId, stand);
  if (stand.an) void schreiben(warAn(conversationId), true).catch(() => undefined);
  for (const f of hoerer) f(conversationId);
  return stand;
}

const warAn = (conversationId: string) => `chat-war-an:${conversationId}`;

/**
 * War dieser Chat auf diesem Gerät schon verschlüsselt? Sagt der Server dann
 * „aus“, geht nichts still im Klartext hinaus: Erst muss es jemand gelesen
 * und mit [`ausBestaetigen`] hingenommen haben.
 */
export async function unbestaetigtAus(conversationId: string, stand: ChatE2eDto): Promise<boolean> {
  return !stand.an && (await lesen<boolean>(warAn(conversationId)).catch(() => undefined)) === true;
}

export async function ausBestaetigen(conversationId: string): Promise<void> {
  await entfernen(warAn(conversationId));
  for (const f of hoerer) f(conversationId);
}

async function klartextErlaubt(conversationId: string, stand: ChatE2eDto): Promise<null> {
  if (await unbestaetigtAus(conversationId, stand)) throw new E2eAusFehler();
  return null;
}

export async function standLaden(conversationId: string): Promise<ChatE2eDto> {
  const stand = merken(conversationId, await e2eApi.chat(conversationId));
  // Was der Server neu verpackt hat, gleich auspacken und ablegen.
  void auspackenAlle(conversationId, stand).then(() => nachreichen(conversationId, stand));
  return stand;
}

const ablage = (conversationId: string, epoche: number) => `epoche:${conversationId}:${epoche}`;

async function verteilerSchluessel(stand: ChatE2eDto, userId: string): Promise<KontoDto | null> {
  const bekannt = stand.mitglieder.find((m) => m.userId === userId);
  if (bekannt) return bekannt;
  // Hat den Chat inzwischen verlassen – dann eben direkt fragen.
  const liste = await e2eApi.schluessel([userId]).catch(() => []);
  return liste[0] ?? null;
}

async function auspackenAlle(conversationId: string, stand: ChatE2eDto): Promise<void> {
  for (const s of stand.schluessel) {
    const k = `${conversationId}:${s.epoche}`;
    if (!schluessel.has(k)) schluessel.set(k, auspackenEins(conversationId, stand, s.epoche));
    await schluessel.get(k);
  }
}

async function auspackenEins(
  conversationId: string,
  stand: ChatE2eDto,
  epoche: number,
): Promise<Epochenschluessel | null> {
  const lokal = await geheimLesen(ablage(conversationId, epoche)).catch(() => undefined);
  if (lokal) return epochenschluessel(lokal);
  const paeckchen = stand.schluessel.find((s) => s.epoche === epoche);
  const konto = await kontoschluessel();
  if (!paeckchen || !konto) return null;
  const verteiler = await verteilerSchluessel(stand, paeckchen.vonUserId);
  if (!verteiler) return null;
  // Neuer, noch ungeprüfter Schlüssel eines geprüften Kontakts: nichts annehmen.
  if (
    verteiler.userId !== (await meineKennung()) &&
    (await kontaktPruefen(verteiler)).warGeprueft
  ) {
    return null;
  }
  const echt = await pruefen(
    verteiler.ecdsaPublic,
    verteilText(conversationId, epoche, paeckchen.userId, paeckchen.verpackt),
    paeckchen.signatur,
  );
  if (!echt) {
    console.warn('E2E: Unterschrift eines Chat-Schlüssels passt nicht', conversationId, epoche);
    return null;
  }
  try {
    const roh = await auspacken(konto.ecdh.privateKey, paeckchen.verpackt, 'chat');
    await geheimAblegen(ablage(conversationId, epoche), roh);
    return epochenschluessel(roh);
  } catch {
    return null;
  }
}

/** Ein Päckchen aus der Gesamtliste (`/e2e/chat-schluessel`) öffnen – für die Suche. */
export async function schluesselAusPaeckchen(p: {
  conversationId: string;
  epoche: number;
  verpackt: string;
  vonUserId: string;
  signatur: string;
  vonEcdsaPublic: string | null;
}): Promise<Epochenschluessel | null> {
  const k = `${p.conversationId}:${p.epoche}`;
  const da = schluessel.get(k);
  if (da) return da;
  const arbeit = (async () => {
    const lokal = await geheimLesen(ablage(p.conversationId, p.epoche)).catch(() => undefined);
    if (lokal) return epochenschluessel(lokal);
    const konto = await kontoschluessel();
    if (!konto || !p.vonEcdsaPublic) return null;
    const echt = await pruefen(
      p.vonEcdsaPublic,
      verteilText(p.conversationId, p.epoche, (await meineKennung()) ?? '', p.verpackt),
      p.signatur,
    );
    if (!echt) return null;
    try {
      const roh = await auspacken(konto.ecdh.privateKey, p.verpackt, 'chat');
      await geheimAblegen(ablage(p.conversationId, p.epoche), roh);
      return epochenschluessel(roh);
    } catch {
      return null;
    }
  })();
  schluessel.set(k, arbeit);
  return arbeit;
}

let kennungHolen: (() => string | null) | null = null;
/** Wer bin ich? (Von `einbinden.ts` gesetzt – vermeidet einen Ring über den Sitzungszustand.) */
export function kennungQuelle(f: () => string | null): void {
  kennungHolen = f;
}
async function meineKennung(): Promise<string | null> {
  return kennungHolen?.() ?? null;
}

/** Der Schlüssel einer Epoche – aus dem Speicher, der Ablage oder vom Server. */
export async function schluesselFuer(
  conversationId: string,
  epoche: number,
): Promise<Epochenschluessel | null> {
  const k = `${conversationId}:${epoche}`;
  const da = schluessel.get(k);
  if (da) {
    const s = await da;
    if (s) return s;
  }
  const lokal = await geheimLesen(ablage(conversationId, epoche)).catch(() => undefined);
  if (lokal) {
    const s = epochenschluessel(lokal);
    schluessel.set(k, s);
    return s;
  }
  // Vielleicht neu verteilt – einmal nachsehen (gleichzeitige Fragen teilen sich das).
  let stand = staende.get(conversationId);
  if (!stand || !stand.schluessel.some((s) => s.epoche === epoche)) {
    stand = await standEinmal(conversationId);
  }
  if (!stand) return null;
  const p = auspackenEins(conversationId, stand, epoche);
  schluessel.set(k, p);
  return p;
}

const laufend = new Map<string, Promise<ChatE2eDto | undefined>>();
function standEinmal(conversationId: string): Promise<ChatE2eDto | undefined> {
  let p = laufend.get(conversationId);
  if (!p) {
    p = standLaden(conversationId)
      .catch(() => undefined)
      .finally(() => setTimeout(() => laufend.delete(conversationId), 3000));
    laufend.set(conversationId, p);
  }
  return p;
}

/** Eine neue Epoche: Schlüssel würfeln, für alle verpacken, unterschreiben. */
async function epocheBauen(conversationId: string, stand: ChatE2eDto, nummer: number) {
  const konto = await kontoschluessel();
  if (!konto) throw new KeineSchluessel();
  await empfaengerPruefen(stand.mitglieder);
  const roh = zufall(32);
  const liste = [];
  for (const m of stand.mitglieder) {
    const verpackt = await verpacken(m.ecdhPublic, roh, 'chat');
    liste.push({
      userId: m.userId,
      verpackt,
      signatur: await signieren(
        konto.ecdsa.privateKey,
        verteilText(conversationId, nummer, m.userId, verpackt),
      ),
    });
  }
  // Bots lesen mit (im Chat sichtbar als „🤖 Bot liest mit“).
  const bots = [];
  for (const b of stand.bots) {
    bots.push({ botId: b.id, verpackt: await verpacken(b.ecdhPublic, roh, 'chat') });
  }
  return { roh, epoche: { epoche: nummer, schluessel: liste, bots } };
}

async function epocheMerken(conversationId: string, nummer: number, roh: Uint8Array) {
  await geheimAblegen(ablage(conversationId, nummer), roh);
  schluessel.set(`${conversationId}:${nummer}`, epochenschluessel(roh));
}

export class KeineSchluessel extends Error {
  constructor() {
    super(tr('Richte zuerst die Verschlüsselung ein (Einstellungen → Verschlüsselung)'));
  }
}

/** Chat verschlüsseln (Admins in Gruppen, im Einzelchat beide). */
export async function einschalten(conversationId: string): Promise<ChatE2eDto> {
  let stand = await e2eApi.chat(conversationId);
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const { roh, epoche } = await epocheBauen(conversationId, stand, stand.epoche + 1);
    try {
      const neu = await e2eApi.chatEinschalten(conversationId, epoche);
      await epocheMerken(conversationId, epoche.epoche, roh);
      return merken(conversationId, neu);
    } catch (fehler) {
      if (!(fehler instanceof ApiError) || fehler.status !== 409) throw fehler;
      stand = await e2eApi.chat(conversationId);
      if (stand.an) return merken(conversationId, stand);
    }
  }
  throw new Error(tr('Die Mitglieder haben sich gerade geändert – bitte noch einmal'));
}

export async function ausschalten(conversationId: string): Promise<ChatE2eDto> {
  const stand = await e2eApi.chatAusschalten(conversationId);
  // Wer selbst ausschaltet, weiss es.
  await entfernen(warAn(conversationId));
  return merken(conversationId, stand);
}

/**
 * Bereit zum Senden: aktuelle Epoche samt Schlüssel, notfalls eine neue
 * angelegt. `null`: Der Chat ist nicht verschlüsselt.
 */
export async function fuerSenden(
  conversationId: string,
  frisch = false,
): Promise<{ epoche: number; schluessel: Epochenschluessel } | null> {
  let stand = !frisch && staende.get(conversationId);
  if (!stand) stand = await standLaden(conversationId);
  if (!stand.an) return klartextErlaubt(conversationId, stand);
  for (let versuch = 0; versuch < 4; versuch += 1) {
    if (!stand.neuNoetig) {
      const s = await schluesselFuer(conversationId, stand.epoche);
      if (s) return { epoche: stand.epoche, schluessel: s };
      // Den aktuellen Schlüssel haben wir nicht (noch nicht verteilt):
      // Eine neue Epoche schafft ihn – und schließt dabei niemanden aus.
    }
    const nummer = stand.epoche + 1;
    const { roh, epoche } = await epocheBauen(conversationId, stand, nummer);
    try {
      stand = merken(conversationId, await e2eApi.epocheAnlegen(conversationId, epoche));
      await epocheMerken(conversationId, nummer, roh);
    } catch (fehler) {
      if (!(fehler instanceof ApiError) || fehler.status !== 409) throw fehler;
      stand = await standLaden(conversationId);
      if (!stand.an) return klartextErlaubt(conversationId, stand);
    }
  }
  throw new Error(tr('Der Schlüssel dieses Chats ließ sich nicht erneuern'));
}

/** Päckchen für Mitglieder nachreichen, denen Epochen fehlen. */
async function nachreichen(conversationId: string, stand: ChatE2eDto): Promise<void> {
  if (stand.fehlend.length === 0) return;
  const konto = await kontoschluessel();
  if (!konto) return;
  const liste = [];
  for (const f of stand.fehlend.slice(0, 100)) {
    const empfaenger = stand.mitglieder.find((m) => m.userId === f.userId);
    const lokal = await geheimLesen(ablage(conversationId, f.epoche)).catch(() => undefined);
    if (!empfaenger || !lokal) continue;
    // Frühere Schlüssel nur an den bekannten Empfängerschlüssel (wie bei Dateien).
    if ((await kontaktPruefen(empfaenger)).gewechselt) continue;
    const verpackt = await verpacken(empfaenger.ecdhPublic, lokal, 'chat');
    liste.push({
      userId: f.userId,
      epoche: f.epoche,
      verpackt,
      signatur: await signieren(
        konto.ecdsa.privateKey,
        verteilText(conversationId, f.epoche, f.userId, verpackt),
      ),
    });
  }
  if (liste.length > 0) {
    await e2eApi.schluesselNachreichen(conversationId, liste).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Nachrichten
// ---------------------------------------------------------------------------

/**
 * Verschlüsseln und unterschreiben. `kennung` bindet die Unterschrift an
 * genau diese Nachricht: die `clientId` beim Senden (der Empfänger prüft,
 * dass sie passt), beim Bearbeiten die Kennung der ursprünglichen Fassung;
 * sonst eine neue.
 */
export async function verschluesseln(
  conversationId: string,
  senderId: string,
  bereit: { epoche: number; schluessel: Epochenschluessel },
  inhalt: Geheiminhalt,
  kennung?: string | null,
): Promise<E2eNutzlast> {
  const konto = await kontoschluessel();
  if (!konto) throw new KeineSchluessel();
  const c = await textVerschluesseln(
    bereit.schluessel.nachricht,
    inhalt,
    nachrichtAad(conversationId, bereit.epoche, senderId),
  );
  const i = gueltigeKennung(kennung) ? kennung : crypto.randomUUID();
  const s = await signieren(
    konto.ecdsa.privateKey,
    absenderText({ conversationId, epoche: bereit.epoche, senderId, botId: null, i, c }),
  );
  return { e: bereit.epoche, c, i, s };
}

export async function entschluesselnInhalt(
  conversationId: string,
  senderId: string,
  nutzlast: E2eNutzlast,
): Promise<Geheiminhalt | null> {
  const s = await schluesselFuer(conversationId, nutzlast.e);
  if (!s) return null;
  try {
    return await textEntschluesseln<Geheiminhalt>(
      s.nachricht,
      nutzlast.c,
      nachrichtAad(conversationId, nutzlast.e, senderId),
    );
  } catch {
    return null;
  }
}

/** Den Chat-Stand vergessen (Abmelden, oder nach einem Systemhinweis neu laden). */
export function standVergessen(conversationId?: string): void {
  if (conversationId) {
    staende.delete(conversationId);
    for (const f of hoerer) f(conversationId);
  } else {
    staende.clear();
    schluessel.clear();
    absenderVergessen();
    kreisVergessen();
  }
}
