/**
 * Bots, Stufe 2: der Knoten-Editor als reine Logik – ohne Oberfläche, ohne
 * Fremdbibliothek, darum mit Vitest prüfbar.
 *
 * # Graph und Regel
 *
 * Auf der Fläche ist jede Linie sichtbar und jedes Kästchen gleich: der
 * Auslöser, Bedingungen (mit Ausgang „ja“ und „nein“) und Schritte. Jedes
 * Kästchen darf beliebig viele Ein- und Ausgänge haben. Gespeichert wird
 * als Regel mit `kanten` (Ablauf mit Verbindungen, siehe `botsFluss.ts`) –
 * ausser die Regel ist eine einfache Kette: Dann entsteht genau die Form,
 * die der Assistent schreibt (Bedingungen vorn, Schritte nacheinander),
 * und beide Editoren bearbeiten dieselbe Regel.
 *
 * Alte Regeln (Liste mit `weiter`/`ende`, `verzweigen` mit `dann`/`sonst`,
 * Bedingungen vor allen Schritten) werden beim Öffnen umgewandelt:
 * `regelZuGraph` versteht beide Formen.
 */
import {
  BOT_GRENZEN,
  FLUSS_START,
  aktionSchema,
  aktionText,
  ausloeserSchema,
  ausloeserText,
  bedingungSchema,
  benannteAusgaenge,
  flussPruefen,
  nachfolgerIndizes,
  neueKennung,
  zusatzFehler,
  type Aktion,
  type AktionArt,
  type Ausloeser,
  type Bedingung,
  type FlussAusgang,
  type FlussKante,
  type Lage,
  type Regel,
} from './bots.js';
import { tr } from './sprache.js';

/** Kennung des Auslöser-Kästchens. `@` kommt in anderen Kennungen nie vor. */
export const START = FLUSS_START;
export const RASTER = 20;
export const KNOTEN_BREITE = 200;
export const KNOTEN_HOEHE = 72;
const SPALTE = 240;
const ZEILE = 130;

export type Ausgang = 'weiter' | FlussAusgang;
export type Eingang = 'alle' | 'eine';

export type GraphKnoten =
  | { id: string; typ: 'ausloeser'; lage: Lage; ausloeser: Ausloeser }
  | {
      id: string;
      typ: 'bedingung';
      lage: Lage;
      bedingung: Bedingung;
      nicht?: boolean;
      eingang?: Eingang;
    }
  | { id: string; typ: 'aktion'; lage: Lage; aktion: AktionArt; eingang?: Eingang };

export interface GraphKante {
  von: string;
  ausgang: Ausgang;
  nach: string;
}

export interface BotGraph {
  knoten: GraphKnoten[];
  kanten: GraphKante[];
  /** Weitere Auslöser der Regel – sie speisen denselben Start wie `@start`. */
  weitere?: { ausloeser: Ausloeser; lage: Lage }[];
}

/** Beschriftung eines Ausgangs; an einer Zufallsweiche mit Anteil in Prozent. */
export function ausgangText(a: Ausgang, k?: GraphKnoten): string {
  switch (a) {
    case 'weiter':
      return tr('danach');
    case 'dann':
      return tr('dann (ja)');
    case 'sonst':
      return tr('sonst (nein)');
    case 'jeder':
      return tr('je Eintrag');
    case 'fertig':
      return tr('danach (fertig)');
  }
  const i = Number(a.slice(1));
  const g = k?.typ === 'aktion' && k.aktion.art === 'zufallsweiche' ? k.aktion.gewichte : null;
  const summe = g?.reduce((x, y) => x + y, 0) ?? 0;
  return g && summe > 0
    ? tr('Weg {i} ({g} %)', { i: i + 1, g: Math.round((g[i]! * 100) / summe) })
    : tr('Weg {i}', { i: i + 1 });
}

/** Kurzform an der Linie. */
export function ausgangKurz(a: Ausgang): string | null {
  if (a === 'weiter') return null;
  if (a === 'dann') return tr('ja');
  if (a === 'sonst') return tr('nein');
  if (a === 'jeder') return 'je';
  if (a === 'fertig') return tr('fertig');
  return `${Number(a.slice(1)) + 1}`;
}

/** Welche Ausgänge ein Kästchen hat. */
export function ausgaenge(k: GraphKnoten): Ausgang[] {
  if (k.typ === 'bedingung') return ['dann', 'sonst'];
  if (k.typ === 'aktion') {
    const b = benannteAusgaenge({ ...k.aktion, id: k.id } as Aktion);
    if (b.length > 0) return b;
  }
  return ['weiter'];
}

export const rasten = (n: number) =>
  Math.max(-BOT_GRENZEN.lage, Math.min(BOT_GRENZEN.lage, Math.round(n / RASTER) * RASTER)) + 0; // + 0: kein -0

export function knotenFinden(g: BotGraph, id: string): GraphKnoten | undefined {
  return g.knoten.find((k) => k.id === id);
}

/** Alle Ziele eines Ausgangs (es dürfen mehrere sein). */
export function zieleVon(g: BotGraph, von: string, ausgang: Ausgang): string[] {
  return g.kanten.filter((k) => k.von === von && k.ausgang === ausgang).map((k) => k.nach);
}

/** Das erste Ziel eines Ausgangs (für einfache Ketten). */
export function zielVon(g: BotGraph, von: string, ausgang: Ausgang): string | undefined {
  return zieleVon(g, von, ausgang)[0];
}

export const eingaengeVon = (g: BotGraph, id: string) => g.kanten.filter((k) => k.nach === id);

/* ---------- Regel ↔ Graph -------------------------------------------------- */

/** Die Aktion ohne Graph-Felder (Kennung, Kanten, Lage, Eingang). */
function nurInhalt(a: Aktion): AktionArt {
  const { id: _id, weiter: _w, ende: _e, lage: _l, eingang: _g, ...rest } = a;
  return rest as AktionArt;
}

const null0 = (): Lage => ({ x: 0, y: 0 });

function aktionZuKnoten(a: Aktion, lage: Lage): GraphKnoten {
  const eingang = a.eingang === 'eine' ? { eingang: 'eine' as const } : {};
  if (a.art === 'verzweigen') {
    return {
      id: a.id,
      typ: 'bedingung',
      lage,
      bedingung: a.bedingung,
      ...(a.nicht ? { nicht: true } : {}),
      ...eingang,
    };
  }
  return { id: a.id, typ: 'aktion', lage, aktion: nurInhalt(a), ...eingang };
}

/** Versteht beide Formen: mit `kanten` und die alte Liste. */
export function regelZuGraph(regel: Regel): BotGraph {
  const knoten: GraphKnoten[] = [];
  const kanten: GraphKante[] = [];
  let fehlt = !regel.lagen?.ausloeser;
  knoten.push({
    id: START,
    typ: 'ausloeser',
    lage: regel.lagen?.ausloeser ?? null0(),
    ausloeser: regel.ausloeser,
  });
  const liste = regel.aktionen;
  for (const a of liste) {
    if (!a.lage) fehlt = true;
    knoten.push(aktionZuKnoten(a, a.lage ?? null0()));
  }
  if (regel.kanten) {
    const ids = new Set(knoten.map((k) => k.id));
    for (const k of regel.kanten) {
      if (ids.has(k.von) && ids.has(k.nach)) {
        kanten.push({ von: k.von, ausgang: k.ausgang ?? 'weiter', nach: k.nach });
      }
    }
  } else {
    // Alte Form: Bedingungen werden eine Kette von Bedingungs-Kästchen.
    let vorher = START;
    let ausgang: Ausgang = 'weiter';
    const ids = knoten.map((k) => k.id);
    const bed: GraphKnoten[] = [];
    (regel.bedingungen ?? []).forEach((b, i) => {
      const id = neueKennung('b', ids);
      ids.push(id);
      const lage = regel.lagen?.bedingungen?.[i];
      if (!lage) fehlt = true;
      bed.push({ id, typ: 'bedingung', lage: lage ?? null0(), bedingung: b });
      kanten.push({ von: vorher, ausgang, nach: id });
      vorher = id;
      ausgang = 'dann';
    });
    knoten.splice(1, 0, ...bed);
    if (liste[0]) kanten.push({ von: vorher, ausgang, nach: liste[0].id });
    liste.forEach((a, i) => {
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
  }
  const g: BotGraph = { knoten, kanten };
  if ((regel.weitereAusloeser?.length ?? 0) > 0) {
    const basis = regel.lagen?.ausloeser ?? null0();
    g.weitere = regel.weitereAusloeser!.map((ausloeser, i) => ({
      ausloeser,
      lage: regel.lagen?.weitere?.[i] ?? { x: basis.x - (i + 1) * 220, y: basis.y },
    }));
  }
  // WARUM alles neu anordnen, wenn eine Lage fehlt: Eine Regel aus dem
  // Assistenten hat gar keine; einzelne Kästchen irgendwo hinzustellen,
  // brächte Überlagerungen.
  return fehlt ? automatischAnordnen(g) : g;
}

/**
 * Laufreihenfolge für die Nummern: in Entdeckungsreihenfolge (Breitensuche,
 * ja vor nein), aber ein Kästchen erst nach all seinen Eingängen (ohne die
 * Rückwege hinter einem Warten).
 */
function reihenfolge(g: BotGraph): string[] {
  const entdeckt = new Map<string, number>([[START, 0]]);
  const schlange = [START];
  while (schlange.length > 0) {
    const id = schlange.shift()!;
    const k = knotenFinden(g, id);
    const folge: Ausgang[] = k ? ausgaenge(k) : ['weiter'];
    for (const ausgang of folge) {
      for (const z of zieleVon(g, id, ausgang)) {
        if (!entdeckt.has(z) && knotenFinden(g, z)) {
          entdeckt.set(z, entdeckt.size);
          schlange.push(z);
        }
      }
    }
  }
  for (const k of g.knoten) if (!entdeckt.has(k.id)) entdeckt.set(k.id, entdeckt.size);
  const warten = new Set(
    g.knoten.filter((k) => k.typ === 'aktion' && k.aktion.art === 'warten').map((k) => k.id),
  );
  const kanten = g.kanten.filter((k) => !warten.has(k.von) && entdeckt.has(k.nach));
  const grad = new Map([...entdeckt.keys()].map((id) => [id, 0]));
  for (const k of kanten) grad.set(k.nach, grad.get(k.nach)! + 1);
  const bereit = [...entdeckt.keys()].filter((id) => grad.get(id) === 0);
  const aus: string[] = [];
  const fertig = new Set<string>();
  const nimm = () => {
    bereit.sort((a, b) => entdeckt.get(a)! - entdeckt.get(b)!);
    return bereit.shift()!;
  };
  while (bereit.length > 0) {
    const id = nimm();
    aus.push(id);
    fertig.add(id);
    for (const k of kanten) {
      if (k.von !== id) continue;
      grad.set(k.nach, grad.get(k.nach)! - 1);
      if (grad.get(k.nach) === 0) bereit.push(k.nach);
    }
  }
  // Kreise ohne Warten (ungültig, aber darstellbar): hinten anhängen.
  const rest = [...entdeckt.keys()].filter((id) => !fertig.has(id));
  rest.sort((a, b) => entdeckt.get(a)! - entdeckt.get(b)!);
  return [...aus, ...rest].filter((id) => id !== START || aus[0] === START);
}

function knotenZuAktion(k: GraphKnoten): Aktion {
  if (k.typ === 'ausloeser') throw new Error(tr('Auslöser ist keine Aktion'));
  const eingang = k.eingang === 'eine' ? { eingang: 'eine' as const } : {};
  if (k.typ === 'bedingung') {
    return {
      id: k.id,
      art: 'verzweigen',
      bedingung: k.bedingung,
      ...(k.nicht ? { nicht: true } : {}),
      lage: k.lage,
      ...eingang,
    } as Aktion;
  }
  return { ...k.aktion, id: k.id, lage: k.lage, ...eingang } as Aktion;
}

/** Der Graph als Regel mit `kanten` – immer, auch für eine Kette. */
export function graphZuFluss(g: BotGraph, basis: Pick<Regel, 'id' | 'name' | 'aktiv'>): Regel {
  const ausloeser = knotenFinden(g, START);
  if (!ausloeser || ausloeser.typ !== 'ausloeser') throw new Error(tr('Auslöser fehlt'));
  const ordnung = reihenfolge(g).filter((id) => id !== START);
  const kanten: FlussKante[] = g.kanten.map((k) => ({
    von: k.von,
    nach: k.nach,
    ...(k.ausgang !== 'weiter' ? { ausgang: k.ausgang } : {}),
  }));
  const weitere = g.weitere ?? [];
  return {
    id: basis.id,
    ...(basis.name !== undefined ? { name: basis.name } : {}),
    ...(basis.aktiv !== undefined ? { aktiv: basis.aktiv } : {}),
    ausloeser: ausloeser.ausloeser,
    ...(weitere.length > 0 ? { weitereAusloeser: weitere.map((w) => w.ausloeser) } : {}),
    aktionen: ordnung.map((id) => knotenZuAktion(knotenFinden(g, id)!)),
    lagen: {
      ausloeser: ausloeser.lage,
      ...(weitere.length > 0 ? { weitere: weitere.map((w) => w.lage) } : {}),
    },
    kanten,
  };
}

/**
 * Ist der Graph eine einfache Kette (Bedingungen vorn, jede nur mit „ja“,
 * dann Schritte nacheinander, jedes Kästchen genau ein Eingang)? Dann die
 * Kennungen von Bedingungen und Schritten in Reihenfolge – sonst `null`.
 */
function alsKette(g: BotGraph): { kette: string[]; schritte: string[] } | null {
  const kette: string[] = [];
  const schritte: string[] = [];
  let jetzt = START;
  for (;;) {
    const aus = g.kanten.filter((k) => k.von === jetzt);
    if (aus.length === 0) break;
    if (aus.length > 1) return null;
    const kante = aus[0]!;
    const z = knotenFinden(g, kante.nach);
    if (!z || eingaengeVon(g, z.id).length !== 1) return null;
    if (z.typ === 'bedingung') {
      if (schritte.length > 0 || z.nicht) return null;
      const weiter = g.kanten.filter((k) => k.von === z.id);
      if (weiter.some((k) => k.ausgang !== 'dann')) return null;
      kette.push(z.id);
    } else if (z.typ === 'aktion') {
      if (benannteAusgaenge({ ...z.aktion, id: z.id } as Aktion).length > 0) return null;
      schritte.push(z.id);
    } else {
      return null;
    }
    jetzt = z.id;
  }
  const n = kette.length + schritte.length;
  if (schritte.length === 0 || n !== g.knoten.length - 1 || g.kanten.length !== n) return null;
  return { kette, schritte };
}

export function graphZuRegel(g: BotGraph, basis: Pick<Regel, 'id' | 'name' | 'aktiv'>): Regel {
  const fluss = graphZuFluss(g, basis);
  const k = alsKette(g);
  if (!k) return fluss;
  const ausloeser = knotenFinden(g, START)!;
  const bedingungen = k.kette.map(
    (id) => (knotenFinden(g, id) as Extract<GraphKnoten, { typ: 'bedingung' }>).bedingung,
  );
  const { kanten: _k, ...rest } = fluss;
  const regel: Regel = {
    ...rest,
    aktionen: k.schritte.map((id) => {
      const { eingang: _e, ...a } = knotenZuAktion(knotenFinden(g, id)!);
      return a as Aktion;
    }),
    lagen: {
      ...rest.lagen,
      ausloeser: ausloeser.lage,
      bedingungen: k.kette.map((id) => knotenFinden(g, id)!.lage),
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
  if (regel.kanten) return false;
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
  if (!quelle || !ziel) return tr('Unbekanntes Kästchen');
  if (!ausgaenge(quelle).includes(ausgang)) return tr('Dieses Kästchen hat keinen solchen Ausgang');
  if (ziel.typ === 'ausloeser') return tr('Der Auslöser hat keinen Eingang');
  if (von === nach && !(quelle.typ === 'aktion' && quelle.aktion.art === 'warten')) {
    return tr('Ein Kästchen kann nicht auf sich selbst folgen');
  }
  if (g.kanten.some((k) => k.von === von && k.ausgang === ausgang && k.nach === nach)) {
    return tr('Diese Verbindung gibt es schon');
  }
  if (g.kanten.length >= BOT_GRENZEN.kanten)
    return tr('Höchstens {kanten} Verbindungen', { kanten: BOT_GRENZEN.kanten });
  return null;
}

/** Fügt eine Verbindung hinzu (ein Ausgang darf zu mehreren Kästchen führen). */
export function verbinden(g: BotGraph, von: string, ausgang: Ausgang, nach: string): BotGraph {
  if (g.kanten.some((k) => k.von === von && k.ausgang === ausgang && k.nach === nach)) return g;
  return { ...g, kanten: [...g.kanten, { von, ausgang, nach }] };
}

/** Entfernt eine Verbindung – ohne `nach` alle dieses Ausgangs. */
export function trennen(g: BotGraph, von: string, ausgang: Ausgang, nach?: string): BotGraph {
  return {
    ...g,
    kanten: g.kanten.filter(
      (k) => !(k.von === von && k.ausgang === ausgang && (nach === undefined || k.nach === nach)),
    ),
  };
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

/**
 * Ersetzt ein Kästchen. Wird aus einem Schritt eine Bedingung (oder
 * umgekehrt), werden die Linien umgehängt: „danach“ ↔ „ja“, „nein“ fällt weg.
 */
export function knotenErsetzen(g: BotGraph, neu: GraphKnoten): BotGraph {
  const erlaubt = ausgaenge(neu);
  const kanten: GraphKante[] = [];
  for (const k of g.kanten) {
    if (k.von !== neu.id || erlaubt.includes(k.ausgang)) kanten.push(k);
    else if (
      k.ausgang === 'weiter' ||
      k.ausgang === 'dann' ||
      k.ausgang === 'jeder' ||
      k.ausgang === 'w0'
    )
      kanten.push({ ...k, ausgang: erlaubt[0]! });
    else if (k.ausgang === 'fertig' && erlaubt.includes('weiter'))
      kanten.push({ ...k, ausgang: 'weiter' });
  }
  const eindeutig = kanten.filter(
    (k, i) =>
      kanten.findIndex((x) => x.von === k.von && x.ausgang === k.ausgang && x.nach === k.nach) ===
      i,
  );
  return { knoten: g.knoten.map((k) => (k.id === neu.id ? neu : k)), kanten: eindeutig };
}

/** Zusammenfluss eines Kästchens mit mehreren Eingängen umschalten. */
export function eingangSetzen(g: BotGraph, id: string, eingang: Eingang): BotGraph {
  return {
    ...g,
    knoten: g.knoten.map((k) => {
      if (k.id !== id || k.typ === 'ausloeser') return k;
      const { eingang: _e, ...rest } = k;
      return (eingang === 'eine' ? { ...rest, eingang } : rest) as GraphKnoten;
    }),
  };
}

/** Fügt ein Kästchen ein (unter dem untersten) und gibt seine Kennung zurück. */
export function knotenHinzufuegen(
  g: BotGraph,
  inhalt: { typ: 'bedingung'; bedingung: Bedingung } | { typ: 'aktion'; aktion: AktionArt },
  lage?: Lage,
): { graph: BotGraph; id: string } {
  const ids = g.knoten.map((k) => k.id);
  const id = inhalt.typ === 'bedingung' ? neueKennung('b', ids) : neueKennung('a', ids);
  const unten = Math.max(...g.knoten.map((k) => k.lage.y));
  const ort = lage ?? { x: 0, y: unten + ZEILE };
  const knoten = { ...inhalt, id, lage: { x: rasten(ort.x), y: rasten(ort.y) } } as GraphKnoten;
  return { graph: { ...g, knoten: [...g.knoten, knoten] }, id };
}

/* ---------- Anordnen ------------------------------------------------------- */

/**
 * Schichten von oben nach unten: Tiefe = längster Weg vom Auslöser (ohne
 * die Rückwege hinter einem „Warten“), damit ein Zusammenfluss unter all
 * seinen Eingängen steht. Innerhalb einer Schicht in Entdeckungsreihenfolge
 * („ja“ links, „nein“ rechts). Nicht verbundene Kästchen kommen in eine
 * Schicht ganz unten, damit sie auffallen statt zu verschwinden.
 */
export function automatischAnordnen(g: BotGraph): BotGraph {
  const warten = new Set(
    g.knoten.filter((k) => k.typ === 'aktion' && k.aktion.art === 'warten').map((k) => k.id),
  );
  const ordnung = [START, ...reihenfolge(g).filter((id) => id !== START)];
  const kanten = g.kanten.filter((k) => !warten.has(k.von) && knotenFinden(g, k.nach));
  // Kahn über den Graphen ohne Rückwege; was übrig bleibt, liegt im Kreis.
  const grad = new Map(ordnung.map((id) => [id, 0]));
  for (const k of kanten) grad.set(k.nach, (grad.get(k.nach) ?? 0) + 1);
  const tiefe = new Map<string, number>([[START, 0]]);
  const bereit = ordnung.filter((id) => grad.get(id) === 0);
  while (bereit.length > 0) {
    const id = bereit.shift()!;
    for (const k of kanten) {
      if (k.von !== id) continue;
      if (tiefe.has(id)) tiefe.set(k.nach, Math.max(tiefe.get(k.nach) ?? 0, tiefe.get(id)! + 1));
      grad.set(k.nach, grad.get(k.nach)! - 1);
      if (grad.get(k.nach) === 0) bereit.push(k.nach);
    }
  }
  // Hinter einem Warten (nur über Rückwege erreichbar): unter das Warten.
  for (const k of g.kanten) {
    if (warten.has(k.von) && tiefe.has(k.von) && !tiefe.has(k.nach)) {
      tiefe.set(k.nach, tiefe.get(k.von)! + 1);
    }
  }
  const schichten: string[][] = [];
  const lose: string[] = [];
  for (const id of ordnung) {
    const t = tiefe.get(id);
    if (t === undefined) lose.push(id);
    else (schichten[t] ??= []).push(id);
  }
  const voll = schichten.filter(Boolean);
  if (lose.length > 0) voll.push(lose);
  const lage = new Map<string, Lage>();
  voll.forEach((schicht, t) => {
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
  text: tr('Text'),
  frage: tr('Frage'),
  muster: tr('Muster'),
  titel: tr('Titel'),
  url: tr('Adresse'),
  name: tr('Name'),
  variable: tr('Variable'),
  optionen: tr('Antworten'),
  emoji: tr('Emoji'),
  uhrzeit: tr('Uhrzeit'),
  befehl: tr('Befehl'),
  von: 'von',
  bis: 'bis',
  tage: tr('Wochentage'),
  wochentage: tr('Wochentage'),
  gleich: tr('Wert'),
  prozent: tr('Prozent'),
  seiten: tr('Seiten'),
  sekunden: tr('Sekunden'),
  minuten: tr('Minuten'),
  inMinuten: tr('Minuten'),
  wert: tr('Wert'),
  zeitzone: tr('Zeitzone'),
  datum: tr('Datum'),
};

type ZodErgebnis =
  | { success: true }
  | {
      success: false;
      error: {
        issues: { code: string; path: PropertyKey[]; message: string; origin?: string }[];
      };
    };

/** Die erste Meldung von zod in verständlichem Deutsch. */
function zodText(e: ZodErgebnis): string | null {
  if (e.success) return null;
  const f = e.error.issues[0];
  if (!f) return tr('Ungültig');
  const schluessel = f.path.find((p) => typeof p === 'string') as string | undefined;
  const feld = schluessel ? (FELDNAMEN[schluessel] ?? schluessel) : tr('Feld');
  if (f.code === 'custom') return f.message;
  if (f.code === 'too_small') {
    return f.origin === 'string' || f.origin === 'array'
      ? tr('„{feld}“ fehlt oder ist zu kurz', { feld })
      : tr('„{feld}“ ist zu klein', { feld });
  }
  if (f.code === 'too_big') {
    return f.origin === 'string' || f.origin === 'array'
      ? tr('„{feld}“ ist zu lang', { feld })
      : tr('„{feld}“ ist zu gross', { feld });
  }
  if (f.code === 'invalid_format' && f.message && !f.message.startsWith('Invalid')) {
    return `${tr('„{name}“', { name: feld })}: ${f.message}`;
  }
  return tr('„{feld}“ ist ungültig', { feld });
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
  const melde = (id: string, text: string) => {
    const liste = (knoten[id] ??= []);
    if (!liste.includes(text)) liste.push(text);
  };
  const aktionen = g.knoten.filter((k) => k.typ === 'aktion');
  const kaestchen = g.knoten.filter((k) => k.typ !== 'ausloeser');

  if (aktionen.length === 0) allgemein.push(tr('Die Regel braucht mindestens einen Schritt'));
  if (kaestchen.length > BOT_GRENZEN.aktionen) {
    allgemein.push(
      tr('Höchstens {aktionen} Kästchen je Regel', { aktionen: BOT_GRENZEN.aktionen }),
    );
  }
  if (g.kanten.length > BOT_GRENZEN.kanten) {
    allgemein.push(tr('Höchstens {kanten} Verbindungen je Regel', { kanten: BOT_GRENZEN.kanten }));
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
  if (!g.kanten.some((k) => k.von === START)) {
    melde(START, tr('Nicht verbunden: Ziehe vom Ausgang des Auslösers zum ersten Kästchen'));
  }
  for (const k of g.knoten) {
    if (k.id !== START && !erreicht.has(k.id)) {
      melde(k.id, tr('Nicht verbunden – dieses Kästchen wird nie ausgeführt'));
    }
  }

  // Pflichtfelder und Grenzen – dieselben Schemas wie beim Speichern.
  for (const k of g.knoten) {
    const meldung =
      k.typ === 'ausloeser'
        ? zodText(ausloeserSchema.safeParse(k.ausloeser) as ZodErgebnis)
        : k.typ === 'bedingung'
          ? (zodText(bedingungSchema.safeParse(k.bedingung) as ZodErgebnis) ??
            zusatzFehler(k.bedingung))
          : (zodText(aktionSchema.safeParse({ ...k.aktion, id: k.id }) as ZodErgebnis) ??
            zusatzFehler(k.aktion));
    if (meldung) melde(k.id, meldung);
  }

  const alle = [knotenFinden(g, START), ...(g.weitere ?? [])];
  if (alle.length > BOT_GRENZEN.ausloeser) {
    allgemein.push(
      tr('Höchstens {ausloeser} Auslöser je Regel', { ausloeser: BOT_GRENZEN.ausloeser }),
    );
  }
  (g.weitere ?? []).forEach((w, i) => {
    const m = zodText(ausloeserSchema.safeParse(w.ausloeser) as ZodErgebnis);
    if (m) allgemein.push(tr('Auslöser {i}: {m}', { i: i + 2, m }));
  });
  const zeit = alle.filter(
    (k) =>
      k && 'ausloeser' in k && ['zeitplan', 'monatsende', 'geburtstag'].includes(k.ausloeser.art),
  );
  if (zeit.length > 1) allgemein.push(tr('Höchstens ein zeitgesteuerter Auslöser je Regel'));

  // Verbindungen: Kreise, Zusammenflüsse – genau wie der Server.
  try {
    const regel = graphZuFluss(g, { id: 'pruefung' });
    for (const f of flussPruefen(regel)) {
      if (f.text === tr('Der Auslöser ist mit keinem Kästchen verbunden')) continue; // schon gemeldet
      if (f.id && knotenFinden(g, f.id)) melde(f.id, f.text);
      else if (!allgemein.includes(f.text)) allgemein.push(f.text);
    }
  } catch {
    allgemein.push(tr('Der Auslöser fehlt'));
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
  return m ? tr('Der Bot {m}{m2}', { m: m[1], m2: m[2] }) : t.charAt(0).toUpperCase() + t.slice(1);
}

const aufzaehlen = (teile: string[]) =>
  teile.length <= 1
    ? (teile[0] ?? '')
    : tr('{teile} und {teile2}', {
        teile: teile.slice(0, -1).join(', '),
        teile2: teile[teile.length - 1],
      });

/**
 * Die ganze Regel als nummerierte Schritte – auch verzweigt verständlich:
 * „3. Der Bot prüft, ob … Wenn ja: Schritt 4 und 5, sonst: Schluss.“
 */
export function graphZusammenfassung(regel: Regel): string[] {
  const g = regelZuGraph(regel);
  const fluss = graphZuFluss(g, regel);
  const liste = fluss.aktionen;
  const nr = new Map(liste.map((a, i) => [a.id, i + 1]));
  const ziele = (von: string, ausgang?: FlussAusgang) => {
    const z = (fluss.kanten ?? [])
      .filter((k) => k.von === von && k.ausgang === ausgang)
      .map((k) => nr.get(k.nach))
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    return z.length === 0
      ? tr('Schluss')
      : tr('Schritt {aufzaehlen}', { aufzaehlen: aufzaehlen(z.map(String)) });
  };
  const start = ziele(START);
  const kopf = `${ausloeserText(regel.ausloeser)}:${start === tr('Schritt {aufzaehlen}', { aufzaehlen: '1' }) ? '' : tr(' zuerst {start}.', { start })}`;
  const zeilen = liste.map((a, i) => {
    const ein = (fluss.kanten ?? []).filter((k) => k.nach === a.id).length;
    const fluss2 =
      ein > 1
        ? a.eingang === 'eine'
          ? tr(' (sobald einer der {ein} Wege ankommt)', { ein })
          : tr(' (erst wenn alle {ein} Wege ankommen)', { ein })
        : '';
    const satz = `${i + 1}. ${alsSatz(aktionText(a))}${fluss2}.`;
    if (a.art === 'verzweigen')
      return tr('{satz} Wenn ja: {ziele}, sonst: {ziele2}.', {
        satz,
        ziele: ziele(a.id, 'dann'),
        ziele2: ziele(a.id, 'sonst'),
      });
    const wohin = ziele(a.id);
    if (a.art === 'zufallsweiche')
      return `${satz} ${a.gewichte.map((_, w) => tr('Weg {w}: {ziele}', { w: w + 1, ziele: ziele(a.id, `w${w}`) })).join(', ')}.`;
    if (a.art === 'fuer_jeden')
      return a.teilablauf
        ? tr('{satz} Je Eintrag: {ziele} und Teilablauf „{teilablauf}“, danach: {ziele2}.', {
            satz,
            ziele: ziele(a.id, 'jeder'),
            teilablauf: a.teilablauf,
            ziele2: ziele(a.id, 'fertig'),
          })
        : tr('{satz} Je Eintrag: {ziele}, danach: {ziele2}.', {
            satz,
            ziele: ziele(a.id, 'jeder'),
            ziele2: ziele(a.id, 'fertig'),
          });
    if (a.art === 'warten') return tr('{satz} Nach der Antwort: {wohin}.', { satz, wohin });
    if (a.art === 'verzoegern') return tr('{satz} Danach: {wohin}.', { satz, wohin });
    if (
      wohin === tr('Schritt {aufzaehlen}', { aufzaehlen: String(i + 2) }) ||
      (wohin === tr('Schluss') && i === liste.length - 1)
    )
      return satz;
    return tr('{satz} Danach: {wohin}.', { satz, wohin });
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
 * die ausgeführten Kästchen (bei alten Regeln ohne die Bedingungen vorn –
 * die galten dann ja).
 */
export function pfadHervorheben(
  g: BotGraph,
  pfad: string[],
): { knoten: Set<string>; kanten: Set<string> } {
  const knoten = new Set<string>([START]);
  const kanten = new Set<string>();
  if (pfad.length === 0) return { knoten, kanten };
  pfad.forEach((id) => knoten.add(id));
  // Die Kette der Bedingungen vorn (alte Form) galt, wenn etwas lief.
  let jetzt = START;
  for (;;) {
    const aus = g.kanten.filter((k) => k.von === jetzt);
    const z = aus.length === 1 ? knotenFinden(g, aus[0]!.nach) : undefined;
    if (!z || z.typ !== 'bedingung' || knoten.has(z.id)) break;
    knoten.add(z.id);
    jetzt = z.id;
  }
  for (const k of g.kanten) {
    if (knoten.has(k.von) && knoten.has(k.nach)) kanten.add(kantenSchluessel(k));
  }
  return { knoten, kanten };
}

export const kantenSchluessel = (k: GraphKante) => `${k.von}|${k.ausgang}|${k.nach}`;
