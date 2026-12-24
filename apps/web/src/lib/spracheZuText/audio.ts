import { tr } from '../sprache.js';

/**
 * Ton für Whisper: 16 kHz, eine Spur, in Stücken zu 30 Sekunden.
 *
 * Entpackt wird mit `decodeAudioData` des Browsers – OGG/Opus, WebM, M4A
 * kann jeder Browser, der die Nachricht auch abspielen kann. Am liebsten in
 * einem `OfflineAudioContext` mit 16 kHz: Dann tastet der Browser selbst um.
 * Ältere Safari lehnen 16 kHz dort ab; dann wird in der Geräterate entpackt
 * und hier umgetastet ({@link umtasten}).
 */

export const ABTASTRATE = 16_000;
/** Whisper sieht immer genau 30 Sekunden. */
export const STUECK_SAMPLES = 30 * ABTASTRATE;

/** Mehrere Spuren zu einer (Mittelwert). */
export function zuMono(spuren: readonly Float32Array[]): Float32Array {
  if (spuren.length === 0) return new Float32Array(0);
  if (spuren.length === 1) return spuren[0];
  const laenge = Math.min(...spuren.map((s) => s.length));
  const aus = new Float32Array(laenge);
  for (const spur of spuren) {
    for (let i = 0; i < laenge; i++) aus[i] += spur[i];
  }
  const faktor = 1 / spuren.length;
  for (let i = 0; i < laenge; i++) aus[i] *= faktor;
  return aus;
}

/** Halbe Breite des Interpolationskerns in Eingangs-Samples (bei 1:1). */
const KERN = 16;

/**
 * Umtasten mit gefenstertem Sinc (Hann). Beim Heruntertasten wird der Kern
 * gestreckt, damit er zugleich tiefpasst – sonst falten sich Töne über
 * 8 kHz als Pfeifen in die Sprache zurück, und Whisper hört Unsinn.
 */
export function umtasten(ein: Float32Array, von: number, nach: number): Float32Array {
  if (von === nach || ein.length === 0) return ein;
  const verhaeltnis = nach / von;
  const laenge = Math.max(1, Math.round(ein.length * verhaeltnis));
  const aus = new Float32Array(laenge);
  const grenze = Math.min(1, verhaeltnis); // relative Grenzfrequenz
  const breite = Math.ceil(KERN / grenze);
  for (let n = 0; n < laenge; n++) {
    const mitte = n / verhaeltnis;
    const start = Math.max(0, Math.floor(mitte) - breite + 1);
    const ende = Math.min(ein.length - 1, Math.floor(mitte) + breite);
    let summe = 0;
    let gewichte = 0;
    for (let k = start; k <= ende; k++) {
      const x = (k - mitte) * grenze;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const fenster = 0.5 + 0.5 * Math.cos((Math.PI * (k - mitte)) / (breite + 1));
      const g = sinc * fenster;
      summe += ein[k] * g;
      gewichte += g;
    }
    aus[n] = gewichte !== 0 ? summe / gewichte : 0;
  }
  return aus;
}

/**
 * In Stücke zu höchstens 30 s. Ein Rest unter einer halben Sekunde hängt am
 * vorigen Stück nicht an (das wäre über 30 s), er wird ein eigenes Stück –
 * aber nur, wenn darin überhaupt etwas zu hören ist.
 */
export function stuecke(ton: Float32Array, laenge = STUECK_SAMPLES): Float32Array[] {
  const teile: Float32Array[] = [];
  for (let ab = 0; ab < ton.length; ab += laenge) {
    const teil = ton.subarray(ab, Math.min(ton.length, ab + laenge));
    if (teile.length > 0 && teil.length < ABTASTRATE / 2 && spitze(teil) < 0.01) break;
    teile.push(teil);
  }
  return teile;
}

function spitze(ton: Float32Array): number {
  let max = 0;
  for (let i = 0; i < ton.length; i++) max = Math.max(max, Math.abs(ton[i]));
  return max;
}

/* ---------- Vorbereiten: Stille, Lautstärke ---------- */

/** Ein Rahmen der Sprecherkennung: 20 ms. */
export const RAHMEN_SAMPLES = 320;
/** So viel Rand bleibt vor dem ersten und nach dem letzten Laut. */
const RAND_VORNE = 0.3 * ABTASTRATE;
const RAND_HINTEN = 0.4 * ABTASTRATE;
/** Pausen ab dieser Länge werden gekürzt … */
const LANGE_PAUSE = 1.2 * ABTASTRATE;
/** … auf diese. */
const KURZE_PAUSE = 0.6 * ABTASTRATE;
/** Ziel-Lautheit der Sprache (Effektivwert ≈ −20 dBFS). */
const ZIEL_RMS = 0.1;

const dB = (leistung: number) => 10 * Math.log10(leistung + 1e-10);

function quantil(werte: Float32Array, q: number): number {
  const sortiert = Float32Array.from(werte).sort();
  return sortiert[Math.min(sortiert.length - 1, Math.floor(q * sortiert.length))];
}

/**
 * Wo wird gesprochen? Je 20-ms-Rahmen 1 oder 0.
 *
 * Bewusst einfach und vorsichtig: Energie nach einer Anhebung der Höhen
 * (Brummen und Wind zählen so weniger), Schwelle relativ zum Grundrauschen
 * der Aufnahme. Im Zweifel „Sprache“ – ein fälschlich gekürztes Wort wiegt
 * schwerer als eine Sekunde Rauschen, die das Modell selbst überhört. Was
 * nach Sprache aussieht, wird um 200 ms nach beiden Seiten erweitert, damit
 * leise Anlaute und Endsilben drinbleiben.
 */
export function sprachRahmen(ton: Float32Array): Uint8Array {
  const n = Math.ceil(ton.length / RAHMEN_SAMPLES);
  const energie = new Float32Array(n);
  let vorher = 0;
  for (let r = 0; r < n; r++) {
    let summe = 0;
    const ab = r * RAHMEN_SAMPLES;
    const bis = Math.min(ton.length, ab + RAHMEN_SAMPLES);
    for (let i = ab; i < bis; i++) {
      const x = ton[i] - 0.97 * vorher;
      vorher = ton[i];
      summe += x * x;
    }
    energie[r] = dB(summe / Math.max(1, bis - ab));
  }
  const maske = new Uint8Array(n);
  if (n === 0) return maske;
  const boden = quantil(energie, 0.1);
  const spitze = quantil(energie, 0.99);
  if (spitze < -80) return maske; // praktisch nichts zu hören (digitale Stille)
  if (spitze - boden < 6) return maske.fill(1); // kein Unterschied auszumachen: alles behalten
  const schwelle = Math.max(boden + 9, spitze - 40, -80);
  for (let r = 0; r < n; r++) maske[r] = energie[r] > schwelle ? 1 : 0;
  // Erweitern: 10 Rahmen (200 ms) nach beiden Seiten.
  const weit = new Uint8Array(n);
  for (let r = 0; r < n; r++) {
    if (!maske[r]) continue;
    for (let k = Math.max(0, r - 10); k <= Math.min(n - 1, r + 10); k++) weit[k] = 1;
  }
  return weit;
}

export interface Vorbereitet {
  /** 16 kHz mono, zugeschnitten und angeglichen. */
  ton: Float32Array;
  /** {@link sprachRahmen} für genau diesen Ton. */
  sprache: Uint8Array;
}

/**
 * Bereitet eine Sprachnachricht für Whisper vor:
 *
 * 1. Gleichanteil weg (manche Mikrofone liefern einen Versatz).
 * 2. Stille vorne und hinten abschneiden, lange Pausen kürzen. Gerade lange
 *    Stille am Ende ist der Ort, an dem Whisper „Untertitel im Auftrag des
 *    ZDF“ oder „Vielen Dank fürs Zuschauen“ erfindet – was nicht da ist,
 *    kann es nicht erfinden. Nebenbei wird weniger gerechnet.
 * 3. Lautheit angleichen: Leise Aufnahmen (Handy in der Tasche, weit weg
 *    vom Mund) auf ein übliches Mass anheben, ohne zu übersteuern.
 */
export function vorbereiten(roh: Float32Array): Vorbereitet {
  if (roh.length === 0) return { ton: roh, sprache: new Uint8Array(0) };
  let mittel = 0;
  for (let i = 0; i < roh.length; i++) mittel += roh[i];
  mittel /= roh.length;
  const ton = new Float32Array(roh.length);
  for (let i = 0; i < roh.length; i++) ton[i] = roh[i] - mittel;

  const maske = sprachRahmen(ton);
  const erster = maske.indexOf(1);
  if (erster < 0) return { ton: new Float32Array(0), sprache: new Uint8Array(0) };
  const letzter = maske.lastIndexOf(1);

  // Abschnitte, die bleiben: [von, bis) in Samples.
  const teile: [number, number][] = [];
  const anfang = Math.max(0, erster * RAHMEN_SAMPLES - RAND_VORNE);
  const ende = Math.min(ton.length, (letzter + 1) * RAHMEN_SAMPLES + RAND_HINTEN);
  let von = anfang;
  let r = Math.floor(anfang / RAHMEN_SAMPLES);
  while (r * RAHMEN_SAMPLES < ende) {
    if (maske[r]) {
      r++;
      continue;
    }
    let s = r;
    while (s < maske.length && !maske[s] && s * RAHMEN_SAMPLES < ende) s++;
    const pauseVon = r * RAHMEN_SAMPLES;
    const pauseBis = Math.min(ende, s * RAHMEN_SAMPLES);
    if (pauseBis - pauseVon >= LANGE_PAUSE && pauseBis < ende) {
      teile.push([von, pauseVon + KURZE_PAUSE / 2]);
      von = pauseBis - KURZE_PAUSE / 2;
    }
    r = s;
  }
  teile.push([von, ende]);

  const laenge = teile.reduce((summe, [a, b]) => summe + (b - a), 0);
  const aus = new Float32Array(laenge);
  let pos = 0;
  const blende = 160; // 10 ms Ein- und Ausblenden an Schnitten, sonst knackt es
  for (const [a, b] of teile) {
    aus.set(ton.subarray(a, b), pos);
    if (teile.length > 1) {
      for (let i = 0; i < Math.min(blende, b - a); i++) {
        const g = i / blende;
        aus[pos + i] *= g;
        aus[pos + (b - a) - 1 - i] *= g;
      }
    }
    pos += b - a;
  }

  // Lautheit: Effektivwert über die Sprachrahmen, gekappt an der Spitze.
  const sprache = sprachRahmen(aus);
  let leistung = 0;
  let zahl = 0;
  let spitze = 0;
  for (let i = 0; i < aus.length; i++) {
    spitze = Math.max(spitze, Math.abs(aus[i]));
    if (sprache[Math.floor(i / RAHMEN_SAMPLES)]) {
      leistung += aus[i] * aus[i];
      zahl++;
    }
  }
  const rms = Math.sqrt(leistung / Math.max(1, zahl));
  if (rms > 1e-6 && spitze > 0) {
    const faktor = Math.min(Math.max(ZIEL_RMS / rms, 0.25), 30, 0.99 / spitze);
    for (let i = 0; i < aus.length; i++) aus[i] *= faktor;
  }
  return { ton: aus, sprache };
}

/** Anteil der Sprachrahmen im Bereich [von, bis) (Samples). */
export function sprachAnteil(sprache: Uint8Array, von: number, bis: number): number {
  const a = Math.max(0, Math.floor(von / RAHMEN_SAMPLES));
  const b = Math.min(sprache.length, Math.ceil(bis / RAHMEN_SAMPLES));
  if (b <= a) return 0;
  let summe = 0;
  for (let r = a; r < b; r++) summe += sprache[r];
  return summe / (b - a);
}

/** Entpackt eine Sprachnachricht zu 16 kHz mono. Nur im Browser. */
export async function tonEntpacken(daten: ArrayBuffer): Promise<Float32Array> {
  const Offline =
    globalThis.OfflineAudioContext ??
    (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!Offline) throw new Error(tr('Dieser Browser kann Ton nicht entpacken.'));
  let puffer: AudioBuffer;
  try {
    puffer = await new Offline(1, 1, ABTASTRATE).decodeAudioData(daten.slice(0));
  } catch {
    // Ältere Safari: kein Kontext mit 16 kHz. Dann in 44,1 kHz und selbst umtasten.
    try {
      puffer = await new Offline(1, 1, 44_100).decodeAudioData(daten.slice(0));
    } catch {
      throw new Error(tr('Diese Sprachnachricht lässt sich auf diesem Gerät nicht entpacken.'));
    }
  }
  const spuren: Float32Array[] = [];
  for (let i = 0; i < puffer.numberOfChannels; i++) spuren.push(puffer.getChannelData(i));
  // Eine eigene Kopie: Der Ton wird an den Worker übergeben (transferiert),
  // und den Speicher eines AudioBuffer darf man nicht wegnehmen.
  const mono = spuren.length === 1 ? spuren[0].slice() : zuMono(spuren);
  return umtasten(mono, puffer.sampleRate, ABTASTRATE);
}
