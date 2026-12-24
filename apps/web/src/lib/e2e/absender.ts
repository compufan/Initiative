/**
 * Unterschrift je Absender (Stufe 6): Wer hat eine verschlüsselte Nachricht
 * wirklich geschrieben?
 *
 * Den Epochenschlüssel eines Chats haben alle Mitglieder – damit allein
 * könnte jedes Mitglied eine Nachricht „von“ jemand anderem verschlüsseln.
 * Deshalb unterschreibt das sendende Gerät jede Nachricht mit dem
 * ECDSA-Schlüssel seines Kontos (`absenderText` in `krypto.ts`: Chat,
 * Epoche, Absender, Bot, Nachrichtenkennung, Geheimtext). Der öffentliche
 * Teil steckt im Fingerabdruck und damit in der Sicherheitsnummer – tauscht
 * der Server ihn aus, zeigt der Chat „Schlüssel geändert“. Dafür rechnet das
 * Gerät den Fingerabdruck des aktuellen Schlüssels selbst (samt ECDH-Teil)
 * und gleicht ihn mit dem gemerkten ab (`kontaktPruefen`); frühere
 * Schlüssel gelten nur, wenn das Gerät sie so schon einmal gesehen hat
 * (`signaturSchluesselBekannt`), sonst ist der Absender `unbekannt`.
 *
 * Ergebnis je Nachricht (`metadata.e2eAbsender`):
 *  * `bestaetigt` – Unterschrift des Absenders passt.
 *  * `bot` – ein Bot des Chats hat unterschrieben (seine Nachricht oder sein
 *    Wortfilter). Nie als Mensch bestätigt.
 *  * `ungueltig` – Unterschrift passt nicht, gehört zu einer anderen Nachricht
 *    oder taucht ein zweites Mal auf → Warnung „Absender nicht bestätigt“;
 *    mitgeschickte Dateischlüssel werden nicht übernommen.
 *  * `fehlt` – keine Unterschrift, obwohl der Absender schon unterschreibt
 *    → dieselbe Warnung.
 *  * `alt` – keine Unterschrift, aus der Zeit davor → neutral.
 *  * `unbekannt` – unterschrieben, aber kein Schlüssel des Absenders zu
 *    bekommen (z. B. lange gegangen), oder nur mit einem früheren, den dieses
 *    Gerät nie an den Fingerabdruck gebunden sah → neutral.
 */
import { request } from '../api.js';
import type { E2eNutzlast } from './chats.js';
import { kontaktPruefen, signaturSchluesselBekannt } from './konto.js';
import { absenderText, gueltigeKennung, pruefenSchnell } from './krypto.js';
import { schreiben } from './schluesselbund.js';
import { tr } from '../sprache.js';

export type AbsenderStatus = 'bestaetigt' | 'bot' | 'ungueltig' | 'fehlt' | 'alt' | 'unbekannt';

/** Was der Chat als Warnung zeigt. */
export const ABSENDER_WARNUNG = tr('Absender nicht bestätigt');

export interface PersonSchluessel {
  userId: string;
  ecdsaPublic: string;
  /** Nur am aktuellen Schlüssel – für den selbst gerechneten Fingerabdruck. */
  ecdhPublic?: string | null;
  fingerabdruck: string;
  bis: string | null;
  signiertSeit: string | null;
}

export interface BotSchluessel {
  botId: string;
  name: string;
  erstellerId: string | null;
  ecdsaPublic: string;
}

export interface AbsenderDto {
  personen: PersonSchluessel[];
  bots: BotSchluessel[];
}

export interface AbsenderErgebnis {
  status: AbsenderStatus;
  /** Bei `bot`: welcher, und wer ihn eingerichtet hat. */
  bot?: { id: string; name: string; erstellerId: string | null };
}

/** Was eine Nachricht für die Prüfung mitbringen muss. */
export interface GepruefteNachricht {
  id: string;
  conversationId: string;
  senderId: string | null;
  clientId?: string | null;
  createdAt?: string;
  metadata: Record<string, unknown> & { e2e?: E2eNutzlast };
}

// ---------------------------------------------------------------------------
// Schlüssel holen: gebündelt je Chat, gemerkt für die Sitzung
// ---------------------------------------------------------------------------

interface Eintrag {
  /** Nur Schlüssel, die an den Fingerabdruck gebunden sind (siehe [`gebunden`]). */
  personen: PersonSchluessel[];
  /** Frühere Schlüssel, die dieses Gerät nie gebunden gesehen hat. */
  ungebunden: PersonSchluessel[];
  /** Seit wann der Absender laut Server unterschreibt. */
  signiertSeit: string | null;
  bot: BotSchluessel | null;
}

/**
 * Welche der Schlüssel, die der Server nennt, gelten: der aktuelle, wenn er
 * zum (selbst gerechneten, gemerkten) Fingerabdruck gehört – ein neuer
 * meldet „Schlüssel geändert“ wie überall –, frühere nur, wenn dieses Gerät
 * sie so schon kannte.
 */
async function gebunden(personen: PersonSchluessel[]): Promise<PersonSchluessel[]> {
  const raus: PersonSchluessel[] = [];
  for (const p of personen) {
    try {
      if (!p.bis && p.ecdhPublic) {
        const stand = await kontaktPruefen({
          userId: p.userId,
          ecdhPublic: p.ecdhPublic,
          ecdsaPublic: p.ecdsaPublic,
          fingerabdruck: '',
          geaendertAt: '',
        });
        raus.push({ ...p, fingerabdruck: stand.fingerabdruck });
      } else if (await signaturSchluesselBekannt(p.userId, p.ecdsaPublic)) {
        raus.push(p);
      }
    } catch {
      /* unlesbarer Schlüssel: gilt nicht */
    }
  }
  return raus;
}

const gemerkt = new Map<string, Promise<Eintrag>>();
const offen = new Map<string, Map<string, (e: Eintrag) => void>>();
let geplant: ReturnType<typeof setTimeout> | null = null;

/** Austauschbar für Tests. */
export const absenderQuelle = {
  holen: (conversationId: string, ids: string[]) =>
    request<AbsenderDto>('GET', `/conversations/${conversationId}/e2e/absender`, {
      query: { ids: ids.join(',') },
    }),
};

async function abarbeiten(): Promise<void> {
  geplant = null;
  const jetzt = [...offen.entries()];
  offen.clear();
  for (const [conversationId, wartende] of jetzt) {
    const ids = [...wartende.keys()];
    for (let i = 0; i < ids.length; i += 200) {
      const teil = ids.slice(i, i + 200);
      const dto = await absenderQuelle
        .holen(conversationId, teil)
        .catch((): AbsenderDto => ({ personen: [], bots: [] }));
      for (const id of teil) {
        const roh = dto.personen.filter((p) => p.userId === id);
        const personen = await gebunden(roh);
        const eintrag: Eintrag = {
          personen,
          ungebunden: roh.filter(
            (p) => p.bis && !personen.some((g) => g.ecdsaPublic === p.ecdsaPublic),
          ),
          signiertSeit: roh.find((p) => !p.bis)?.signiertSeit ?? null,
          bot: dto.bots.find((b) => b.botId === id) ?? null,
        };
        wartende.get(id)?.(eintrag);
        void fuerServiceWorker(id, eintrag);
      }
    }
  }
}

/** Der Service Worker prüft Mitteilungen ohne Netz – er liest dies hier. */
async function fuerServiceWorker(id: string, e: Eintrag): Promise<void> {
  if (e.personen.length === 0 && !e.bot) return;
  await schreiben(`absender:${id}`, {
    schluessel: e.bot ? [e.bot.ecdsaPublic] : e.personen.map((p) => p.ecdsaPublic),
    signiertSeit: e.signiertSeit,
  }).catch(() => undefined);
}

/** Schon einmal neu gefragt (nach einer unpassenden Unterschrift) – nicht bei jeder. */
const aufgefrischt = new Set<string>();

function holen(conversationId: string, id: string, neu = false): Promise<Eintrag> {
  const k = `${conversationId}|${id}`;
  const da = gemerkt.get(k);
  if (da && (!neu || aufgefrischt.has(k))) return da;
  if (neu) aufgefrischt.add(k);
  const p = new Promise<Eintrag>((fertig) => {
    let wartende = offen.get(conversationId);
    if (!wartende) {
      wartende = new Map();
      offen.set(conversationId, wartende);
    }
    const vorher = wartende.get(id);
    wartende.set(id, (e) => {
      vorher?.(e);
      fertig(e);
    });
    if (!geplant) geplant = setTimeout(() => void abarbeiten(), 15);
  });
  gemerkt.set(k, p);
  return p;
}

// ---------------------------------------------------------------------------
// Prüfen
// ---------------------------------------------------------------------------

/** Welche Nachricht trug welche Kennung – eine zweite mit derselben ist eine Wiederholung. */
const kennungen = new Map<string, string>();
/** Ab wann dieses Gerät von jemandem schon Unterschriften gesehen hat. */
const lokalSigniert = new Map<string, number>();

async function mitSchluesseln(
  schluessel: string[],
  text: string,
  signatur: string,
): Promise<boolean> {
  for (const k of schluessel) {
    if (await pruefenSchnell(k, text, signatur)) return true;
  }
  return false;
}

/** Prüft die Unterschrift einer verschlüsselten Nachricht. */
export async function absenderPruefen(n: GepruefteNachricht): Promise<AbsenderErgebnis> {
  const e2e = n.metadata.e2e;
  if (!e2e) return { status: 'alt' };
  const zeit = n.createdAt ? Date.parse(n.createdAt) : Number.NaN;

  if (!e2e.s) {
    if (!n.senderId) return { status: 'alt' };
    const eintrag = await holen(n.conversationId, n.senderId);
    const seit = eintrag.signiertSeit;
    const ab = Math.min(
      seit ? Date.parse(seit) : Infinity,
      lokalSigniert.get(n.senderId) ?? Infinity,
    );
    return { status: Number.isFinite(zeit) && zeit > ab ? 'fehlt' : 'alt' };
  }

  if (!gueltigeKennung(e2e.i)) return { status: 'ungueltig' };
  // Beim Senden ist die Kennung die clientId – passt sie nicht, gehört die
  // Unterschrift zu einer anderen Nachricht.
  if (gueltigeKennung(n.clientId) && n.clientId !== e2e.i) return { status: 'ungueltig' };
  const text = absenderText({
    conversationId: n.conversationId,
    epoche: e2e.e,
    senderId: n.senderId,
    botId: e2e.b ?? null,
    i: e2e.i,
    c: e2e.c,
  });

  let ergebnis: AbsenderErgebnis;
  if (e2e.b) {
    const angegeben = (n.metadata.bot as { id?: string } | undefined)?.id;
    if (angegeben && angegeben !== e2e.b) return { status: 'ungueltig' };
    let eintrag = await holen(n.conversationId, e2e.b);
    let echt = !!eintrag.bot && (await mitSchluesseln([eintrag.bot.ecdsaPublic], text, e2e.s));
    if (!echt && eintrag.bot) {
      eintrag = await holen(n.conversationId, e2e.b, true);
      echt = !!eintrag.bot && (await mitSchluesseln([eintrag.bot.ecdsaPublic], text, e2e.s));
    }
    if (!eintrag.bot) return { status: 'unbekannt' };
    if (!echt) return { status: 'ungueltig' };
    ergebnis = {
      status: 'bot',
      bot: { id: eintrag.bot.botId, name: eintrag.bot.name, erstellerId: eintrag.bot.erstellerId },
    };
  } else {
    if (!n.senderId) return { status: 'ungueltig' };
    let eintrag = await holen(n.conversationId, n.senderId);
    let echt = await mitSchluesseln(
      eintrag.personen.map((p) => p.ecdsaPublic),
      text,
      e2e.s,
    );
    if (!echt) {
      // Vielleicht hat sich der Schlüssel gerade geändert – einmal neu fragen.
      eintrag = await holen(n.conversationId, n.senderId, true);
      echt = await mitSchluesseln(
        eintrag.personen.map((p) => p.ecdsaPublic),
        text,
        e2e.s,
      );
    }
    if (eintrag.personen.length === 0) return { status: 'unbekannt' };
    if (!echt) {
      // Mit einem früheren Schlüssel, den das Gerät nie gebunden sah (neues
      // Gerät, alte Nachricht): weder bestätigt noch eine Warnung.
      const frueher = await mitSchluesseln(
        eintrag.ungebunden.map((p) => p.ecdsaPublic),
        text,
        e2e.s,
      );
      return { status: frueher ? 'unbekannt' : 'ungueltig' };
    }
    if (Number.isFinite(zeit)) {
      lokalSigniert.set(n.senderId, Math.min(lokalSigniert.get(n.senderId) ?? Infinity, zeit));
    }
    ergebnis = { status: 'bestaetigt' };
  }

  // Dieselbe unterschriebene Nachricht ein zweites Mal (vom Server kopiert)?
  const k = `${n.conversationId}|${e2e.b ?? n.senderId}|${e2e.i}`;
  const erste = kennungen.get(k);
  if (erste && erste !== n.id) return { status: 'ungueltig' };
  kennungen.set(k, n.id);
  return ergebnis;
}

/** Soll der Chat warnen? */
export function warnen(status: unknown): boolean {
  return status === 'ungueltig' || status === 'fehlt';
}

/** Abmelden / Tests: alles vergessen. */
export function absenderVergessen(): void {
  gemerkt.clear();
  aufgefrischt.clear();
  kennungen.clear();
  lokalSigniert.clear();
}
