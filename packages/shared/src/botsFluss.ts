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
import type { Aktion, BotRegeln, Regel, Teilablauf } from './bots.js';
import { tr } from './sprache.js';

export const FLUSS_START = '@start';
export const KANTEN_MAX = 60;

export interface FlussKante {
  von: string;
  nach: string;
  /**
   * Bedingung: `dann` (ja) / `sonst` (nein); Zufallsweiche: `w0` … `w7`;
   * „Für jeden“: `jeder` (je Eintrag) / `fertig` (danach). Sonst keiner.
   */
  ausgang?: FlussAusgang;
}

export type FlussAusgang = 'dann' | 'sonst' | 'jeder' | 'fertig' | `w${number}`;
export type FlussErgebnis = 'weiter' | 'ja' | 'nein' | 'halt' | 'fertig' | `w${number}`;

export const istPause = (a: Pick<Aktion, 'art'>) => a.art === 'warten' || a.art === 'verzoegern';

/** Die benannten Ausgänge eines Kästchens (leer: der eine namenlose). */
export function benannteAusgaenge(a: Aktion | undefined): FlussAusgang[] {
  if (!a) return [];
  if (a.art === 'verzweigen') return ['dann', 'sonst'];
  if (a.art === 'fuer_jeden') return ['jeder', 'fertig'];
  if (a.art === 'zufallsweiche') return a.gewichte.map((_, i) => `w${i}` as const);
  return [];
}

/**
 * Der Rumpf einer Schleife: alles, was vom Ausgang `jeder` erreichbar ist.
 */
export function schleifenRumpf(aktionen: Aktion[], kanten: FlussKante[], id: string): Set<string> {
  const rumpf = new Set<string>();
  const offen = kanten.filter((k) => k.von === id && k.ausgang === 'jeder').map((k) => k.nach);
  while (offen.length > 0) {
    const v = offen.pop()!;
    if (rumpf.has(v) || !aktionen.some((a) => a.id === v)) continue;
    rumpf.add(v);
    for (const k of kanten) if (k.von === v) offen.push(k.nach);
  }
  return rumpf;
}

export const SCHLEIFE_TEXT = {
  pause: tr('In einer Schleife gibt es kein Warten und keine Verzögerung'),
  aussen: tr('Ein Kästchen in der Schleife hat einen Eingang von außerhalb der Schleife'),
  leer: tr('„Für jeden“ braucht Kästchen am Ausgang „je Eintrag“ oder einen Teilablauf'),
} as const;

function schleifenFehler(aktionen: Aktion[], kanten: FlussKante[]): FlussFehler[] {
  const aus: FlussFehler[] = [];
  for (const l of aktionen) {
    if (l.art !== 'fuer_jeden') continue;
    const rumpf = schleifenRumpf(aktionen, kanten, l.id);
    if (rumpf.size === 0 && !l.teilablauf) aus.push({ id: l.id, text: SCHLEIFE_TEXT.leer });
    if (rumpf.has(l.id)) continue; // Kreis – meldet `kreisKnoten`
    for (const a of aktionen) {
      if (rumpf.has(a.id) && istPause(a)) aus.push({ id: a.id, text: SCHLEIFE_TEXT.pause });
    }
    for (const k of kanten) {
      if (!rumpf.has(k.nach)) continue;
      if (rumpf.has(k.von) || (k.von === l.id && k.ausgang === 'jeder')) continue;
      aus.push({ id: k.nach, text: SCHLEIFE_TEXT.aussen });
    }
  }
  return aus;
}

export const kantenId = (k: FlussKante) => `${k.von}|${k.ausgang ?? 'weiter'}|${k.nach}`;

/* ---------- Prüfen --------------------------------------------------------- */

export interface FlussFehler {
  /** Kennung des Kästchens, an dem der Fehler hängt. */
  id?: string;
  text: string;
}

export const FLUSS_TEXT = {
  kreis: tr('Endlosschleife: Dieser Kreis braucht ein „Fragen und auf Antwort warten“'),
  zusammenfluss: tr(
    '„Alle“-Zusammenfluss nach Warten oder Verzögerung: Alle Eingänge müssen hinter demselben Warten liegen – sonst auf „mindestens eine“ stellen',
  ),
} as const;

/**
 * Prüft die Verbindungen einer Regel mit `kanten`. Pflichtfelder prüft das
 * Schema; Erreichbarkeit meldet nur der Editor (stört beim Lauf nicht).
 */
export function flussPruefen(regel: Regel): FlussFehler[] {
  const kanten = regel.kanten ?? [];
  const aus: FlussFehler[] = [];
  if ((regel.bedingungen?.length ?? 0) > 0) {
    aus.push({ text: tr('Mit Verbindungen sind Bedingungen eigene Kästchen') });
  }
  if (kanten.length > KANTEN_MAX)
    aus.push({ text: tr('Höchstens {KANTEN_MAX} Verbindungen', { KANTEN_MAX }) });
  const nachId = new Map(regel.aktionen.map((a) => [a.id, a]));
  const gesehen = new Set<string>();
  for (const k of kanten) {
    const quelle = k.von === FLUSS_START ? null : nachId.get(k.von);
    if ((k.von !== FLUSS_START && !quelle) || !nachId.has(k.nach)) {
      aus.push({ text: tr('Eine Verbindung zeigt auf ein unbekanntes Kästchen') });
      continue;
    }
    const benannt = benannteAusgaenge(quelle ?? undefined);
    if (benannt.length > 0 ? !k.ausgang || !benannt.includes(k.ausgang) : k.ausgang !== undefined) {
      aus.push({ id: k.von, text: tr('Verbindung mit falschem Ausgang') });
    }
    if (k.von === k.nach && quelle?.art !== 'warten') {
      aus.push({ id: k.von, text: FLUSS_TEXT.kreis });
    }
    const s = kantenId(k);
    if (gesehen.has(s)) aus.push({ id: k.von, text: tr('Doppelte Verbindung') });
    gesehen.add(s);
  }
  if (aus.length > 0) return aus;
  if (!kanten.some((k) => k.von === FLUSS_START)) {
    aus.push({ id: FLUSS_START, text: tr('Der Auslöser ist mit keinem Kästchen verbunden') });
  }
  for (const id of kreisKnoten(regel)) aus.push({ id, text: FLUSS_TEXT.kreis });
  if (aus.length > 0) return aus;
  aus.push(...schleifenFehler(regel.aktionen, kanten));
  if (aus.length > 0) return aus;
  for (const id of zusammenflussFehler(regel)) aus.push({ id, text: FLUSS_TEXT.zusammenfluss });
  return aus;
}

/* ---------- Teilabläufe ---------------------------------------------------- */

/** Fehler eines einzelnen Teilablaufs (Verbindungen, keine Pausen). */
export function teilablaufFehler(t: Teilablauf): FlussFehler[] {
  const regel = {
    id: t.id,
    ausloeser: { art: 'webhook' },
    aktionen: t.aktionen,
    kanten: t.kanten,
  } as Regel;
  const aus = flussPruefen(regel).map((f) =>
    f.text === tr('Der Auslöser ist mit keinem Kästchen verbunden')
      ? { ...f, text: tr('Der Start ist mit keinem Kästchen verbunden') }
      : f,
  );
  for (const a of t.aktionen) {
    if (istPause(a)) {
      aus.push({ id: a.id, text: tr('In Teilabläufen gibt es kein Warten und keine Verzögerung') });
    }
  }
  return aus;
}

/** Welche Teilabläufe eine Liste von Kästchen aufruft. */
export function aufrufe(aktionen: Aktion[]): string[] {
  const aus: string[] = [];
  for (const a of aktionen) {
    if (a.art === 'teilablauf') aus.push(a.teilablauf);
    if (a.art === 'fuer_jeden' && a.teilablauf) aus.push(a.teilablauf);
  }
  return aus;
}

/**
 * Teilabläufe eines Bots: eindeutige Kennungen, nur bekannte Aufrufe, keine
 * Rekursion, höchstens drei Ebenen tief. Die erste Meldung oder `null`.
 */
export function teilablaeufePruefen(
  werk: Pick<BotRegeln, 'regeln' | 'teilablaeufe'>,
): string | null {
  const teile = werk.teilablaeufe ?? [];
  const nachId = new Map<string, Teilablauf>();
  for (const t of teile) {
    if (nachId.has(t.id)) return tr('Zwei Teilabläufe mit derselben Kennung');
    nachId.set(t.id, t);
  }
  const quellen = [...werk.regeln.map((r) => r.aktionen), ...teile.map((t) => t.aktionen)];
  for (const liste of quellen) {
    for (const id of aufrufe(liste)) {
      if (!nachId.has(id)) return tr('Unbekannter Teilablauf „{id}“', { id });
    }
  }
  // Tiefe = längste Aufrufkette ab diesem Teilablauf; Kreis = Rekursion.
  const tiefe = new Map<string, number>();
  const inArbeit = new Set<string>();
  let rekursion: string | null = null;
  const messen = (id: string): number => {
    const fertig = tiefe.get(id);
    if (fertig !== undefined) return fertig;
    if (inArbeit.has(id)) {
      rekursion ??= nachId.get(id)?.name ?? id;
      return 0;
    }
    inArbeit.add(id);
    let t = 1;
    for (const z of aufrufe(nachId.get(id)?.aktionen ?? [])) t = Math.max(t, 1 + messen(z));
    inArbeit.delete(id);
    tiefe.set(id, t);
    return t;
  };
  for (const t of teile) messen(t.id);
  if (rekursion)
    return tr('Teilablauf „{rekursion}“ ruft sich selbst auf (Rekursion)', { rekursion });
  for (const t of teile) {
    if ((tiefe.get(t.id) ?? 1) > TEIL_TIEFE) {
      return tr('Teilabläufe höchstens {TEIL_TIEFE} Ebenen tief verschachteln („{name}“)', {
        TEIL_TIEFE,
        name: t.name,
      });
    }
  }
  return null;
}

export const TEIL_TIEFE = 3;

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
    } else if (start.startsWith('aus:')) {
      // `aus:<id>:<ausgang>` – nur dieser Ausgang (Rumpf einer Schleife).
      const [, von, ausgang] = start.split(':');
      this.kanten.forEach((k, i) => (this.gefeuert[i] = k.von === von && k.ausgang === ausgang));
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
          : a.art === 'fuer_jeden'
            ? k.ausgang === 'fertig' && e === 'fertig'
            : a.art === 'zufallsweiche'
              ? k.ausgang === e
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
  regel: Pick<Regel, 'aktionen' | 'kanten'>,
  gilt: (id: string) => boolean,
  start?: string | null,
  /** Zufallsweiche: welcher Ausgang (Standard `w0`); Schleifen: Durchgänge (Standard 1). */
  wahl: { weiche?: (id: string) => number; durchgaenge?: (id: string) => number } = {},
): string[] {
  const plan = new FlussPlan(regel.aktionen, regel.kanten ?? [], start);
  const aus: string[] = [];
  for (let v = plan.naechster(); v !== undefined; v = plan.naechster()) {
    const a = regel.aktionen[v]!;
    aus.push(a.id);
    if (a.art === 'verzweigen') plan.ergebnis(v, gilt(a.id) !== !!a.nicht ? 'ja' : 'nein');
    else if (a.art === 'zufallsweiche') plan.ergebnis(v, `w${wahl.weiche?.(a.id) ?? 0}`);
    else if (a.art === 'fuer_jeden') {
      const n = wahl.durchgaenge?.(a.id) ?? 1;
      for (let i = 0; i < n; i++) aus.push(...flussLauf(regel, gilt, `aus:${a.id}:jeder`, wahl));
      plan.ergebnis(v, 'fertig');
    } else plan.ergebnis(v, istPause(a) ? 'halt' : 'weiter');
  }
  return aus;
}
