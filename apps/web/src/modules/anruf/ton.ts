/**
 * Der Ton des Gegenübers im 1:1-Anruf – ein eigenes `<audio>`, getrennt vom Bild.
 *
 * Bisher spielte im Videoanruf das `<video>` auch den Ton. Lässt der Browser
 * Ton ohne Berührung nicht zu oder wechselt das Element, blieb es still, ohne
 * dass die App es merkte. Jetzt gibt es EIN Element für den ganzen Anruf:
 *
 *  - Es entsteht beim Tipp auf „Anrufen“/„Annehmen“ – das ist die Berührung,
 *    die iOS verlangt; danach darf dasselbe Element weiterspielen.
 *  - Es hängt nicht an der Oberfläche: Verkleinern unterbricht nichts.
 *  - Gelingt das Abspielen nicht, meldet es sich (`gesperrt`), und die
 *    Oberfläche bietet „Ton einschalten“ an.
 */
let element: HTMLAudioElement | null = null;
let melden: (gesperrt: boolean) => void = () => {};

function spielen(): void {
  const e = element;
  if (!e || !e.srcObject) return;
  const lauf = e.play();
  lauf?.then(
    () => {
      if (element === e) melden(false);
    },
    (fehler: unknown) => {
      // `AbortError`: Ein neuer Strom kam dazwischen, das nächste play() läuft.
      if (element === e && fehler instanceof Error && fehler.name === 'NotAllowedError')
        melden(true);
    },
  );
}

function wiederDa(): void {
  if (document.visibilityState === 'visible' && element?.paused) spielen();
}

/** In der Berührung aufrufen (Anrufen/Annehmen). */
export function tonVorbereiten(gesperrtMelden: (gesperrt: boolean) => void): void {
  if (typeof document === 'undefined') return;
  tonBeenden();
  melden = gesperrtMelden;
  element = document.createElement('audio');
  element.autoplay = true;
  element.setAttribute('playsinline', '');
  element.dataset.anrufTon = '';
  element.hidden = true;
  document.body.appendChild(element);
  // Ein leerer Strom genügt, damit iOS das Element als „berührt“ führt.
  if (typeof MediaStream !== 'undefined') element.srcObject = new MediaStream();
  void element.play()?.catch(() => {});
  document.addEventListener('visibilitychange', wiederDa);
}

/** Die Tonspuren von drüben (bei jeder neuen Spur). */
export function tonAnschliessen(spuren: MediaStreamTrack[]): void {
  const toene = spuren.filter((s) => s.kind === 'audio');
  if (!element || toene.length === 0) return;
  const bisher = (element.srcObject as MediaStream | null)?.getAudioTracks() ?? [];
  if (bisher.length === toene.length && toene.every((t) => bisher.some((b) => b.id === t.id)))
    return;
  element.srcObject = new MediaStream(toene);
  spielen();
}

/** „Ton einschalten“ – in der Berührung. */
export function tonFreigeben(): void {
  spielen();
}

export function tonElement(): HTMLAudioElement | null {
  return element;
}

export function tonBeenden(): void {
  if (typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', wiederDa);
  if (element) {
    element.pause();
    element.srcObject = null;
    element.remove();
  }
  element = null;
  melden = () => {};
}

export type TonProblem = 'dort' | 'dort_still' | 'hier' | null;

export interface TonMessung {
  /** Empfangene Tonpakete seit Beginn. */
  pakete: number | null;
  /** Empfangene Tonenergie seit Beginn (0 = reine Stille). */
  energie: number | null;
  /** Energie des eigenen Mikrofons seit Beginn. */
  eigene: number | null;
}

/** Ab so vielen Sekunden im Gespräch gilt durchgehende Stille als auffällig. */
export const STILLE_AB_S = 10;

/**
 * Woran es liegt, wenn nichts zu hören ist. Ein echtes Mikrofon liefert immer
 * etwas Rauschen; genau null über zehn Sekunden heißt: stumm oder kein Zugriff.
 * Browser ohne diese Zahlen (`null`) melden nichts – lieber kein Hinweis als
 * ein falscher.
 */
export function tonProblem(m: TonMessung, sekunden: number, stumm: boolean): TonProblem {
  if (sekunden < STILLE_AB_S) return null;
  if (!stumm && m.eigene === 0) return 'hier';
  if (m.pakete === 0) return 'dort';
  if (m.energie === 0) return 'dort_still';
  return null;
}
