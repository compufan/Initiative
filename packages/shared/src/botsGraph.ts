/**
 * Bots, Stufe 2: der Knoten-Editor als reine Logik – ohne Oberfläche, ohne
 * Fremdbibliothek, darum mit Vitest prüfbar.
 *
 * # Warum ein eigenes Graph-Modell neben `Regel`
 *
 * In der Regel sind Auslöser und Bedingungen keine Knoten (sie haben keine
 * Kennung), und eine Aktion ohne `weiter` geht implizit zum nächsten
 * Listeneintrag. Auf der Fläche soll aber jede Linie sichtbar sein und
 * jedes Kästchen gleich behandelt werden. Darum: `regelZuGraph` macht jede
 * implizite Kante explizit, `graphZuRegel` ordnet die Liste so, dass
 * möglichst viele Kanten wieder implizit werden. Eine lineare Kette ergibt
 * dadurch genau die Form, die der Assistent schreibt – beide Editoren
 * bearbeiten dieselbe Regel.
 *
 * Bedingungen („Und …“) gelten vor allen Aktionen; im Graphen stehen sie
 * deshalb als Kette direkt hinter dem Auslöser. Eine Prüfung mitten im
 * Ablauf ist „Verzweigen“.
 */
import {
  BOT_GRENZEN,
  aktionSchema,
  aktionText,
  ausloeserSchema,
  ausloeserText,
  bedingungSchema,
  bedingungText,
  neueKennung,
  nachfolgerIndizes,
  schleifenKnoten,
  type Aktion,
  type AktionArt,
  type Ausloeser,
  type Bedingung,
  type Lage,
  type Regel,
} from './bots.js';

/** Kennung des Auslöser-Kästchens. `@` kommt in Aktions-Kennungen nie vor. */
export const START = '@start';
export const RASTER = 20;
export const KNOTEN_BREITE = 200;
export const KNOTEN_HOEHE = 72;
const SPALTE = 240;
const ZEILE = 130;

export type Ausgang = 'weiter' | 'dann' | 'sonst';

export type GraphKnoten =
  | { id: string; typ: 'ausloeser'; lage: Lage; ausloeser: Ausloeser }
  | { id: string; typ: 'bedingung'; lage: Lage; bedingung: Bedingung }
  | { id: string; typ: 'aktion'; lage: Lage; aktion: AktionArt };

export interface GraphKante {
  von: string;
  ausgang: Ausgang;
  nach: string;
}

export interface BotGraph {
  knoten: GraphKnoten[];
  kanten: GraphKante[];
}

export const AUSGANG_TEXT: Record<Ausgang, string> = {
  weiter: 'danach',
  dann: 'dann (ja)',
  sonst: 'sonst (nein)',
};

/** Welche Ausgänge ein Kästchen hat. */
export function ausgaenge(k: GraphKnoten): Ausgang[] {
  if (k.typ === 'aktion' && k.aktion.art === 'verzweigen') return ['dann', 'sonst'];
  return ['weiter'];
}

export const rasten = (n: number) =>
  Math.max(-BOT_GRENZEN.lage, Math.min(BOT_GRENZEN.lage, Math.round(n / RASTER) * RASTER)) + 0; // + 0: kein -0

export function knotenFinden(g: BotGraph, id: string): GraphKnoten | undefined {
  return g.knoten.find((k) => k.id === id);
}

export function zielVon(g: BotGraph, von: string, ausgang: Ausgang): string | undefined {
  return g.kanten.find((k) => k.von === von && k.ausgang === ausgang)?.nach;
}

/* ---------- Regel ↔ Graph -------------------------------------------------- */

/** Die Aktion ohne Graph-Felder (Kennung, Kanten, Lage). */
function nurInhalt(a: Aktion): AktionArt {
  const {
    id: _id,
    weiter: _w,
    ende: _e,
    lage: _l,
    ...rest
  } = a as Aktion & {
    dann?: unknown;
    sonst?: unknown;
  };
  if (rest.art === 'verzweigen') {
    const { dann: _d, sonst: _s, ...ohne } = rest;
    return ohne as AktionArt;
  }
  return rest as AktionArt;
}

export function regelZuGraph(regel: Regel): BotGraph {
  const knoten: GraphKnoten[] = [];
  const kanten: GraphKante[] = [];
  const null0 = { x: 0, y: 0 };
  let fehlt = !regel.lagen?.ausloeser;
  knoten.push({
    id: START,
    typ: 'ausloeser',
    lage: regel.lagen?.ausloeser ?? null0,
    ausloeser: regel.ausloeser,
  });
  let vorher = START;
  (regel.bedingungen ?? []).forEach((b, i) => {
    const id = `@b${i + 1}`;
    const lage = regel.lagen?.bedingungen?.[i];
    if (!lage) fehlt = true;
    knoten.push({ id, typ: 'bedingung', lage: lage ?? null0, bedingung: b });
    kanten.push({ von: vorher, ausgang: 'weiter', nach: id });
    vorher = id;
  });
  const liste = regel.aktionen;
  if (liste[0]) kanten.push({ von: vorher, ausgang: 'weiter', nach: liste[0].id });
  liste.forEach((a, i) => {
    if (!a.lage) fehlt = true;
    knoten.push({ id: a.id, typ: 'aktion', lage: a.lage ?? null0, aktion: nurInhalt(a) });
    if (a.art === 'verzweigen') {
      if (a.dann && liste.some((x) => x.id === a.dann))
        kanten.push({ von: a.id, ausgang: 'dann', nach: a.dann });
      if (a.sonst && liste.some((x) => x.id === a.sonst))
        kanten.push({ von: a.id, ausgang: 'sonst', nach: a.sonst });
    } else {
      const [z] = nachfolgerIndizes(liste, i);
      if (z !== undefined) kanten.push({ von: a.id, ausgang: 'weiter', nach: liste[z]!.id });
    }
  });
  const g = { knoten, kanten };
  // WARUM alles neu anordnen, wenn eine Lage fehlt: Eine Regel aus dem
  // Assistenten hat gar keine; einzelne Kästchen irgendwo hinzustellen,
  // brächte Überlagerungen.
  return fehlt ? automatischAnordnen(g) : g;
}

/** Die Aktionen in Laufreihenfolge: Tiefensuche ab dem Start, `weiter`/`dann` zuerst. */
function reihenfolge(g: BotGraph, start: string | undefined): string[] {
  const aktionen = new Set(g.knoten.filter((k) => k.typ === 'aktion').map((k) => k.id));
  const aus: string[] = [];
  const gesehen = new Set<string>();
  const stapel: string[] = start && aktionen.has(start) ? [start] : [];
  while (stapel.length > 0) {
    const id = stapel.pop()!;
    if (gesehen.has(id)) continue;
    gesehen.add(id);
    aus.push(id);
    // Rückwärts auf den Stapel, damit `weiter`/`dann` zuerst drankommt.
    for (const ausgang of ['sonst', 'dann', 'weiter'] as Ausgang[]) {
      const z = zielVon(g, id, ausgang);
      if (z && aktionen.has(z) && !gesehen.has(z)) stapel.push(z);
    }
  }
  for (const k of g.knoten) if (k.typ === 'aktion' && !gesehen.has(k.id)) aus.push(k.id);
  return aus;
}

/** Die Kette der Bedingungen hinter dem Auslöser und der erste Schritt danach. */
function bedingungsKette(g: BotGraph): { kette: string[]; start: string | undefined } {
  const kette: string[] = [];
  let jetzt = START;
  for (;;) {
    const z = zielVon(g, jetzt, 'weiter');
    const k = z ? knotenFinden(g, z) : undefined;
    if (k?.typ === 'bedingung' && !kette.includes(k.id)) {
      kette.push(k.id);
      jetzt = k.id;
      continue;
    }
    return { kette, start: k?.typ === 'aktion' ? k.id : undefined };
  }
}

export function graphZuRegel(g: BotGraph, basis: Pick<Regel, 'id' | 'name' | 'aktiv'>): Regel {
  const ausloeser = knotenFinden(g, START);
  if (!ausloeser || ausloeser.typ !== 'ausloeser') throw new Error('Auslöser fehlt');
  const { kette, start } = bedingungsKette(g);
  const ordnung = reihenfolge(g, start);
  const aktionen: Aktion[] = ordnung.map((id, i) => {
    const k = knotenFinden(g, id) as Extract<GraphKnoten, { typ: 'aktion' }>;
    const a = { ...k.aktion, id, lage: k.lage } as Aktion;
    if (k.aktion.art === 'verzweigen') {
      const dann = zielVon(g, id, 'dann');
      const sonst = zielVon(g, id, 'sonst');
      return { ...a, ...(dann ? { dann } : {}), ...(sonst ? { sonst } : {}) } as Aktion;
    }
    const z = zielVon(g, id, 'weiter');
    if (z) return z === ordnung[i + 1] ? a : { ...a, weiter: z };
    return i < ordnung.length - 1 ? { ...a, ende: true } : a;
  });
  const bedingungen = kette.map(
    (id) => (knotenFinden(g, id) as Extract<GraphKnoten, { typ: 'bedingung' }>).bedingung,
  );
  const regel: Regel = {
    id: basis.id,
    ...(basis.name !== undefined ? { name: basis.name } : {}),
    ...(basis.aktiv !== undefined ? { aktiv: basis.aktiv } : {}),
    ausloeser: ausloeser.ausloeser,
    aktionen,
    lagen: {
      ausloeser: ausloeser.lage,
      bedingungen: kette.map((id) => knotenFinden(g, id)!.lage),
    },
  };
  if (bedingungen.length > 0) regel.bedingungen = bedingungen;
  return regel;
}

/**
 * Lässt sich die Regel im Assistenten bearbeiten? Nur eine Kette in
 * Listenreihenfolge ohne Verzweigung – alles andere ginge dort verloren.
 */
export function regelIstLinear(regel: Regel): boolean {
  const liste = regel.aktionen;
  return liste.every((a, i) => {
    if (a.art === 'verzweigen') return false;
    const z = nachfolgerIndizes(liste, i);
    return i + 1 < liste.length ? z.length === 1 && z[0] === i + 1 : z.length === 0;
  });
}

/* ---------- Bearbeiten ----------------------------------------------------- */

/** Warum diese Verbindung nicht geht – oder `null`. */
export function verbindungPruefen(
  g: BotGraph,
  von: string,
  ausgang: Ausgang,
  nach: string,
): string | null {
  const quelle = knotenFinden(g, von);
  const ziel = knotenFinden(g, nach);
  if (!quelle || !ziel) return 'Unbekanntes Kästchen';
  if (!ausgaenge(quelle).includes(ausgang)) return 'Dieses Kästchen hat keinen solchen Ausgang';
  if (ziel.typ === 'ausloeser') return 'Der Auslöser hat keinen Eingang';
  if (ziel.typ === 'bedingung') {
    if (quelle.typ === 'aktion') {
      return 'Bedingungen stehen direkt hinter dem Auslöser – für eine Prüfung mitten im Ablauf „Verzweigen“ nehmen';
    }
    if (von === nach) return 'Eine Bedingung kann nicht auf sich selbst folgen';
    const anderer = g.kanten.find((k) => k.nach === nach && k.von !== von);
    if (anderer) return 'Diese Bedingung hat schon einen Eingang';
  }
  return null;
}

/** Setzt die Verbindung (ersetzt die bisherige am selben Ausgang). */
export function verbinden(g: BotGraph, von: string, ausgang: Ausgang, nach: string): BotGraph {
  return {
    ...g,
    kanten: [
      ...g.kanten.filter((k) => !(k.von === von && k.ausgang === ausgang)),
      { von, ausgang, nach },
    ],
  };
}

export function trennen(g: BotGraph, von: string, ausgang: Ausgang): BotGraph {
  return { ...g, kanten: g.kanten.filter((k) => !(k.von === von && k.ausgang === ausgang)) };
}

export function knotenEntfernen(g: BotGraph, id: string): BotGraph {
  if (id === START) return g;
  return {
    knoten: g.knoten.filter((k) => k.id !== id),
    kanten: g.kanten.filter((k) => k.von !== id && k.nach !== id),
  };
}

export function knotenVerschieben(g: BotGraph, id: string, lage: Lage): BotGraph {
  const neu = { x: rasten(lage.x), y: rasten(lage.y) };
  return { ...g, knoten: g.knoten.map((k) => (k.id === id ? { ...k, lage: neu } : k)) };
}

export function knotenErsetzen(g: BotGraph, neu: GraphKnoten): BotGraph {
  let kanten = g.kanten;
  // Wird aus „Verzweigen“ etwas anderes (oder umgekehrt), passen die
  // Ausgänge nicht mehr – die alten Linien fallen weg.
  const erlaubt = ausgaenge(neu);
  kanten = kanten.filter((k) => k.von !== neu.id || erlaubt.includes(k.ausgang));
  return { knoten: g.knoten.map((k) => (k.id === neu.id ? neu : k)), kanten };
}

/** Fügt ein Kästchen unter dem untersten ein und gibt seine Kennung zurück. */
export function knotenHinzufuegen(
  g: BotGraph,
  inhalt: { typ: 'bedingung'; bedingung: Bedingung } | { typ: 'aktion'; aktion: AktionArt },
  lage?: Lage,
): { graph: BotGraph; id: string } {
  const ids = g.knoten.map((k) => k.id);
  const id = inhalt.typ === 'bedingung' ? neueKennung('@b', ids) : neueKennung('a', ids);
  const unten = Math.max(...g.knoten.map((k) => k.lage.y));
  const ort = lage ?? { x: 0, y: unten + ZEILE };
  const knoten = { ...inhalt, id, lage: { x: rasten(ort.x), y: rasten(ort.y) } } as GraphKnoten;
  return { graph: { ...g, knoten: [...g.knoten, knoten] }, id };
}

/* ---------- Anordnen ------------------------------------------------------- */

/**
 * Schichten von oben nach unten: Tiefe = kürzester Weg vom Auslöser,
 * innerhalb einer Schicht in Entdeckungsreihenfolge („dann“ links,
 * „sonst“ rechts). Nicht verbundene Kästchen kommen in eine Schicht ganz
 * unten, damit sie auffallen statt zu verschwinden.
 */
export function automatischAnordnen(g: BotGraph): BotGraph {
  const tiefe = new Map<string, number>([[START, 0]]);
  const schichten: string[][] = [[START]];
  const schlange = [START];
  while (schlange.length > 0) {
    const id = schlange.shift()!;
    for (const ausgang of ['weiter', 'dann', 'sonst'] as Ausgang[]) {
      const z = zielVon(g, id, ausgang);
      if (!z || tiefe.has(z) || !knotenFinden(g, z)) continue;
      const t = tiefe.get(id)! + 1;
      tiefe.set(z, t);
      (schichten[t] ??= []).push(z);
      schlange.push(z);
    }
  }
  const lose = g.knoten.filter((k) => !tiefe.has(k.id)).map((k) => k.id);
  if (lose.length > 0) schichten.push(lose);
  const lage = new Map<string, Lage>();
  schichten.forEach((schicht, t) => {
    schicht.forEach((id, i) => {
      lage.set(id, {
        x: rasten((i - (schicht.length - 1) / 2) * SPALTE),
        y: rasten(t * ZEILE),
      });
    });
  });
  return { ...g, knoten: g.knoten.map((k) => ({ ...k, lage: lage.get(k.id) ?? k.lage })) };
}

/* ---------- Prüfen --------------------------------------------------------- */

const FELDNAMEN: Record<string, string> = {
  text: 'Text',
  frage: 'Frage',
  muster: 'Muster',
  titel: 'Titel',
  url: 'Adresse',
  name: 'Name',
  variable: 'Variable',
  optionen: 'Antworten',
  emoji: 'Emoji',
  uhrzeit: 'Uhrzeit',
  befehl: 'Befehl',
  von: 'von',
  bis: 'bis',
  tage: 'Wochentage',
  wochentage: 'Wochentage',
  gleich: 'Wert',
  prozent: 'Prozent',
  seiten: 'Seiten',
  sekunden: 'Sekunden',
  minuten: 'Minuten',
  inMinuten: 'Minuten',
  wert: 'Wert',
  zeitzone: 'Zeitzone',
  datum: 'Datum',
};

type ZodErgebnis =
  | { success: true }
  | {
      success: false;
      error: {
        issues: { code: string; path: (string | number)[]; message: string; type?: string }[];
      };
    };

/** Die erste Meldung von zod in verständlichem Deutsch. */
function zodText(e: ZodErgebnis): string | null {
  if (e.success) return null;
  const f = e.error.issues[0];
  if (!f) return 'Ungültig';
  const schluessel = f.path.find((p) => typeof p === 'string') as string | undefined;
  const feld = schluessel ? (FELDNAMEN[schluessel] ?? schluessel) : 'Feld';
  if (f.code === 'custom') return f.message;
  if (f.code === 'too_small') {
    return f.type === 'string' || f.type === 'array'
      ? `„${feld}“ fehlt oder ist zu kurz`
      : `„${feld}“ ist zu klein`;
  }
  if (f.code === 'too_big') {
    return f.type === 'string' || f.type === 'array'
      ? `„${feld}“ ist zu lang`
      : `„${feld}“ ist zu gross`;
  }
  if (f.code === 'invalid_string' && f.message && !f.message.startsWith('Invalid')) {
    return `„${feld}“: ${f.message}`;
  }
  return `„${feld}“ ist ungültig`;
}

export interface GraphPruefung {
  /** Fehler je Kästchen (Kennung → Meldungen) – erscheinen direkt am Kästchen. */
  knoten: Record<string, string[]>;
  /** Fehler, die keinem Kästchen gehören (Grenzen, leere Regel). */
  allgemein: string[];
  ok: boolean;
}

export function graphPruefen(g: BotGraph): GraphPruefung {
  const knoten: Record<string, string[]> = {};
  const allgemein: string[] = [];
  const melde = (id: string, text: string) => (knoten[id] ??= []).push(text);
  const aktionen = g.knoten.filter((k) => k.typ === 'aktion');
  const bedingungen = g.knoten.filter((k) => k.typ === 'bedingung');

  if (aktionen.length === 0) allgemein.push('Die Regel braucht mindestens einen Schritt');
  if (aktionen.length > BOT_GRENZEN.aktionen) {
    allgemein.push(`Höchstens ${BOT_GRENZEN.aktionen} Schritte je Regel`);
  }
  if (bedingungen.length > BOT_GRENZEN.bedingungen) {
    allgemein.push(`Höchstens ${BOT_GRENZEN.bedingungen} Bedingungen je Regel`);
  }

  // Erreichbarkeit vom Auslöser.
  const erreicht = new Set<string>([START]);
  const schlange = [START];
  while (schlange.length > 0) {
    const id = schlange.shift()!;
    for (const k of g.kanten) {
      if (k.von === id && !erreicht.has(k.nach)) {
        erreicht.add(k.nach);
        schlange.push(k.nach);
      }
    }
  }
  if (!zielVon(g, START, 'weiter')) {
    melde(START, 'Nicht verbunden: Ziehe vom Ausgang des Auslösers zum ersten Schritt');
  }
  const { kette, start } = bedingungsKette(g);
  for (const k of g.knoten) {
    if (k.id !== START && !erreicht.has(k.id)) {
      melde(k.id, 'Nicht verbunden – dieses Kästchen wird nie ausgeführt');
    }
  }
  for (const b of bedingungen) {
    if (g.kanten.some((k) => k.nach === b.id && knotenFinden(g, k.von)?.typ === 'aktion')) {
      melde(b.id, 'Bedingungen stehen direkt hinter dem Auslöser – sonst „Verzweigen“ nehmen');
    } else if (erreicht.has(b.id) && !kette.includes(b.id)) {
      melde(b.id, 'Bedingungen bilden eine Kette direkt hinter dem Auslöser');
    }
  }
  const letzte = kette.at(-1);
  if (letzte && !start) melde(letzte, 'Nach der letzten Bedingung fehlt der erste Schritt');

  // Pflichtfelder und Grenzen – dieselben Schemas wie beim Speichern.
  for (const k of g.knoten) {
    const meldung =
      k.typ === 'ausloeser'
        ? zodText(ausloeserSchema.safeParse(k.ausloeser) as ZodErgebnis)
        : k.typ === 'bedingung'
          ? zodText(bedingungSchema.safeParse(k.bedingung) as ZodErgebnis)
          : zodText(aktionSchema.safeParse({ ...k.aktion, id: k.id }) as ZodErgebnis);
    if (meldung) melde(k.id, meldung);
  }

  // Kreise ohne „Warten“ – auf der Liste, die gespeichert würde.
  try {
    const regel = graphZuRegel(g, { id: 'pruefung' });
    for (const i of schleifenKnoten(regel.aktionen)) {
      melde(
        regel.aktionen[i]!.id,
        'Endlosschleife: Dieser Kreis braucht ein „Fragen und auf Antwort warten“',
      );
    }
  } catch {
    allgemein.push('Der Auslöser fehlt');
  }

  return {
    knoten,
    allgemein,
    ok: allgemein.length === 0 && Object.keys(knoten).length === 0,
  };
}

/* ---------- Klartext ------------------------------------------------------- */

/** „sendet der Bot: …“ → „Der Bot sendet: …“ */
function alsSatz(t: string): string {
  const m = /^(.+?) der Bot(.*)$/.exec(t);
  return m ? `Der Bot ${m[1]}${m[2]}` : t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Die ganze Regel als nummerierte Schritte – auch verzweigt verständlich:
 * „3. Der Bot prüft, ob … Wenn ja: weiter mit Schritt 4, sonst: Schluss.“
 */
export function graphZusammenfassung(regel: Regel): string[] {
  const liste = regel.aktionen;
  const und = (regel.bedingungen ?? []).map(bedingungText);
  const kopf = `${ausloeserText(regel.ausloeser)}${und.length > 0 ? ` und falls ${und.join(' und ')}` : ''}:`;
  const nummer = (id: string | null | undefined) => {
    const i = id ? liste.findIndex((a) => a.id === id) : -1;
    return i >= 0 ? `Schritt ${i + 1}` : 'Schluss';
  };
  const zeilen = liste.map((a, i) => {
    const satz = `${i + 1}. ${alsSatz(aktionText(a))}.`;
    if (a.art === 'verzweigen') {
      return `${satz} Wenn ja: ${nummer(a.dann)}, sonst: ${nummer(a.sonst)}.`;
    }
    const [z] = nachfolgerIndizes(liste, i);
    const wohin = z === undefined ? 'Schluss' : `Schritt ${z + 1}`;
    if (a.art === 'warten') return `${satz} Nach der Antwort: ${wohin}.`;
    if (z === i + 1 || (z === undefined && i === liste.length - 1)) return satz;
    return `${satz} Danach: ${wohin}.`;
  });
  return [kopf, ...zeilen];
}

/* ---------- Rückgängig ----------------------------------------------------- */

export interface Verlauf<T> {
  vorher: T[];
  jetzt: T;
  nachher: T[];
}

export const VERLAUF_MAX = 100;

export function verlaufNeu<T>(jetzt: T): Verlauf<T> {
  return { vorher: [], jetzt, nachher: [] };
}

/** Ein neuer Stand: alter kommt auf den Rückgängig-Stapel, Wiederholen verfällt. */
export function verlaufSetzen<T>(v: Verlauf<T>, neu: T): Verlauf<T> {
  if (neu === v.jetzt) return v;
  return { vorher: [...v.vorher, v.jetzt].slice(-VERLAUF_MAX), jetzt: neu, nachher: [] };
}

export function rueckgaengig<T>(v: Verlauf<T>): Verlauf<T> {
  const alt = v.vorher.at(-1);
  if (alt === undefined) return v;
  return { vorher: v.vorher.slice(0, -1), jetzt: alt, nachher: [v.jetzt, ...v.nachher] };
}

export function wiederholen<T>(v: Verlauf<T>): Verlauf<T> {
  const neu = v.nachher[0];
  if (neu === undefined) return v;
  return { vorher: [...v.vorher, v.jetzt], jetzt: neu, nachher: v.nachher.slice(1) };
}

/* ---------- Probelauf ------------------------------------------------------ */

/**
 * Die Kästchen und Linien, die ein Probelauf berührt hat. Der Server meldet
 * die durchlaufenen Aktionen; davor liegen Auslöser und Bedingungen.
 */
export function pfadHervorheben(
  g: BotGraph,
  pfad: string[],
): { knoten: Set<string>; kanten: Set<string> } {
  const knoten = new Set<string>([START]);
  const kanten = new Set<string>();
  if (pfad.length === 0) return { knoten, kanten };
  const { kette } = bedingungsKette(g);
  const vorn = [START, ...kette, pfad[0]!];
  const folge = [...vorn, ...pfad.slice(1)];
  folge.forEach((id) => knoten.add(id));
  for (let i = 0; i + 1 < folge.length; i++) {
    const kante = g.kanten.find((k) => k.von === folge[i] && k.nach === folge[i + 1]);
    if (kante) kanten.add(kantenSchluessel(kante));
  }
  return { knoten, kanten };
}

export const kantenSchluessel = (k: GraphKante) => `${k.von}|${k.ausgang}|${k.nach}`;
