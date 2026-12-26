/**
 * EdgeTAM: einem Gegenstand durch ein Video folgen – der Rechenkern.
 *
 * Ohne Laufzeit und ohne Browser: Wie ein Netz läuft, kommt als `Netze` von
 * aussen (`edgetam.worker.ts`; in den Prüfungen Node).
 *
 * # Wie es arbeitet
 *
 * EdgeTAM (Meta, Apache-2.0) merkt sich den Gegenstand: die Maske am Anfang,
 * dazu die letzten gerechneten Bilder. Jedes neue Bild wird gegen dieses
 * Gedächtnis gelesen. Deshalb verwechselt es ihn kaum mit dem Nachbarn und
 * findet ihn nach einer Verdeckung wieder – was ein Netz, das jedes Bild für
 * sich ansieht, nicht kann.
 *
 * Vier Netze: `bild` (Merkmale), `erinnern` (Merkmale + Gedächtnis), `kopf`
 * (Maske), `merken` (Bild + Maske → Gedächtnis). Das Gedächtnis ist klein
 * (rund 130 KB je Bild) und liegt beim Aufrufer: Ein Fenster der Verfolgung
 * setzt damit dort an, wo das vorige aufhörte, und der Arbeiter darf
 * jederzeit weg.
 */

/** Kantenlänge, mit der gerechnet wird. Das Bild wird darauf GESTRECKT, wie im Training. */
export const KANTE = 512;
/** Kantenlänge der Maske, die herauskommt. */
export const MASKE = 128;
/** Bilder im Gedächtnis: der Anfang und die beiden letzten. */
const BILDER = 3;
/** Kurzfassungen („Zeiger“): der Anfang und die sieben letzten. */
const ZEIGER = 8;
const MEM = 512 * 64;
const ZEIGER_LAENGE = 256;

export type Netz = 'bild' | 'erinnern' | 'kopf' | 'merken';

export interface Feld {
  readonly daten: Float32Array;
  readonly form: readonly number[];
}

export interface Netze {
  lauf(netz: Netz, ein: Readonly<Record<string, Feld>>): Promise<Record<string, Float32Array>>;
}

export interface Erinnerung {
  /** Nur bei den jüngsten beiden – weiter zurück reicht der Zeiger. */
  readonly mem: Float32Array | null;
  readonly zeiger: Float32Array;
}

export interface Gedaechtnis {
  readonly anfang: Erinnerung;
  /** Die letzten Bilder, das jüngste zuerst. */
  readonly letzte: readonly Erinnerung[];
}

export interface Bildpunkte {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
}

export function gedaechtnisBytes(g: Gedaechtnis | undefined): number {
  if (!g) return 0;
  return [g.anfang, ...g.letzte].reduce(
    (summe, e) => summe + (e.mem?.byteLength ?? 0) + e.zeiger.byteLength,
    0,
  );
}

const MITTEL = [0.485, 0.456, 0.406];
const STREUUNG = [0.229, 0.224, 0.225];

/** Wo im Ursprung ein Zielpunkt abliest – bilinear, auf die Punktmitten bezogen. */
function achse(von: number, nach: number, proben: number) {
  const links = new Int32Array(nach * proben);
  const rechts = new Int32Array(nach * proben);
  const anteil = new Float32Array(nach * proben);
  for (let i = 0; i < nach * proben; i += 1) {
    const genau = Math.min(von - 1, Math.max(0, ((i + 0.5) * von) / (nach * proben) - 0.5));
    links[i] = Math.floor(genau);
    rechts[i] = Math.min(von - 1, links[i] + 1);
    anteil[i] = genau - links[i];
  }
  return { links, rechts, anteil };
}

export function bildFeld(bild: Bildpunkte): Feld {
  const { width: b, height: h, data } = bild;
  // Stark verkleinert mit mehreren Proben je Punkt, sonst flimmern feine Muster.
  const proben = Math.min(4, Math.max(1, Math.round(Math.max(b, h) / KANTE)));
  const sx = achse(b, KANTE, proben);
  const sy = achse(h, KANTE, proben);
  const flaeche = KANTE * KANTE;
  const raus = new Float32Array(3 * flaeche);
  const teiler = 1 / (proben * proben);
  for (let y = 0; y < KANTE; y += 1) {
    for (let x = 0; x < KANTE; x += 1) {
      let r = 0;
      let g = 0;
      let bl = 0;
      for (let v = y * proben; v < (y + 1) * proben; v += 1) {
        const oben = sy.links[v] * b;
        const unten = sy.rechts[v] * b;
        const ay = sy.anteil[v];
        for (let u = x * proben; u < (x + 1) * proben; u += 1) {
          const ax = sx.anteil[u];
          const p = (1 - ax) * (1 - ay);
          const q = ax * (1 - ay);
          const s = (1 - ax) * ay;
          const t = ax * ay;
          const i = (oben + sx.links[u]) * 4;
          const j = (oben + sx.rechts[u]) * 4;
          const k = (unten + sx.links[u]) * 4;
          const l = (unten + sx.rechts[u]) * 4;
          r += data[i] * p + data[j] * q + data[k] * s + data[l] * t;
          g += data[i + 1] * p + data[j + 1] * q + data[k + 1] * s + data[l + 1] * t;
          bl += data[i + 2] * p + data[j + 2] * q + data[k + 2] * s + data[l + 2] * t;
        }
      }
      const z = y * KANTE + x;
      raus[z] = ((r * teiler) / 255 - MITTEL[0]) / STREUUNG[0];
      raus[flaeche + z] = ((g * teiler) / 255 - MITTEL[1]) / STREUUNG[1];
      raus[2 * flaeche + z] = ((bl * teiler) / 255 - MITTEL[2]) / STREUUNG[2];
    }
  }
  return { daten: raus, form: [1, 3, KANTE, KANTE] };
}

/** Ein einkanaliges Feld auf eine andere Grösse bringen, bilinear. */
function umrechnen(
  q: ArrayLike<number>,
  qb: number,
  qh: number,
  b: number,
  h: number,
): Float32Array {
  const sx = achse(qb, b, 1);
  const sy = achse(qh, h, 1);
  const raus = new Float32Array(b * h);
  for (let y = 0; y < h; y += 1) {
    const oben = sy.links[y] * qb;
    const unten = sy.rechts[y] * qb;
    const ay = sy.anteil[y];
    for (let x = 0; x < b; x += 1) {
      const l = sx.links[x];
      const r = sx.rechts[x];
      const ax = sx.anteil[x];
      const o = q[oben + l] + (q[oben + r] - q[oben + l]) * ax;
      const u = q[unten + l] + (q[unten + r] - q[unten + l]) * ax;
      raus[y * b + x] = o + (u - o) * ay;
    }
  }
  return raus;
}

/** Aus den Werten des Netzes eine Maske mit weicher Kante; die Grenze liegt bei 0. */
export function maskeAus(roh: Float32Array, b: number, h: number): Uint8Array {
  const gross = umrechnen(roh, MASKE, MASKE, b, h);
  const raus = new Uint8Array(b * h);
  for (let i = 0; i < raus.length; i += 1)
    raus[i] = Math.max(0, Math.min(255, Math.round((gross[i] / 4 + 0.5) * 255)));
  return raus;
}

/** Genug zu sehen, um etwas zu verfolgen? Unter 40 Punkten (von 512 × 512) nicht. */
export function verfolgbar(maske: Uint8Array): boolean {
  let da = 0;
  for (let i = 0; i < maske.length; i += 1) if (maske[i] > 127) da += 1;
  return da > 0 && (da * KANTE * KANTE) / maske.length >= 40;
}

async function merkmale(netze: Netze, bild: Bildpunkte) {
  const { f0, f1, f2 } = await netze.lauf('bild', { bild: bildFeld(bild) });
  return {
    f0: { daten: f0, form: [1, 32, 128, 128] },
    f1: { daten: f1, form: [1, 64, 64, 64] },
    f2: { daten: f2, form: [1, 256, 32, 32] },
  };
}

function besterVorschlag(guete: Float32Array): number {
  let beste = 0;
  for (let i = 1; i < guete.length; i += 1) if (guete[i] > guete[beste]) beste = i;
  return beste;
}

/** Mit einer feststehenden Maske anfangen. */
export async function anfangen(
  netze: Netze,
  bild: Bildpunkte,
  maske: Uint8Array,
): Promise<Gedaechtnis> {
  const f = await merkmale(netze, bild);
  const voll = umrechnen(maske, bild.width, bild.height, KANTE, KANTE);
  for (let i = 0; i < voll.length; i += 1) voll[i] = voll[i] > 127 ? 1 : 0;
  const klein = new Float32Array(MASKE * MASKE);
  const n = KANTE / MASKE;
  for (let y = 0; y < KANTE; y += 1)
    for (let x = 0; x < KANTE; x += 1)
      klein[Math.floor(y / n) * MASKE + Math.floor(x / n)] += voll[y * KANTE + x];
  for (let i = 0; i < klein.length; i += 1) klein[i] = (klein[i] / (n * n)) * 20 - 10;
  const kopf = await netze.lauf('kopf', {
    f0: f.f0,
    f1: f.f1,
    x: f.f2,
    maske: { daten: klein, form: [1, 1, MASKE, MASKE] },
    mit: { daten: Float32Array.of(1), form: [1] },
  });
  const beste = besterVorschlag(kopf.guete);
  const { mem } = await netze.lauf('merken', {
    f2: f.f2,
    p: { daten: voll, form: [1, 1, KANTE, KANTE] },
  });
  return {
    anfang: {
      mem: mem.slice(),
      zeiger: kopf.zeiger.slice(beste * ZEIGER_LAENGE, (beste + 1) * ZEIGER_LAENGE),
    },
    letzte: [],
  };
}

/** Den Gegenstand im nächsten Bild finden – die Maske ist leer, wenn er nicht zu sehen ist. */
export async function folgen(
  netze: Netze,
  bild: Bildpunkte,
  g: Gedaechtnis,
): Promise<{ maske: Uint8Array; gedaechtnis: Gedaechtnis }> {
  const f = await merkmale(netze, bild);
  const mem = new Float32Array(BILDER * MEM);
  const memGilt = new Float32Array(BILDER);
  const zeiger = new Float32Array(ZEIGER * ZEIGER_LAENGE);
  const zeigerGilt = new Float32Array(ZEIGER);
  [g.anfang, ...g.letzte].slice(0, ZEIGER).forEach((e, i) => {
    zeiger.set(e.zeiger, i * ZEIGER_LAENGE);
    zeigerGilt[i] = 1;
    if (i < BILDER && e.mem) {
      mem.set(e.mem, i * MEM);
      memGilt[i] = 1;
    }
  });
  const { x } = await netze.lauf('erinnern', {
    f2: f.f2,
    mem: { daten: mem, form: [BILDER, 512, 64] },
    zeiger: { daten: zeiger, form: [ZEIGER, ZEIGER_LAENGE] },
    memgilt: { daten: memGilt, form: [BILDER] },
    zeigergilt: { daten: zeigerGilt, form: [ZEIGER] },
  });
  const kopf = await netze.lauf('kopf', {
    f0: f.f0,
    f1: f.f1,
    x: { daten: x, form: [1, 256, 32, 32] },
    maske: { daten: new Float32Array(MASKE * MASKE), form: [1, 1, MASKE, MASKE] },
    mit: { daten: Float32Array.of(0), form: [1] },
  });
  const beste = besterVorschlag(kopf.guete);
  const da = kopf.da[0] > 0;
  const roh = da
    ? kopf.masken.slice(beste * MASKE * MASKE, (beste + 1) * MASKE * MASKE)
    : new Float32Array(MASKE * MASKE).fill(-1024);
  const p = umrechnen(roh, MASKE, MASKE, KANTE, KANTE);
  for (let i = 0; i < p.length; i += 1)
    p[i] = 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, p[i]))));
  const neu = await netze.lauf('merken', {
    f2: f.f2,
    p: { daten: p, form: [1, 1, KANTE, KANTE] },
  });
  const jetzt: Erinnerung = {
    mem: neu.mem.slice(),
    zeiger: kopf.zeiger.slice(beste * ZEIGER_LAENGE, (beste + 1) * ZEIGER_LAENGE),
  };
  return {
    maske: maskeAus(roh, bild.width, bild.height),
    gedaechtnis: {
      anfang: g.anfang,
      letzte: [
        jetzt,
        ...g.letzte.map((e, i) => (i < BILDER - 2 ? e : { mem: null, zeiger: e.zeiger })),
      ].slice(0, ZEIGER - 1),
    },
  };
}

/* ---------- Das Paket ---------- */

/** Zerlegt `edgetam-512.bin` – Aufbau: `scripts/edgetam.mjs`. */
export function paketLesen(paket: Uint8Array): Record<Netz | 'gewichte', Uint8Array> {
  const laenge = new DataView(paket.buffer, paket.byteOffset, 4).getUint32(0, true);
  const { teile } = JSON.parse(new TextDecoder().decode(paket.subarray(4, 4 + laenge))) as {
    teile: Record<Netz | 'gewichte', [number, number]>;
  };
  const raus = {} as Record<Netz | 'gewichte', Uint8Array>;
  for (const [name, [von, bis]] of Object.entries(teile))
    raus[name as Netz] = paket.subarray(4 + laenge + von, 4 + laenge + bis);
  return raus;
}

/* ---------- Probe ---------- */

/** Eine helle Scheibe vor einem Verlauf – `probe` weiss, wo sie liegt. */
function probebild(cx: number): { bild: Bildpunkte; maske: Uint8Array } {
  const b = 256;
  const h = 144;
  const data = new Uint8ClampedArray(b * h * 4);
  const maske = new Uint8Array(b * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < b; x += 1) {
      const i = y * b + x;
      const drin = (x - cx) ** 2 + (y - 72) ** 2 < 26 ** 2;
      maske[i] = drin ? 255 : 0;
      data[i * 4] = drin ? 220 : 40 + x / 4;
      data[i * 4 + 1] = drin ? 60 : 90 + y / 3;
      data[i * 4 + 2] = drin ? 50 : 70;
      data[i * 4 + 3] = 255;
    }
  return { bild: { width: b, height: h, data }, maske };
}

/**
 * Rechnet dieses Gerät richtig? Manche Grafiktreiber liefern still Unsinn;
 * eine wandernde Scheibe zeigt es, bevor es das Video des Anwenders tut.
 */
export async function probe(netze: Netze): Promise<number> {
  const a = probebild(100);
  const b = probebild(118);
  const { maske } = await folgen(netze, b.bild, await anfangen(netze, a.bild, a.maske));
  let beide = 0;
  let eine = 0;
  for (let i = 0; i < maske.length; i += 1) {
    const x = maske[i] > 127;
    const y = b.maske[i] > 127;
    if (x && y) beide += 1;
    if (x || y) eine += 1;
  }
  return eine > 0 ? beide / eine : 0;
}
