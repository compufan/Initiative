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
 * HMAC – für jede Epoche jedes verschlüsselten Chats, dessen Schlüssel es
 * hat – und schickt sie mit (`blind`). Der Server wertet sie mit denselben
 * Zugriffsregeln und Punkten (ganzes Wort 3, Wortanfang 2, Wortteil 1) aus
 * wie den Klartext und liefert EINE gemeinsame Trefferliste.
 */
import { suchAnfrage, suchToken, SUCHE_MAX_PRAEFIX } from '@initiative/shared';
import { e2eApi, type EigenerChatSchluessel } from './api.js';
import { schluesselAusPaeckchen } from './chats.js';
import { blindToken, blindTokens, type Epochenschluessel } from './krypto.js';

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
