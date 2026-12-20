import { describe, expect, it } from 'vitest';
import {
  BOT_GRENZEN,
  botDatei,
  botDateiLesen,
  flussLauf,
  regelnPruefen,
  teilablaeufePruefen,
  type BotRegeln,
  type Regel,
} from './bots.js';
import { ausgaenge, graphPruefen, graphZuRegel, regelZuGraph } from './botsGraph.js';

const werk = (regeln: Regel[], extra: Partial<BotRegeln> = {}): BotRegeln => ({
  version: 1,
  regeln,
  ...extra,
});

const schleife: Regel = {
  id: 'r1',
  ausloeser: { art: 'befehl', befehl: 'alle' },
  aktionen: [
    { id: 'l', art: 'fuer_jeden', quelle: 'liste', name: 'teilnehmer' },
    {
      id: 'a',
      art: 'text_bearbeiten',
      op: 'anhaengen',
      text: '{eintrag}',
      variable: 'x',
      bereich: 'lauf',
    },
    { id: 'z', art: 'senden', text: '{wert:x}' },
  ],
  kanten: [
    { von: '@start', nach: 'l' },
    { von: 'l', ausgang: 'jeder', nach: 'a' },
    { von: 'l', ausgang: 'fertig', nach: 'z' },
  ],
};

describe('Bots frei: neue Kästchen', () => {
  it('Schleife: Rumpf je Eintrag, danach einmal fertig', () => {
    expect(regelnPruefen(werk([schleife]))).toBeNull();
    expect(flussLauf(schleife, () => true, null, { durchgaenge: () => 3 })).toEqual([
      'l',
      'a',
      'a',
      'a',
      'z',
    ]);
  });

  it('Schleife: kein Warten im Rumpf, kein Eingang von außen', () => {
    const mitWarten: Regel = {
      ...schleife,
      aktionen: [
        ...schleife.aktionen,
        { id: 'v', art: 'verzoegern', dauer: 1, einheit: 'minuten' },
      ],
      kanten: [...schleife.kanten!, { von: 'a', nach: 'v' }],
    };
    expect(regelnPruefen(werk([mitWarten]))).toMatch(/kein Warten/);
    const aussen: Regel = { ...schleife, kanten: [...schleife.kanten!, { von: 'z', nach: 'a' }] };
    expect(regelnPruefen(werk([aussen]))).toMatch(/außerhalb/);
    const leer: Regel = {
      ...schleife,
      kanten: schleife.kanten!.filter((k) => k.ausgang !== 'jeder'),
    };
    expect(regelnPruefen(werk([leer]))).toMatch(/je Eintrag/);
  });

  it('Zufallsweiche: Ausgänge w0…, falscher Ausgang fällt auf', () => {
    const r: Regel = {
      id: 'r1',
      ausloeser: { art: 'befehl', befehl: 'los' },
      aktionen: [
        { id: 'w', art: 'zufallsweiche', gewichte: [70, 30] },
        { id: 'a', art: 'senden', text: 'A' },
        { id: 'b', art: 'senden', text: 'B' },
      ],
      kanten: [
        { von: '@start', nach: 'w' },
        { von: 'w', ausgang: 'w0', nach: 'a' },
        { von: 'w', ausgang: 'w1', nach: 'b' },
      ],
    };
    expect(regelnPruefen(werk([r]))).toBeNull();
    expect(flussLauf(r, () => true, null, { weiche: () => 1 })).toEqual(['w', 'b']);
    const g = regelZuGraph(r);
    expect(ausgaenge(g.knoten.find((k) => k.id === 'w')!)).toEqual(['w0', 'w1']);
    const falsch = {
      ...r,
      kanten: [...r.kanten!, { von: 'w', ausgang: 'w5' as const, nach: 'a' }],
    };
    expect(regelnPruefen(werk([falsch]))).toMatch(/falschem Ausgang/);
    // Ohne Verbindungen (alte Form) gibt es keine Weiche.
    const { kanten: _k, ...alt } = r;
    expect(regelnPruefen(werk([alt]))).toMatch(/Knoten-Editor/);
  });

  it('mehrere Auslöser: bis zu 5, höchstens ein zeitgesteuerter, runden über den Graphen', () => {
    const r: Regel = {
      id: 'r1',
      ausloeser: { art: 'befehl', befehl: 'hallo' },
      weitereAusloeser: [{ art: 'knopf', knopf: 'Hallo' }, { art: 'mitglied_neu' }],
      aktionen: [{ id: 'a1', art: 'senden', text: 'Hi {name}' }],
    };
    expect(regelnPruefen(werk([r]))).toBeNull();
    const g = regelZuGraph(r);
    expect(g.weitere).toHaveLength(2);
    expect(graphPruefen(g).ok).toBe(true);
    expect(graphZuRegel(g, r).weitereAusloeser).toEqual(r.weitereAusloeser);
    const zuViele = {
      ...r,
      weitereAusloeser: Array(BOT_GRENZEN.ausloeser).fill({ art: 'webhook' }),
    };
    expect(regelnPruefen(werk([zuViele]))).toMatch(/Höchstens 5 Auslöser/);
    const zweiUhren: Regel = {
      ...r,
      ausloeser: { art: 'monatsende', uhrzeit: '20:00' },
      weitereAusloeser: [{ art: 'geburtstag', uhrzeit: '09:00' }],
    };
    expect(regelnPruefen(werk([zweiUhren]))).toMatch(/zeitgesteuerter/);
  });

  it('Teilabläufe: Verweise, Rekursion, Tiefe, keine Pausen', () => {
    const t = (id: string, ruft?: string) => ({
      id,
      name: id.toUpperCase(),
      aktionen: [
        ruft
          ? { id: 'x', art: 'teilablauf' as const, teilablauf: ruft }
          : { id: 'x', art: 'senden' as const, text: 'hi' },
      ],
      kanten: [{ von: '@start', nach: 'x' }],
    });
    const regel: Regel = {
      id: 'r1',
      ausloeser: { art: 'befehl', befehl: 'los' },
      aktionen: [{ id: 'a', art: 'teilablauf', teilablauf: 't1' }],
    };
    expect(regelnPruefen(werk([regel], { teilablaeufe: [t('t1', 't2'), t('t2')] }))).toBeNull();
    expect(regelnPruefen(werk([regel]))).toMatch(/Unbekannter Teilablauf/);
    expect(
      teilablaeufePruefen({ regeln: [regel], teilablaeufe: [t('t1', 't2'), t('t2', 't1')] }),
    ).toMatch(/Rekursion/);
    expect(
      teilablaeufePruefen({
        regeln: [regel],
        teilablaeufe: [t('t1', 't2'), t('t2', 't3'), t('t3', 't4'), t('t4')],
      }),
    ).toMatch(/3 Ebenen/);
    const pause = {
      ...t('t1'),
      aktionen: [{ id: 'x', art: 'verzoegern' as const, dauer: 1, einheit: 'minuten' as const }],
    };
    expect(regelnPruefen(werk([regel], { teilablaeufe: [pause] }))).toMatch(/kein Warten/);
  });

  it('Knöpfe, Rechnen, Abrufen, Text, Zähler: Pflichtfelder und Grenzen', () => {
    const mit = (aktion: Record<string, unknown>) =>
      regelnPruefen(
        werk([
          {
            id: 'r1',
            ausloeser: { art: 'knopf' },
            aktionen: [{ id: 'a1', ...aktion } as Regel['aktionen'][number]],
          },
        ]),
      );
    expect(mit({ art: 'knoepfe', text: 'Frage?', knoepfe: ['Ja', 'Nein'] })).toBeNull();
    expect(mit({ art: 'knoepfe', text: 'Frage?', knoepfe: ['Ja'] })).toMatch(/Mindestens 2/);
    expect(mit({ art: 'knoepfe', text: 'F', knoepfe: Array(9).fill('x') })).toMatch(/Höchstens 8/);
    expect(mit({ art: 'knoepfe', text: 'F', knoepfe: ['x'.repeat(41), 'y'] })).not.toBeNull();
    expect(mit({ art: 'rechnen', a: '3', op: 'plus' })).toMatch(/zweiten Wert/);
    expect(mit({ art: 'rechnen', a: '3,5', op: 'runden', stellen: 0 })).toBeNull();
    expect(
      mit({ art: 'abrufen', url: 'https://api.example.org/x?q={args}', variable: 'v' }),
    ).toBeNull();
    expect(mit({ art: 'abrufen', url: 'https://{args}/x', variable: 'v' })).not.toBeNull();
    expect(mit({ art: 'text_bearbeiten', op: 'ersetzen', text: 'a' })).toMatch(/Suchtext/);
    expect(mit({ art: 'text_bearbeiten', op: 'teilen', text: 'a,b' })).toMatch(/Variable/);
    expect(mit({ art: 'zaehler', name: 'n', zeitraum: 'woche', bereich: 'person' })).toBeNull();
    expect(
      mit({ art: 'merken', name: 'n', wert: 'x', ablauf: { dauer: 10, einheit: 'sekunden' } }),
    ).toMatch(/Ablauf/);
  });
});

describe('Bots als Datei', () => {
  it('rundet und prüft beim Lesen vollständig', () => {
    const d = botDatei({ name: 'Quiz', vorlage: null, regeln: werk([schleife]) });
    const gelesen = botDateiLesen(JSON.stringify(d));
    expect(gelesen).toEqual({ ok: true, datei: d });
    expect(botDateiLesen('kein json')).toMatchObject({ ok: false });
    expect(botDateiLesen(JSON.stringify({ ...d, format: 'x' }))).toMatchObject({ ok: false });
    expect(botDateiLesen(JSON.stringify({ ...d, version: 2 }))).toMatchObject({ ok: false });
    const kaputt = { ...d, regeln: werk([{ ...schleife, kanten: [] }]) };
    expect(botDateiLesen(JSON.stringify(kaputt))).toMatchObject({ ok: false });
  });
});
