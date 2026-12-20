/**
 * Sprachnachricht per Gedrückthalten – was eine Bewegung des Fingers heisst.
 *
 * Nach rechts wischen bricht ab, nach oben wischen sperrt (die Aufnahme läuft
 * ohne Finger weiter), loslassen sendet. Reine Funktionen, geprüft in
 * `haltenGeste.test.ts`.
 *
 * Warum rechts und nicht links wie bei WhatsApp: Der Knopf sitzt am rechten
 * Rand, und beim Wischen nach links war auf dem Telefon der Bildschirm
 * zu Ende, bevor die Aufnahme verworfen war (Rückmeldung aus dem Betrieb).
 * Nach rechts ist zwar auch wenig Platz – darum richtet sich die Schwelle
 * nach dem Platz, der bis zum Rand bleibt, und nicht nach einer festen Zahl.
 * Wer gewohnt nach links zieht, bricht weiterhin ab.
 */
export type HaltenLage = 'aufnahme' | 'abbrechen' | 'sperren';

/** Höchstens so weit nach rechts muss der Finger, um abzubrechen. */
export const ABBRECHEN_PX = 48;
/** Mindestens so weit – sonst bräche schon ein Zittern ab. */
export const ABBRECHEN_MIN_PX = 16;
/** So weit nach links bricht ebenfalls ab (der alte Weg). */
export const ABBRECHEN_LINKS_PX = 90;
/** So weit nach oben, und die Aufnahme ist gesperrt. */
export const SPERREN_PX = 70;
/** Kürzer gehalten ist ein Tipp, keine Aufnahme. */
export const MINDEST_MS = 600;

/**
 * Die Schwelle nach rechts, gemessen am Platz bis zum Bildschirmrand.
 *
 * Ein paar Bildpunkte vor dem Rand ist Schluss – den letzten Bildpunkt
 * erreicht ein Daumen nicht verlässlich.
 */
export function abbrechenSchwelle(raumRechts: number = Infinity): number {
  return Math.max(ABBRECHEN_MIN_PX, Math.min(ABBRECHEN_PX, raumRechts - 6));
}

export function haltenLage(dx: number, dy: number, raumRechts?: number): HaltenLage {
  // Wer klar zur Seite zieht, will abbrechen – auch wenn er dabei etwas
  // nach oben gerät. Sperren nur, wenn die Bewegung vor allem nach oben geht.
  if (dx >= abbrechenSchwelle(raumRechts)) return 'abbrechen';
  if (dx <= -ABBRECHEN_LINKS_PX) return 'abbrechen';
  if (dy <= -SPERREN_PX && Math.abs(dx) < Math.abs(dy)) return 'sperren';
  return 'aufnahme';
}

/** Wie weit der Hinweis „Zum Abbrechen nach rechts wischen“ schon mitgezogen ist (0..1). */
export function abbruchFortschritt(dx: number, raumRechts?: number): number {
  return Math.min(1, Math.max(0, dx / abbrechenSchwelle(raumRechts)));
}

/** Was beim Loslassen geschieht. */
export function beimLoslassen(
  dauerMs: number,
  gesperrt: boolean,
): 'senden' | 'weiter' | 'verwerfen' {
  if (gesperrt) return 'weiter';
  return dauerMs < MINDEST_MS ? 'verwerfen' : 'senden';
}
