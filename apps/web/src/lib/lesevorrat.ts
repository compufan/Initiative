import { metaLoeschen, metaSchluessel, readMeta, writeMeta } from './db.js';

/**
 * Lesevorrat: die letzte Antwort ausgewählter GET-Anfragen auf dem Gerät.
 *
 * Ohne Verbindung (oder wenn der Server mit 5xx antwortet) zeigt die App dann
 * den letzten Stand statt „Keine Verbindung“ oder „Interner Serverfehler“ –
 * Kalender, Sammlungen, Aufgaben, Umfragen, Profile. Mit Verbindung geht jede
 * Anfrage wie bisher zum Server; der Vorrat wird nur nachgeführt.
 *
 * **Getrennt je Instanz und Konto.** Die Datenbank ist schon je Instanz eine
 * eigene (`imSpeicher`), und der Schlüssel trägt dazu die Kennung des Kontos –
 * fehlt sie, wird nichts gelesen und nichts geschrieben. Beim Abmelden räumt
 * `clearOfflineData` den ganzen `meta`-Speicher.
 *
 * **Kein Klartext aus Ende-zu-Ende-Chats.** Abgelegt wird die Antwort, wie
 * sie vom Server kommt (also Geheimtext); entschlüsselt wird beim Lesen
 * erneut, wie bei einer frischen Antwort (`e2eHaken.antwort`).
 *
 * Bewusst eine Liste, kein „alles“: Verwaltung, Anmeldung, Schlüssel, Tresor,
 * Suche und Einmal-Ansichten gehören nicht auf die Platte.
 */
const MUSTER: RegExp[] = [
  /^\/calendar\/events(\/[0-9a-f-]{36}(\/(notes|documents|aufgaben|fahrten))?)?$/,
  /^\/collections(\/[0-9a-f-]{36}(\/items)?)?$/,
  /^\/aufgaben\/(meine|[0-9a-f-]{36})$/,
  /^\/conversations\/[0-9a-f-]{36}(\/(aufgaben|angeheftet|straenge|inventar|dienstplaene))?$/,
  /^\/polls\/[0-9a-f-]{36}$/,
  /^\/users\/[0-9a-f-]{36}$/,
  /^\/(sterne|chat-ordner|kalender-abos|blockiert|expenses|expenses\/balances)$/,
  /^\/(dienstplaene|inventar)\/(meine|[0-9a-f-]{36})$/,
  /^\/instanzen\/meine$/,
  /^\/stickers\/packs$/,
];

/** Wie viele Antworten höchstens liegen bleiben (die ältesten gehen zuerst). */
export const VORRAT_MAX = 400;
const PRAEFIX = 'lv:';

let konto: string | null = null;

/** Wessen Vorrat gilt – `null` heisst: keiner (abgemeldet, noch unbekannt). */
export function vorratKonto(id: string | null): void {
  konto = id || null;
}

export function aktuellesKonto(): string | null {
  return konto;
}

/** Gehört diese Anfrage in den Vorrat? Pfad ohne Query, ohne `/api/v1`. */
export function vorratsfaehig(methode: string, pfad: string): boolean {
  if (methode !== 'GET') return false;
  const ohne = pfad.split('?')[0] ?? pfad;
  return MUSTER.some((m) => m.test(ohne));
}

/** Schlüssel je Konto und vollständiger Adresse (samt Query). */
export function vorratSchluessel(kontoId: string, adresse: string): string {
  return `${PRAEFIX}${kontoId}:${adresse}`;
}

interface Abgelegt {
  stand: number;
  /** Die Antwort als Text, genau wie vom Server. */
  text: string;
}

let schreibZaehler = 0;

export async function vorratAblegen(adresse: string, text: string): Promise<void> {
  const k = konto;
  if (!k) return;
  // Sehr grosse Antworten (lange Listen) nicht: Der Vorrat soll klein bleiben.
  if (text.length > 512 * 1024) return;
  await writeMeta(vorratSchluessel(k, adresse), { stand: Date.now(), text } satisfies Abgelegt);
  schreibZaehler += 1;
  if (schreibZaehler % 50 === 1) void vorratStutzen();
}

/** Der abgelegte Text oder `null`. */
export async function vorratLesen(adresse: string): Promise<string | null> {
  const k = konto;
  if (!k) return null;
  const abgelegt = await readMeta<Abgelegt>(vorratSchluessel(k, adresse));
  return abgelegt && typeof abgelegt.text === 'string' ? abgelegt.text : null;
}

/** Welche Schlüssel über der Grenze liegen (die ältesten). Rein, für Tests. */
export function ueberzaehlig(
  eintraege: { schluessel: string; stand: number }[],
  max = VORRAT_MAX,
): string[] {
  if (eintraege.length <= max) return [];
  return [...eintraege]
    .sort((a, b) => a.stand - b.stand)
    .slice(0, eintraege.length - max)
    .map((e) => e.schluessel);
}

async function vorratStutzen(): Promise<void> {
  const schluessel = await metaSchluessel(PRAEFIX);
  if (schluessel.length <= VORRAT_MAX) return;
  const eintraege = await Promise.all(
    schluessel.map(async (s) => ({
      schluessel: s,
      stand: (await readMeta<Abgelegt>(s))?.stand ?? 0,
    })),
  );
  await metaLoeschen(ueberzaehlig(eintraege));
}

/** Für Fehlerstatus, bei denen der letzte Stand besser ist als eine Meldung. */
export function vorratStattFehler(status: number): boolean {
  return status === 0 || status === 500 || status === 502 || status === 503 || status === 504;
}
