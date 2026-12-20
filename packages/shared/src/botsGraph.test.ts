import { describe, expect, it } from 'vitest';
import { BOT_VORLAGEN, flussLauf, regelnPruefen, type Regel } from './bots.js';
import {
  START,
  automatischAnordnen,
  eingangSetzen,
  graphPruefen,
  graphZuRegel,
  graphZusammenfassung,
  knotenEntfernen,
  knotenHinzufuegen,
  pfadHervorheben,
  regelIstLinear,
  regelZuGraph,
  rueckgaengig,
  verbinden,
  verbindungPruefen,
  verlaufNeu,
  verlaufSetzen,
  wiederholen,
  type BotGraph,
} from './botsGraph.js';

const kette: Regel = {
  id: 'r1',
  name: 'Kette',
  ausloeser: { art: 'befehl', befehl: 'hallo' },
  bedingungen: [{ art: 'absender_admin', ist: true }],
  aktionen: [
    { id: 'a1', art: 'senden', text: 'Eins' },
    { id: 'a2', art: 'senden', text: 'Zwei' },
  ],
};

/** „Wenn die Nachricht pizza enthält, dann A, sonst B“ – im Editor gebaut. */
function weiche(): BotGraph {
  let g: BotGraph = regelZuGraph({
    id: 'r1',
    ausloeser: { art: 'befehl', befehl: 'frage' },
    aktionen: [{ id: 'v', art: 'verzweigen', bedingung: { art: 'nachricht', muster: 'pizza' } }],
  });
  const a = knotenHinzufuegen(g, { typ: 'aktion', aktion: { art: 'senden', text: 'A' } });
  const b = knotenHinzufuegen(a.graph, { typ: 'aktion', aktion: { art: 'senden', text: 'B' } });
  g = verbinden(b.graph, 'v', 'dann', a.id);
  g = verbinden(g, 'v', 'sonst', b.id);
  return g;
}

describe('Knoten-Editor: Regel ↔ Graph', () => {
  it('eine Kette rundet verlustfrei und bleibt linear', () => {
    const g = regelZuGraph(kette);
    expect(g.knoten.map((k) => k.id)).toEqual([START, 'b1', 'a1', 'a2']);
    expect(g.kanten).toHaveLength(3);
    const zurueck = graphZuRegel(g, kette);
    expect(zurueck.aktionen.map((a) => [a.id, a.weiter, a.ende])).toEqual([
      ['a1', undefined, undefined],
      ['a2', undefined, undefined],
    ]);
    expect(zurueck.bedingungen).toEqual(kette.bedingungen);
    expect(zurueck.lagen?.bedingungen).toHaveLength(1);
    expect(regelIstLinear(zurueck)).toBe(true);
    expect(regelnPruefen({ version: 1, regeln: [zurueck] })).toBeNull();
  });

  it('alle Vorlagen runden über den Graphen', () => {
    for (const v of BOT_VORLAGEN) {
      for (const r of v.regeln.regeln) {
        const zurueck = graphZuRegel(regelZuGraph(r), r);
        expect(graphPruefen(regelZuGraph(r)).ok, `${v.schluessel}/${r.id}`).toBe(true);
        expect(zurueck.aktionen.map((a) => a.id)).toEqual(r.aktionen.map((a) => a.id));
      }
    }
  });

  it('eine Verzweigung wird mit Verbindungen gespeichert', () => {
    const g = weiche();
    expect(graphPruefen(g).ok).toBe(true);
    const r = graphZuRegel(g, { id: 'r1' });
    const [v, a, b] = r.aktionen;
    expect(v).toMatchObject({ id: 'v', art: 'verzweigen' });
    expect(r.kanten).toEqual([
      { von: START, nach: 'v' },
      { von: 'v', nach: a!.id, ausgang: 'dann' },
      { von: 'v', nach: b!.id, ausgang: 'sonst' },
    ]);
    expect(r.bedingungen).toBeUndefined();
    expect(regelIstLinear(r)).toBe(false);
    expect(regelnPruefen({ version: 1, regeln: [r] })).toBeNull();
    // Und zurück: dieselben Linien.
    const wieder = regelZuGraph(r);
    expect(wieder.kanten).toEqual(expect.arrayContaining(g.kanten));
  });

  it('wandelt alte Regeln (Bedingungen vorn, verzweigen mit dann/sonst) verlustfrei um', () => {
    const alt: Regel = {
      id: 'r',
      ausloeser: { art: 'befehl', befehl: 'x' },
      bedingungen: [{ art: 'absender_admin', ist: true }],
      aktionen: [
        {
          id: 'v',
          art: 'verzweigen',
          bedingung: { art: 'nachricht', muster: 'ja' },
          dann: 'j',
          sonst: 'n',
        },
        { id: 'j', art: 'senden', text: 'Ja', ende: true },
        { id: 'n', art: 'senden', text: 'Nein' },
      ],
    };
    const neu = graphZuRegel(regelZuGraph(alt), alt);
    expect(neu.bedingungen).toBeUndefined();
    expect(neu.aktionen.map((a) => a.id)).toEqual(['b1', 'v', 'j', 'n']);
    expect(neu.aktionen.some((a) => 'dann' in a || 'ende' in a)).toBe(false);
    expect(regelnPruefen({ version: 1, regeln: [neu] })).toBeNull();
    // Gleiches Verhalten: Admin und „ja“ → j; kein Admin → nichts.
    expect(flussLauf(neu, () => true)).toEqual(['b1', 'v', 'j']);
    expect(flussLauf(neu, (id) => id === 'b1')).toEqual(['b1', 'v', 'n']);
    expect(flussLauf(neu, () => false)).toEqual(['b1']);
  });

  it('ein Sprung zurück wird explizit, „weiter“ auf den Nachbarn entfällt', () => {
    const r: Regel = {
      id: 'r',
      ausloeser: { art: 'befehl', befehl: 'x' },
      aktionen: [
        { id: 'a', art: 'senden', text: 'a', weiter: 'b' },
        { id: 'b', art: 'senden', text: 'b' },
      ],
    };
    expect(regelIstLinear(r)).toBe(true);
    expect(graphZuRegel(regelZuGraph(r), r).aktionen[0]!.weiter).toBeUndefined();
  });
});

describe('Knoten-Editor: Prüfung', () => {
  it('meldet nicht verbundene Kästchen und den losen Auslöser', () => {
    let g = regelZuGraph(kette);
    g = knotenHinzufuegen(g, { typ: 'aktion', aktion: { art: 'senden', text: 'lose' } }).graph;
    const p = graphPruefen(g);
    expect(p.ok).toBe(false);
    expect(p.knoten.a3?.[0]).toMatch(/Nicht verbunden/);
    const ohne = { ...g, kanten: g.kanten.filter((k) => k.von !== START) };
    expect(graphPruefen(ohne).knoten[START]?.[0]).toMatch(/Nicht verbunden/);
  });

  it('erkennt Kreise ohne Warten, erlaubt sie mit Warten', () => {
    let g = regelZuGraph(kette);
    g = verbinden(g, 'a2', 'weiter', 'a1');
    expect(g.kanten.filter((k) => k.nach === 'a1')).toHaveLength(2);
    const p = graphPruefen(g);
    expect(p.knoten.a1?.join()).toMatch(/Endlosschleife/);
    expect(p.knoten.a2?.join()).toMatch(/Endlosschleife/);

    const mitWarten = regelZuGraph({
      id: 'r',
      ausloeser: { art: 'befehl', befehl: 'x' },
      aktionen: [
        { id: 'w', art: 'warten', frage: 'Ja?', variable: 'x' },
        {
          id: 'v',
          art: 'verzweigen',
          bedingung: { art: 'nachricht', muster: 'ja' },
          dann: 'ok',
          sonst: 'w',
        },
        { id: 'ok', art: 'senden', text: 'Danke' },
      ],
    });
    expect(graphPruefen(mitWarten).ok).toBe(true);
  });

  it('meldet fehlende Pflichtfelder verständlich am Kästchen', () => {
    const g = regelZuGraph({
      ...kette,
      aktionen: [{ id: 'a1', art: 'senden', text: ' ' }],
    });
    expect(graphPruefen(g).knoten.a1).toEqual(['„Text“ fehlt oder ist zu kurz']);
  });

  it('achtet auf die Grenzen', () => {
    let g = regelZuGraph(kette);
    for (let i = 0; i < 23; i++) {
      g = knotenHinzufuegen(g, { typ: 'aktion', aktion: { art: 'senden', text: 'x' } }).graph;
    }
    expect(graphPruefen(g).allgemein.join()).toMatch(/Höchstens 25/);
  });

  it('Bedingungen überall, mehrere Verbindungen je Ausgang', () => {
    const g = regelZuGraph(kette);
    expect(verbindungPruefen(g, 'a2', 'weiter', 'b1')).toBeNull();
    expect(verbindungPruefen(g, 'a2', 'weiter', START)).toMatch(/keinen Eingang/);
    expect(verbindungPruefen(g, 'a1', 'dann', 'a2')).toMatch(/keinen solchen Ausgang/);
    expect(verbindungPruefen(g, 'a1', 'weiter', 'a2')).toMatch(/gibt es schon/);
    expect(verbindungPruefen(g, 'a1', 'weiter', 'a1')).toMatch(/sich selbst/);
    expect(verbindungPruefen(g, START, 'weiter', 'a2')).toBeNull();
  });

  it('Verzögerung vor einem „alle“-Zusammenfluss nur hinter demselben Ursprung', () => {
    let g = regelZuGraph(kette);
    const d = knotenHinzufuegen(g, {
      typ: 'aktion',
      aktion: { art: 'verzoegern', dauer: 5, einheit: 'minuten' },
    });
    g = verbinden(d.graph, START, 'weiter', d.id);
    g = verbinden(g, d.id, 'weiter', 'a2');
    const p = graphPruefen(g);
    expect(p.knoten.a2?.join()).toMatch(/Zusammenfluss/);
    expect(graphPruefen(eingangSetzen(g, 'a2', 'eine')).ok).toBe(true);
    // Zu kurz: unter 10 Sekunden.
    const kurz = knotenHinzufuegen(g, {
      typ: 'aktion',
      aktion: { art: 'verzoegern', dauer: 5, einheit: 'sekunden' },
    });
    expect(graphPruefen(kurz.graph).knoten[kurz.id]?.join()).toMatch(/10 Sekunden/);
  });
});

describe('Knoten-Editor: Anordnen, Rückgängig, Klartext, Pfad', () => {
  it('ordnet in Schichten, dann links und sonst rechts, Loses unten', () => {
    let g = weiche();
    g = knotenHinzufuegen(g, { typ: 'aktion', aktion: { art: 'senden', text: 'lose' } }).graph;
    const a = automatischAnordnen(g);
    const lage = (id: string) => a.knoten.find((k) => k.id === id)!.lage;
    expect(lage(START).y).toBeLessThan(lage('v').y);
    expect(lage('a1').y).toBe(lage('a2').y);
    expect(lage('a1').x).toBeLessThan(lage('a2').x);
    expect(lage('a3').y).toBeGreaterThan(lage('a1').y);
    for (const k of a.knoten) {
      expect(Math.abs(k.lage.x % 20)).toBe(0);
      expect(Math.abs(k.lage.y % 20)).toBe(0);
    }
  });

  it('Rückgängig und Wiederholen', () => {
    const g0 = regelZuGraph(kette);
    let v = verlaufNeu(g0);
    const g1 = knotenEntfernen(g0, 'a2');
    v = verlaufSetzen(v, g1);
    const g2 = knotenEntfernen(g1, 'b1');
    v = verlaufSetzen(v, g2);
    v = rueckgaengig(v);
    expect(v.jetzt).toBe(g1);
    v = rueckgaengig(v);
    expect(v.jetzt).toBe(g0);
    expect(rueckgaengig(v)).toBe(v);
    v = wiederholen(v);
    expect(v.jetzt).toBe(g1);
    // Eine neue Änderung verwirft den Wiederholen-Stapel.
    v = verlaufSetzen(v, g0);
    expect(v.nachher).toEqual([]);
    expect(wiederholen(v)).toBe(v);
  });

  it('Klartext mit Verzweigung', () => {
    const r = graphZuRegel(weiche(), { id: 'r1' });
    const z = graphZusammenfassung(r);
    expect(z[0]).toBe('Wenn jemand /frage schreibt:');
    expect(z[1]).toBe(
      '1. Der Bot prüft, ob die Nachricht „pizza“ enthält. Wenn ja: Schritt 2, sonst: Schritt 3.',
    );
    expect(z[2]).toBe('2. Der Bot sendet: „A“. Danach: Schluss.');
    expect(z[3]).toBe('3. Der Bot sendet: „B“.');
  });

  it('hebt den durchlaufenen Pfad hervor', () => {
    const g = weiche();
    const h = pfadHervorheben(g, ['v', 'a2']);
    expect([...h.knoten]).toEqual([START, 'v', 'a2']);
    expect([...h.kanten]).toEqual([`${START}|weiter|v`, 'v|sonst|a2']);
  });
});

/**
 * Das Beispiel aus dem Wunsch: „Wenn A und B, dann Folge A und B; wenn nur
 * B, dann nur Folge B; wenn Folge B und C, dann Folge C und D.“ Dieselben
 * Fälle prüft der Server (`fluss.rs`).
 */
function beispiel(): BotGraph {
  let g: BotGraph = {
    knoten: [
      {
        id: START,
        typ: 'ausloeser',
        lage: { x: 0, y: 0 },
        ausloeser: { art: 'befehl', befehl: 'x' },
      },
    ],
    kanten: [],
  };
  const bed = (muster: string) =>
    ({ typ: 'bedingung', bedingung: { art: 'nachricht', muster } }) as const;
  const folge = (text: string) => ({ typ: 'aktion', aktion: { art: 'senden', text } }) as const;
  const neu = (inhalt: Parameters<typeof knotenHinzufuegen>[1]) => {
    const r = knotenHinzufuegen(g, inhalt);
    g = r.graph;
    return r.id;
  };
  const A = neu(bed('a'));
  const B = neu(bed('b'));
  const FA = neu(folge('Folge A'));
  const FB = neu(folge('Folge B'));
  const C = neu(bed('c'));
  const FC = neu(folge('Folge C'));
  const FD = neu(folge('Folge D'));
  expect([A, B, FA, FB, C, FC, FD]).toEqual(['b1', 'b2', 'a1', 'a2', 'b3', 'a3', 'a4']);
  for (const [von, aus, nach] of [
    [START, 'weiter', A],
    [START, 'weiter', B],
    [A, 'dann', FA],
    [B, 'dann', FA],
    [B, 'dann', FB],
    [FB, 'weiter', C],
    [C, 'dann', FC],
    [C, 'dann', FD],
  ] as const) {
    expect(verbindungPruefen(g, von, aus, nach)).toBeNull();
    g = verbinden(g, von, aus, nach);
  }
  return g;
}

describe('Ablauf mit Verbindungen: parallel, seriell, Zusammenfluss', () => {
  const regel = graphZuRegel(beispiel(), { id: 'bsp' });
  const lauf = (wahr: string[]) =>
    flussLauf(regel, (id) => wahr.includes(id))
      .filter((id) => id.startsWith('a'))
      .map((id) => ({ a1: 'A', a2: 'B', a3: 'C', a4: 'D' })[id]);

  it('ist gültig und wird mit Verbindungen gespeichert', () => {
    expect(graphPruefen(beispiel()).ok).toBe(true);
    expect(regel.kanten).toHaveLength(8);
    expect(regelnPruefen({ version: 1, regeln: [regel] })).toBeNull();
  });

  it('A und B → Folge A und B (C geprüft)', () => {
    expect(lauf(['b1', 'b2'])).toEqual(['A', 'B']);
    expect(lauf(['b1', 'b2', 'b3'])).toEqual(['A', 'B', 'C', 'D']);
  });
  it('nur B → nur Folge B', () => {
    expect(lauf(['b2'])).toEqual(['B']);
  });
  it('nur A → nichts (Folge A braucht beide)', () => {
    expect(lauf(['b1'])).toEqual([]);
    expect(flussLauf(regel, (id) => id === 'b1')).toEqual(['b1', 'b2']);
  });
  it('B und C → Folge B, C und D; C wird nur nach Folge B geprüft', () => {
    expect(lauf(['b2', 'b3'])).toEqual(['B', 'C', 'D']);
    expect(flussLauf(regel, () => false)).toEqual(['b1', 'b2']);
  });
  it('„mindestens eine“ lässt Folge A schon bei A laufen – einmal', () => {
    const oder = graphZuRegel(eingangSetzen(beispiel(), 'a1', 'eine'), { id: 'bsp' });
    expect(flussLauf(oder, (id) => id === 'b1')).toEqual(['b1', 'b2', 'a1']);
    expect(flussLauf(oder, (id) => id !== 'b3').filter((id) => id === 'a1')).toHaveLength(1);
  });
  it('„nicht“ dreht eine Bedingung um', () => {
    const r = structuredClone(regel);
    const b2 = r.aktionen.find((a) => a.id === 'b2')!;
    if (b2.art === 'verzweigen') b2.nicht = true;
    expect(lauf.call(null, []).length).toBe(0);
    expect(flussLauf(r, () => false).filter((id) => id.startsWith('a'))).toEqual(['a2']);
  });
  it('Klartext nennt Zusammenfluss und mehrere Ziele', () => {
    const z = graphZusammenfassung(regel);
    expect(z[0]).toBe('Wenn jemand /x schreibt: zuerst Schritt 1 und 2.');
    expect(z.join('\n')).toMatch(/erst wenn alle 2 Wege ankommen/);
    expect(z.join('\n')).toMatch(/Wenn ja: Schritt 6 und 7/);
  });
  it('Warten: weiter hinter dem Warten in einem neuen Lauf', () => {
    const r: Regel = {
      id: 'w',
      ausloeser: { art: 'befehl', befehl: 'x' },
      aktionen: [
        { id: 'a', art: 'senden', text: 'a' },
        { id: 'w', art: 'warten', frage: '?', variable: 'v' },
        { id: 'c', art: 'verzweigen', bedingung: { art: 'nachricht', muster: 'ja' } },
        { id: 'ok', art: 'senden', text: 'ok' },
      ],
      kanten: [
        { von: START, nach: 'a' },
        { von: START, nach: 'w' },
        { von: 'w', nach: 'c' },
        { von: 'c', nach: 'ok', ausgang: 'dann' },
        { von: 'c', nach: 'w', ausgang: 'sonst' },
      ],
    };
    expect(regelnPruefen({ version: 1, regeln: [r] })).toBeNull();
    expect(flussLauf(r, () => true)).toEqual(['a', 'w']);
    expect(flussLauf(r, () => true, 'nach:w')).toEqual(['c', 'ok']);
    expect(flussLauf(r, () => false, 'nach:w')).toEqual(['c', 'w']);
    expect(flussLauf(r, () => true, '')).toEqual([]);
  });
});
