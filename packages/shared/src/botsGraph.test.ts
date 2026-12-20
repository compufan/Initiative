import { describe, expect, it } from 'vitest';
import { BOT_VORLAGEN, regelnPruefen, type Regel } from './bots.js';
import {
  START,
  automatischAnordnen,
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
    expect(g.knoten.map((k) => k.id)).toEqual([START, '@b1', 'a1', 'a2']);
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

  it('eine Verzweigung wird mit dann/sonst und ende gespeichert', () => {
    const g = weiche();
    expect(graphPruefen(g).ok).toBe(true);
    const r = graphZuRegel(g, { id: 'r1' });
    const [v, a, b] = r.aktionen;
    expect(v).toMatchObject({ id: 'v', art: 'verzweigen', dann: a!.id, sonst: b!.id });
    expect(a!.ende).toBe(true);
    expect(b!.ende).toBeUndefined();
    expect(regelIstLinear(r)).toBe(false);
    expect(regelnPruefen({ version: 1, regeln: [r] })).toBeNull();
    // Und zurück: dieselben Linien.
    const wieder = regelZuGraph(r);
    expect(wieder.kanten).toEqual(expect.arrayContaining(g.kanten));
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
    for (let i = 0; i < 14; i++) {
      g = knotenHinzufuegen(g, { typ: 'aktion', aktion: { art: 'senden', text: 'x' } }).graph;
    }
    expect(graphPruefen(g).allgemein.join()).toMatch(/Höchstens 15/);
  });

  it('Bedingungen nur direkt hinter dem Auslöser', () => {
    const g = regelZuGraph(kette);
    expect(verbindungPruefen(g, 'a2', 'weiter', '@b1')).toMatch(/Verzweigen/);
    expect(verbindungPruefen(g, 'a2', 'weiter', START)).toMatch(/keinen Eingang/);
    expect(verbindungPruefen(g, 'a1', 'dann', 'a2')).toMatch(/keinen solchen Ausgang/);
    expect(verbindungPruefen(g, 'a2', 'weiter', 'a1')).toBeNull();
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
    const g2 = knotenEntfernen(g1, '@b1');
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
