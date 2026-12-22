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

/** Entpackt eine Sprachnachricht zu 16 kHz mono. Nur im Browser. */
export async function tonEntpacken(daten: ArrayBuffer): Promise<Float32Array> {
  const Offline =
    globalThis.OfflineAudioContext ??
    (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!Offline) throw new Error('Dieser Browser kann Ton nicht entpacken.');
  let puffer: AudioBuffer;
  try {
    puffer = await new Offline(1, 1, ABTASTRATE).decodeAudioData(daten.slice(0));
  } catch {
    // Ältere Safari: kein Kontext mit 16 kHz. Dann in 44,1 kHz und selbst umtasten.
    try {
      puffer = await new Offline(1, 1, 44_100).decodeAudioData(daten.slice(0));
    } catch {
      throw new Error('Diese Sprachnachricht lässt sich auf diesem Gerät nicht entpacken.');
    }
  }
  const spuren: Float32Array[] = [];
  for (let i = 0; i < puffer.numberOfChannels; i++) spuren.push(puffer.getChannelData(i));
  // Eine eigene Kopie: Der Ton wird an den Worker übergeben (transferiert),
  // und den Speicher eines AudioBuffer darf man nicht wegnehmen.
  const mono = spuren.length === 1 ? spuren[0].slice() : zuMono(spuren);
  return umtasten(mono, puffer.sampleRate, ABTASTRATE);
}
