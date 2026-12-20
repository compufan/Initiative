/**
 * Bots: der Ablauf mit Verbindungen („Fluss“) – Regeln, die der
 * Knoten-Editor mit `kanten` speichert. Reine Logik ohne Laufzeit-Importe
 * (sonst entstünde ein Kreis mit `bots.ts`, dessen Schema hier prüft).
 *
 * # Bedeutung (gleich im Server, `services/bots/fluss.rs`)
 *
 * - Jede Kante feuert, wenn ihr Kästchen lief: bei einer Bedingung
 *   („verzweigen“) nur der Ausgang `dann` (ja) bzw. `sonst` (nein), sonst
 *   der eine Ausgang. Ein Kästchen mit mehreren Ausgängen startet alle
 *   Nachfolger (Auffächern).
 * - Ein Kästchen mit mehreren Eingängen ist ein Zusammenfluss: `alle`
 *   (Standard, UND) läuft nur, wenn in diesem Lauf JEDE eingehende Kante
 *   gefeuert hat; `eine` (ODER) läuft einmal, sobald mindestens eine
 *   gefeuert hat. Nicht erreichte oder mit „nein“ verlassene Vorgänger
 *   zählen als nicht angekommen.
 * - Ausgewertet wird je Lauf in topologischer Reihenfolge (bei Gleichstand
 *   in Listenreihenfolge). Bedingungen werden nur geprüft, wenn ihr Eingang
 *   erfüllt ist – eine Kette von Bedingungen ist darum „seriell“.
 * - „Warten“ und „Verzögerung“ beenden ihren Zweig in diesem Lauf; ihre
 *   Nachfolger laufen später in einem neuen Lauf (`nach:<id>`). Kreise
 *   gibt es nur über „Fragen und auf Antwort warten“.
 */
import type { Aktion, Regel } from './bots.js';

export const FLUSS_START = '@start';
export const KANTEN_MAX = 60;

export interface FlussKante {
  von: string;
  nach: string;
  /** Nur an Bedingungen: `dann` (ja) oder `sonst` (nein). */
  ausgang?: 'dann' | 'sonst';
}

export type FlussErgebnis = 'weiter' | 'ja' | 'nein' | 'halt';

export const istPause = (a: Pick<Aktion, 'art'>) => a.art === 'warten' || a.art === 'verzoegern';

export const kantenId = (k: FlussKante) => `${k.von}|${k.ausgang ?? 'weiter'}|${k.nach}`;

/* ---------- Prüfen --------------------------------------------------------- */

export interface FlussFehler {
  /** Kennung des Kästchens, an dem der Fehler hängt. */
  id?: string;
  text: string;
}

export const FLUSS_TEXT = {
  kreis: 'Endlosschleife: Dieser Kreis braucht ein „Fragen und auf Antwort warten“',
  zusammenfluss:
    '„Alle“-Zusammenfluss nach Warten oder Verzögerung: Alle Eingänge müssen hinter demselben Warten liegen – sonst auf „mindestens eine“ stellen',
} as const;

/**
 * Prüft die Verbindungen einer Regel mit `kanten`. Pflichtfelder prüft das
 * Schema; Erreichbarkeit meldet nur der Editor (stört beim Lauf nicht).
 */
export function flussPruefen(regel: Regel): FlussFehler[] {
  const kanten = regel.kanten ?? [];
  const aus: FlussFehler[] = [];
  if ((regel.bedingungen?.length ?? 0) > 0) {
    aus.push({ text: 'Mit Verbindungen sind Bedingungen eigene Kästchen' });
  }
  if (kanten.length > KANTEN_MAX) aus.push({ text: `Höchstens ${KANTEN_MAX} Verbindungen` });
  const nachId = new Map(regel.aktionen.map((a) => [a.id, a]));
  const gesehen = new Set<string>();
  for (const k of kanten) {
    const quelle = k.von === FLUSS_START ? null : nachId.get(k.von);
    if ((k.von !== FLUSS_START && !quelle) || !nachId.has(k.nach)) {
      aus.push({ text: 'Eine Verbindung zeigt auf ein unbekanntes Kästchen' });
      continue;
    }
    const istBedingung = quelle?.art === 'verzweigen';
    if (istBedingung ? !k.ausgang : k.ausgang !== undefined) {
      aus.push({ id: k.von, text: 'Verbindung mit falschem Ausgang' });
    }
    if (k.von === k.nach && quelle?.art !== 'warten') {
      aus.push({ id: k.von, text: FLUSS_TEXT.kreis });
    }
    const s = kantenId(k);
    if (gesehen.has(s)) aus.push({ id: k.von, text: 'Doppelte Verbindung' });
    gesehen.add(s);
  }
  if (aus.length > 0) return aus;
  if (!kanten.some((k) => k.von === FLUSS_START)) {
    aus.push({ id: FLUSS_START, text: 'Der Auslöser ist mit keinem Kästchen verbunden' });
  }
  for (const id of kreisKnoten(regel)) aus.push({ id, text: FLUSS_TEXT.kreis });
  if (aus.length > 0) return aus;
  for (const id of zusammenflussFehler(regel)) aus.push({ id, text: FLUSS_TEXT.zusammenfluss });
  return aus;
}

/** Kästchen auf einem Kreis, der an keinem „Warten“ anhält. */
export function kreisKnoten(regel: Regel): string[] {
  const kanten = regel.kanten ?? [];
  const warten = new Set(regel.aktionen.filter((a) => a.art === 'warten').map((a) => a.id));
  const ids = regel.aktionen.map((a) => a.id);
  const echt = kanten.filter((k) => k.von !== FLUSS_START && !warten.has(k.von));
  let rest = new Set(ids);
  // Vorwärts: was keinen Eingang (mehr) hat, liegt auf keinem Kreis.
  for (let weiter = true; weiter;) {
    weiter = false;
    for (const id of rest) {
      if (!echt.some((k) => k.nach === id && rest.has(k.von))) {
        rest.delete(id);
        weiter = true;
      }
    }
  }
  // Rückwärts: was nur hinter einem Kreis liegt, ebenfalls nicht.
  rest = new Set(rest);
  for (let weiter = true; weiter;) {
    weiter = false;
    for (const id of rest) {
      if (!echt.some((k) => k.von === id && rest.has(k.nach))) {
        rest.delete(id);
        weiter = true;
      }
    }
  }
  return ids.filter((id) => rest.has(id));
}

/**
 * „Alle“-Zusammenflüsse, deren Eingänge nicht im selben Lauf ankommen
 * können: Jeder Eingang muss genau einen Ursprung haben (den Auslöser oder
 * dasselbe Warten/dieselbe Verzögerung davor).
 */
export function zusammenflussFehler(regel: Regel): string[] {
  const kanten = regel.kanten ?? [];
  const nachId = new Map(regel.aktionen.map((a) => [a.id, a]));
  const merk = new Map<string, Set<string>>();
  const inArbeit = new Set<string>();
  const wurzeln = (id: string): Set<string> => {
    if (id === FLUSS_START) return new Set([FLUSS_START]);
    const a = nachId.get(id);
    if (!a) return new Set();
    if (istPause(a)) return new Set([id]);
    const fertig = merk.get(id);
    if (fertig) return fertig;
    if (inArbeit.has(id)) return new Set();
    inArbeit.add(id);
    const aus = new Set<string>();
    for (const k of kanten) if (k.nach === id) for (const w of wurzeln(k.von)) aus.add(w);
    inArbeit.delete(id);
    merk.set(id, aus);
    return aus;
  };
  const fehler: string[] = [];
  for (const a of regel.aktionen) {
    const ein = kanten.filter((k) => k.nach === a.id);
    if (ein.length < 2 || a.eingang === 'eine') continue;
    // Ein Rückweg zum Kästchen selbst (Kreis über dieses Warten) zählt nicht.
    const mengen = ein
      .map((k) => wurzeln(k.von))
      .filter((m) => !m.has(a.id))
      .map((m) => [...m].sort().join(','));
    if (mengen.some((m) => m.includes(',') || m === '' || m !== mengen[0])) fehler.push(a.id);
  }
  return fehler;
}

/* ---------- Ablauf --------------------------------------------------------- */

/**
 * Plant einen Lauf Schritt für Schritt: `naechster()` liefert den
 * Listenplatz des nächsten auszuführenden Kästchens, danach meldet
 * `ergebnis()`, wie es ausging. Genau so läuft der Server.
 *
 * `start`: fehlt – vom Auslöser; `nach:<id>` – hinter einem Warten bzw.
 * einer Verzögerung weiter; `<id>` – bei diesem Kästchen beginnen; leer –
 * nichts mehr zu tun.
 */
export class FlussPlan {
  private kanten: FlussKante[];
  private gefeuert: boolean[];
  private reihe: number[];
  private drin = new Set<number>();
  private index: Map<string, number>;
  private pos = 0;

  constructor(
    private aktionen: Aktion[],
    kanten: FlussKante[],
    start?: string | null,
  ) {
    const index = new Map(aktionen.map((a, i) => [a.id, i]));
    this.index = index;
    this.kanten = kanten.filter(
      (k) => (k.von === FLUSS_START || index.has(k.von)) && index.has(k.nach),
    );
    this.gefeuert = this.kanten.map(() => false);
    if (start === undefined || start === null) {
      this.kanten.forEach((k, i) => (this.gefeuert[i] = k.von === FLUSS_START));
    } else if (start.startsWith('nach:')) {
      const von = start.slice(5);
      this.kanten.forEach((k, i) => (this.gefeuert[i] = k.von === von));
    } else if (start !== '' && index.has(start)) {
      this.kanten.push({ von: '@ursprung', nach: start });
      this.gefeuert.push(true);
    }
    // Erreichbar in diesem Lauf: ab den gefeuerten Kanten, nicht über Pausen hinaus.
    const drin = this.drin;
    const offen: number[] = [];
    this.kanten.forEach((k, i) => {
      if (this.gefeuert[i]) offen.push(index.get(k.nach)!);
    });
    while (offen.length > 0) {
      const v = offen.pop()!;
      if (drin.has(v)) continue;
      drin.add(v);
      if (istPause(aktionen[v]!)) continue;
      for (const k of this.kanten) if (k.von === aktionen[v]!.id) offen.push(index.get(k.nach)!);
    }
    // Topologisch (Kahn), bei Gleichstand der kleinste Listenplatz.
    const innen = this.kanten.filter((k) => {
      const u = index.get(k.von);
      return u !== undefined && drin.has(u) && !istPause(aktionen[u]!);
    });
    const grad = new Map<number, number>([...drin].map((v) => [v, 0]));
    for (const k of innen) {
      const v = index.get(k.nach)!;
      grad.set(v, grad.get(v)! + 1);
    }
    const bereit = [...drin].filter((v) => grad.get(v) === 0);
    this.reihe = [];
    while (bereit.length > 0) {
      bereit.sort((a, b) => a - b);
      const v = bereit.shift()!;
      this.reihe.push(v);
      for (const k of innen) {
        if (k.von !== aktionen[v]!.id) continue;
        const z = index.get(k.nach)!;
        grad.set(z, grad.get(z)! - 1);
        if (grad.get(z) === 0) bereit.push(z);
      }
    }
  }

  naechster(): number | undefined {
    while (this.pos < this.reihe.length) {
      const v = this.reihe[this.pos++]!;
      const id = this.aktionen[v]!.id;
      let ein = 0;
      let an = 0;
      this.kanten.forEach((k, i) => {
        if (k.nach !== id) return;
        // Kanten von ausserhalb dieses Laufs (anderer Ursprung, Rückweg
        // über ein Warten) können hier nie ankommen – sie zählen nicht.
        const u = this.index.get(k.von);
        if (!this.gefeuert[i] && (u === undefined || !this.drin.has(u))) return;
        ein++;
        if (this.gefeuert[i]) an++;
      });
      const laeuft = this.aktionen[v]!.eingang === 'eine' ? an > 0 : ein > 0 && an === ein;
      if (laeuft) return v;
    }
    return undefined;
  }

  ergebnis(v: number, e: FlussErgebnis): void {
    if (e === 'halt') return;
    const a = this.aktionen[v]!;
    this.kanten.forEach((k, i) => {
      if (k.von !== a.id) return;
      const feuert =
        a.art === 'verzweigen'
          ? (k.ausgang === 'dann' && e === 'ja') || (k.ausgang === 'sonst' && e === 'nein')
          : e === 'weiter';
      if (feuert) this.gefeuert[i] = true;
    });
  }
}

/**
 * Ein ganzer Lauf ohne Nebenwirkungen (für Tests und die Vorschau):
 * `gilt(id)` beantwortet jede Bedingung; „nicht“ dreht das Ergebnis um.
 * Gibt die Kennungen der ausgeführten Kästchen zurück.
 */
export function flussLauf(
  regel: Regel,
  gilt: (id: string) => boolean,
  start?: string | null,
): string[] {
  const plan = new FlussPlan(regel.aktionen, regel.kanten ?? [], start);
  const aus: string[] = [];
  for (let v = plan.naechster(); v !== undefined; v = plan.naechster()) {
    const a = regel.aktionen[v]!;
    aus.push(a.id);
    if (a.art === 'verzweigen') plan.ergebnis(v, gilt(a.id) !== !!a.nicht ? 'ja' : 'nein');
    else plan.ergebnis(v, istPause(a) ? 'halt' : 'weiter');
  }
  return aus;
}
