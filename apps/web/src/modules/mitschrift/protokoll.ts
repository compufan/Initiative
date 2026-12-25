/**
 * Das Protokoll eines Anrufs – die Regeln, rein und ohne Browser.
 *
 * Geführt wird es nur auf dem Gerät, das es begonnen hat, nur im
 * Arbeitsspeicher. Die eine Regel, aus der alles folgt: Eine Zeile zählt nur,
 * solange ALLE, die gerade im Anruf sind, zugestimmt haben. Kommt jemand dazu,
 * fehlt eine Zustimmung – es ruht von selbst, bis sie da ist. Lehnt jemand ab
 * oder zieht jemand zurück, ist es für alle vorbei.
 */
import { gebiet, tr } from '../../lib/sprache.js';

export interface Person {
  userId: string;
  name: string;
}

export interface Zeile {
  id: string;
  von: string;
  name: string;
  text: string;
  zeit: number;
  /** Von Hand geändert – dann überschreibt es niemand mehr. */
  geaendert?: boolean;
}

export interface Protokoll {
  id: string;
  /** Wer es führt. */
  starter: string;
  conversationId: string;
  beginn: number;
  ende: number | null;
  status: 'wartet' | 'laeuft' | 'beendet';
  /** Lief es schon einmal? Dann heisst „wartet“: Es ruht. */
  lief: boolean;
  /** Wer JETZT zugestimmt hat; wer geht, stimmt beim Wiederkommen neu zu. */
  zustimmungen: Record<string, true>;
  /** Alle, die mit ihrer Zustimmung dabei waren – für die Kopfzeile. */
  beteiligte: Record<string, { name: string; ohneText: boolean }>;
  /**
   * Hört der eigene Server mit, um genauer zu schreiben? `null`: Danach wurde
   * nicht gefragt. Sonst, wer AUCH DEM zugestimmt hat – es gilt nur, wenn das
   * alle sind.
   */
  mitServer: Record<string, true> | null;
  /** Hat der Server wirklich etwas mitgeschrieben? Steht dann im Kopf. */
  serverHalf: boolean;
  /**
   * Darf der Server den Entwurf zusammenfassen? Nur, wenn JEDE Person beim
   * Zustimmen darauf hingewiesen wurde (ältere Fassungen der App tun das nicht).
   */
  kurz: boolean;
  /** Die Zusammenfassung über den Zeilen, wenn es eine gibt. */
  zusammenfassung: string | null;
  zeilen: Zeile[];
  /** Warum es vorbei ist, als Satz für den, der es führt. */
  grund: string | null;
}

/** So viele Zeilen höchstens – ein Tag Dauergespräch. */
const ZEILEN_HOECHSTENS = 20_000;

export function beginnen(
  id: string,
  ich: Person,
  ohneText: boolean,
  conversationId: string,
  jetzt: number,
  { server = false, kurz = false }: Dazu = {},
): Protokoll {
  return {
    id,
    starter: ich.userId,
    conversationId,
    beginn: jetzt,
    ende: null,
    status: 'wartet',
    lief: false,
    zustimmungen: { [ich.userId]: true },
    beteiligte: { [ich.userId]: { name: ich.name, ohneText } },
    mitServer: server ? { [ich.userId]: true } : null,
    serverHalf: false,
    kurz,
    zusammenfassung: null,
    zeilen: [],
    grund: null,
  };
}

/** Status neu bestimmen: Läuft nur, wenn alle zugestimmt haben und wer da ist. */
function pruefen(p: Protokoll, andere: readonly Person[], jetzt: number): Protokoll {
  if (p.status === 'beendet') return p;
  const da = new Set([p.starter, ...andere.map((a) => a.userId)]);
  const nurWerDaIst = (r: Record<string, true>) =>
    Object.fromEntries(Object.entries(r).filter(([wer]) => da.has(wer))) as Record<string, true>;
  const zustimmungen = nurWerDaIst(p.zustimmungen);
  const alle = andere.length > 0 && [...da].every((wer) => zustimmungen[wer]);
  return {
    ...p,
    zustimmungen,
    mitServer: p.mitServer && nurWerDaIst(p.mitServer),
    status: alle ? 'laeuft' : 'wartet',
    // Der Beginn ist, wenn wirklich etwas mitgeschrieben wird.
    beginn: alle && !p.lief ? jetzt : p.beginn,
    lief: p.lief || alle,
  };
}

/** Wer gerade im Anruf ist (ohne mich). */
export function anwesend(p: Protokoll, andere: readonly Person[], jetzt: number): Protokoll {
  return pruefen(p, andere, jetzt);
}

export function zustimmen(
  p: Protokoll,
  wer: Person,
  ohneText: boolean,
  andere: readonly Person[],
  jetzt: number,
  { server = false, kurz = false }: Dazu = {},
): Protokoll {
  const { [wer.userId]: _alt, ...mitServer } = p.mitServer ?? {};
  if (server) mitServer[wer.userId] = true;
  if (p.status === 'beendet' || !andere.some((a) => a.userId === wer.userId)) return p;
  return pruefen(
    {
      ...p,
      zustimmungen: { ...p.zustimmungen, [wer.userId]: true },
      beteiligte: { ...p.beteiligte, [wer.userId]: { name: wer.name, ohneText } },
      mitServer: p.mitServer && mitServer,
      kurz: p.kurz && kurz,
    },
    andere,
    jetzt,
  );
}

export function beenden(p: Protokoll, grund: string | null, jetzt: number): Protokoll {
  if (p.status === 'beendet') return p;
  return { ...p, status: 'beendet', ende: jetzt, zustimmungen: {}, grund };
}

/** Die Zeilen einer Person löschen – geht auch noch, wenn es beendet ist. */
export function zeilenLoeschen(p: Protokoll, userId: string): Protokoll {
  return { ...p, zeilen: p.zeilen.filter((z) => z.von !== userId) };
}

/**
 * Eine Zeile aufnehmen – nur für genau dieses Protokoll, nur während es läuft
 * und nur von jemandem, der zugestimmt hat. Sonst bleibt alles, wie es ist.
 */
export function aufnehmen(p: Protokoll, zeile: Zeile, fuer: string | null): Protokoll {
  if (p.status !== 'laeuft' || fuer !== p.id || !p.zustimmungen[zeile.von]) return p;
  if (p.zeilen.length >= ZEILEN_HOECHSTENS || p.zeilen.some((z) => z.id === zeile.id)) return p;
  // Verschieden schnelle Geräte: nach der Zeit des Sprechens einordnen.
  const zeilen = [...p.zeilen];
  let i = zeilen.length;
  while (i > 0 && zeilen[i - 1].zeit > zeile.zeit) i--;
  zeilen.splice(i, 0, zeile);
  return { ...p, zeilen };
}

/** Wozu jemand ausser zum Protokoll selbst noch Ja gesagt hat. */
export interface Dazu {
  /** Der Server darf meine Sätze hören. */
  server?: boolean;
  /** Ich weiss, dass der Server den Text zusammenfassen kann. */
  kurz?: boolean;
}

/**
 * Der Server hat einen Satz genauer verstanden: nur die eigene Zeile, nur wenn
 * es sie noch gibt und niemand sie von Hand geändert hat. Geht auch noch, wenn
 * das Protokoll schon beendet ist – gesprochen wurde vorher.
 */
export function verbessern(p: Protokoll, von: string, id: string, text: string): Protokoll {
  const zeile = p.zeilen.find((z) => z.id === id && z.von === von);
  if (!zeile || zeile.geaendert || !p.mitServer) return p;
  return {
    ...p,
    serverHalf: true,
    zeilen: p.zeilen.map((z) => (z === zeile ? { ...z, text } : z)),
  };
}

/**
 * Wann etwas gesagt wurde, nach MEINER Uhr. Die Uhr drüben kann falsch gehen:
 * Dann gilt, wann es ankam.
 */
export function zeitAngleichen(beginn: number, jetzt: number): number {
  return beginn <= jetzt && jetzt - beginn < 60_000 ? beginn : jetzt;
}

/* ---------- Der fertige Text ------------------------------------------------ */

const uhr = (zeit: number) =>
  new Date(zeit).toLocaleTimeString(gebiet(), { hour: '2-digit', minute: '2-digit' });

/** Das Protokoll als Nachrichten, jede höchstens `hoechstens` Zeichen lang. */
export function alsNachrichten(p: Protokoll, hoechstens: number): string[] {
  const namen = Object.values(p.beteiligte);
  const ohne = namen.filter((n) => n.ohneText).map((n) => n.name);
  const kopf = [
    tr('📝 Protokoll des Anrufs'),
    tr('{datum}, {von} bis {bis} Uhr', {
      datum: new Date(p.beginn).toLocaleDateString(gebiet(), { dateStyle: 'long' }),
      von: uhr(p.beginn),
      bis: uhr(p.ende ?? p.beginn),
    }),
    tr('Dabei: {namen}', { namen: namen.map((n) => n.name).join(', ') }),
    tr('Alle Genannten haben dem Mitschreiben zugestimmt.'),
    tr('Automatisch erkannt – einzelne Wörter können falsch sein.'),
    ...(p.serverHalf
      ? [tr('Mitgeschrieben mit Hilfe unseres Servers; der Ton wurde nicht gespeichert.')]
      : []),
    ...(ohne.length > 0
      ? [tr('Ohne Wortlaut, weil das Gerät nicht mitschreibt: {namen}', { namen: ohne.join(', ') })]
      : []),
  ].join('\n');

  const absaetze: string[] = [];
  if (p.zusammenfassung?.trim()) {
    absaetze.push(
      `${tr('Zusammenfassung (automatisch erstellt, kann Fehler enthalten):')}\n${p.zusammenfassung.trim()}`,
      tr('Wortlaut:'),
    );
  }
  let vorher: string | null = null;
  for (const z of p.zeilen) {
    const text = z.text.trim().replace(/\s*\n\s*/g, ' ');
    if (!text) continue;
    if (
      vorher !== null &&
      z.von === vorher &&
      absaetze[absaetze.length - 1].length + text.length < 600
    ) {
      absaetze[absaetze.length - 1] += ` ${text}`;
    } else {
      absaetze.push(`[${uhr(z.zeit)}] ${z.name}: ${text}`);
    }
    vorher = z.von;
  }
  // Platz für „Teil n von m“.
  const platz = hoechstens - 60;
  const teile: string[] = [];
  let teil = `${kopf}\n`;
  for (const absatz of absaetze) {
    for (let ab = 0; ab < absatz.length; ab += platz) {
      const stueck = absatz.slice(ab, ab + platz);
      if (teil.length + 1 + stueck.length > platz) {
        teile.push(teil);
        teil = stueck;
      } else {
        teil += `\n${stueck}`;
      }
    }
  }
  teile.push(teil);
  if (teile.length === 1) return [teile[0].trim()];
  return teile.map(
    (t, i) => `${tr('Teil {nr} von {zahl}', { nr: i + 1, zahl: teile.length })}\n${t.trim()}`,
  );
}
