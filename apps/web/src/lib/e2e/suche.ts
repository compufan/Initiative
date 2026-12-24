/**
 * Suche in verschlüsselten Chats – der blinde Index.
 *
 * Beim Senden rechnet das Gerät aus dem Klartext dieselben Such-Token wie der
 * Server für Klartext-Chats (`@initiative/shared` `suchToken`: ganze Wörter,
 * Wortanfänge, Trigramme) und schickt statt der Token deren HMAC mit dem
 * Suchschlüssel der Epoche. Der Server sieht nur Zufallswerte, kann aber
 * Gleichheit prüfen.
 *
 * Beim Suchen rechnet das Gerät für jeden Begriff der Anfrage dieselben
 * HMAC – für jede Epoche jedes verschlüsselten Chats und jeder
 * verschlüsselten Sammlung (Dateinamen), deren Schlüssel es hat. Der Server
 * wertet sie mit denselben Zugriffsregeln und Punkten (ganzes Wort 3,
 * Wortanfang 2, Wortteil 1) aus wie den Klartext.
 *
 * Getrennt vom Klartext: Die blinde Anfrage trägt NIE den Suchbegriff –
 * sonst lernte der Server über die Zeit, welcher HMAC zu welchem Wort
 * gehört. Sie ist mit zufälligen Lockvögeln auf ein Vielfaches von 16 Sätzen
 * aufgefüllt (der Server sieht weder, wie viele Schlüssel das Gerät hat,
 * noch welche Sätze echt sind). Die Klartext-Suche ist eine eigene Anfrage
 * und lässt sich abschalten (`sucheEinstellung.ts`); gemischt wird auf dem
 * Gerät (`sucheGetrennt.ts`).
 */
import { suchAnfrage, suchToken, SUCHE_MAX_PRAEFIX } from '@initiative/shared';
import { e2eApi, type EigenerChatSchluessel, type EigenerSammlungSchluessel } from './api.js';
import { schluesselAusPaeckchen } from './chats.js';
import { blindToken, blindTokens, hex, zufall, type Epochenschluessel } from './krypto.js';
import { schluesselAusPaeckchen as sammlungsSchluessel } from './sammlungen.js';
import { INHALT_PRAEFIX, wortstamm } from '../geheimIndex/token.js';

/** Höchstens so viele Token je Nachricht (sehr lange Texte: der Anfang). */
const TOKEN_MAX = 4000;

export async function suchindexFuer(s: Epochenschluessel, text: string): Promise<string[]> {
  const token = suchToken(text).slice(0, TOKEN_MAX);
  return blindTokens(s.suche, token);
}

/** Ein Begriff einer Anfrage, blind für einen Schlüssel. */
export interface BlinderSatz {
  /** Nummer des Begriffs in der Anfrage. */
  b: number;
  /** HMAC von `w:<wort>` (ganzes Wort → 3 Punkte). */
  w: string;
  /** HMAC von `p:<wort>` (Wortanfang → 2 Punkte). */
  p: string;
  /** Diese HMAC müssen alle in der Nachricht vorkommen. */
  f: string[];
}

/** Die blinden Sätze einer Anfrage für eine Menge von Schlüsseln. */
export async function blindeAnfrage(
  q: string,
  schluessel: Epochenschluessel[],
  /** Auch im Inhalt von Dateien (`lib/geheimIndex/token.ts`). */
  inhalt = false,
): Promise<{ saetze: BlinderSatz[]; begriffe: number }> {
  const anfrage = suchAnfrage(q);
  const saetze: BlinderSatz[] = [];
  for (const s of schluessel) {
    for (const [b, begriff] of anfrage.entries()) {
      const anfang = Array.from(begriff.wort).slice(0, SUCHE_MAX_PRAEFIX).join('');
      saetze.push({
        b,
        w: await blindToken(s.suche, `w:${begriff.wort}`),
        p: await blindToken(s.suche, `p:${anfang}`),
        f: await blindTokens(s.suche, begriff.pflicht),
      });
      // Inhalte haben keine Trigramme: ganze Wörter und Wortstämme, bei drei
      // Buchstaben der Wortanfang. Längere Anfänge findet das Gerät selbst.
      if (inhalt && begriff.art === 'infix') {
        const kurz = Array.from(begriff.wort).length === INHALT_PRAEFIX;
        saetze.push({
          b,
          w: await blindToken(s.suche, `w:${begriff.wort}`),
          p: await blindToken(s.suche, `p:${anfang}`),
          f: [
            await blindToken(s.suche, kurz ? `p:${begriff.wort}` : `s:${wortstamm(begriff.wort)}`),
          ],
        });
      }
    }
  }
  return { saetze, begriffe: anfrage.length };
}

let liste: { am: number; daten: Promise<EigenerChatSchluessel[]> } | null = null;

/** Die eigenen Chat-Schlüssel (eine Minute zwischengespeichert). */
function eigeneSchluessel(): Promise<EigenerChatSchluessel[]> {
  if (!liste || Date.now() - liste.am > 60_000) {
    const daten = e2eApi.alleChatSchluessel().catch(() => [] as EigenerChatSchluessel[]);
    liste = { am: Date.now(), daten };
  }
  return liste.daten;
}

/**
 * Die blinden Sätze für eine Suche – über alle verschlüsselten Chats (oder
 * nur den einen), deren Schlüssel dieses Gerät öffnen kann. Leer: keine.
 */
export async function blindeSaetze(q: string, conversationId?: string): Promise<BlinderSatz[]> {
  if (suchAnfrage(q).length === 0) return [];
  const paeckchen = (await eigeneSchluessel()).filter(
    (p) => !conversationId || p.conversationId === conversationId,
  );
  if (paeckchen.length === 0) return [];
  const offen = (await Promise.all(paeckchen.map((p) => schluesselAusPaeckchen(p)))).filter(
    (s): s is Epochenschluessel => s != null,
  );
  return (await blindeAnfrage(q, offen)).saetze;
}

/** So viele Sätze je Block – die blinde Anfrage wird darauf aufgefüllt. */
export const BLIND_BLOCK = 16;

/**
 * Mit Lockvögeln auffüllen und mischen: zufällige HMAC (treffen nie), die
 * Pflichtlisten so lang wie die echten. Rein bis auf den Zufall (`zufallHex`).
 */
export function auffuellen(
  saetze: BlinderSatz[],
  begriffe: number,
  zufallHex: () => string = () => hex(zufall(16)),
  zufallZahl: (n: number) => number = (n) => Math.floor(Math.random() * n),
): BlinderSatz[] {
  const laengen = saetze.map((s) => s.f.length);
  const liste = [...saetze];
  while (liste.length === 0 || liste.length % BLIND_BLOCK !== 0) {
    const laenge = laengen.length > 0 ? laengen[zufallZahl(laengen.length)]! : 1 + zufallZahl(6);
    liste.push({
      b: zufallZahl(Math.max(1, begriffe)),
      w: zufallHex(),
      p: zufallHex(),
      f: Array.from({ length: laenge }, () => zufallHex()),
    });
  }
  // Fisher-Yates: Die echten Sätze stehen nicht vorn.
  for (let i = liste.length - 1; i > 0; i -= 1) {
    const j = zufallZahl(i + 1);
    [liste[i], liste[j]] = [liste[j]!, liste[i]!];
  }
  return liste;
}

/** Die blinde Anfrage, wie sie zum Server geht – ohne Suchbegriff. */
export interface BlindeAnfrage {
  begriffe: number;
  laengster: number;
  blind: BlinderSatz[];
}

let sammlungsListe: { am: number; daten: Promise<EigenerSammlungSchluessel[]> } | null = null;

function eigeneSammlungsSchluessel(): Promise<EigenerSammlungSchluessel[]> {
  if (!sammlungsListe || Date.now() - sammlungsListe.am > 60_000) {
    const daten = e2eApi.alleSammlungSchluessel().catch(() => [] as EigenerSammlungSchluessel[]);
    sammlungsListe = { am: Date.now(), daten };
  }
  return sammlungsListe.daten;
}

/**
 * Die blinde Anfrage für eine Suche: über alle Schlüssel verschlüsselter
 * Chats (oder nur des einen) und verschlüsselter Sammlungen. `null`: keine
 * Schlüssel oder kein Begriff – dann gibt es keine blinde Anfrage.
 */
export async function blindeAnfrageFuer(
  q: string,
  meineId: string | null,
  conversationId?: string,
  inhalt = false,
): Promise<BlindeAnfrage | null> {
  const anfrage = suchAnfrage(q);
  if (anfrage.length === 0) return null;
  const chats = (await eigeneSchluessel()).filter(
    (p) => !conversationId || p.conversationId === conversationId,
  );
  const offen: Epochenschluessel[] = (
    await Promise.all(chats.map((p) => schluesselAusPaeckchen(p)))
  ).filter((s): s is Epochenschluessel => s != null);
  if (meineId) {
    const sammlungen = await eigeneSammlungsSchluessel();
    const geoeffnet = await Promise.all(sammlungen.map((p) => sammlungsSchluessel(p, meineId)));
    for (const s of geoeffnet) if (s) offen.push(s);
  }
  if (offen.length === 0) return null;
  const { saetze, begriffe } = await blindeAnfrage(q, offen, inhalt);
  let laengster = 0;
  anfrage.forEach((b, i) => {
    if (Array.from(b.wort).length > Array.from(anfrage[laengster]!.wort).length) laengster = i;
  });
  return { begriffe, laengster, blind: auffuellen(saetze, begriffe) };
}
