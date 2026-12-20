import { describe, expect, it } from 'vitest';
import {
  BOT_VORLAGEN,
  befehlNormal,
  globPasst,
  nachrichtPasst,
  platzhalterRendern,
  regelnPruefen,
  regelZusammenfassung,
  wortfilterAnwenden,
  type Regel,
} from './bots.js';
import { vergleichGilt } from './bots.js';

describe('Bots: Schema', () => {
  it('alle Vorlagen sind gültig', () => {
    expect(BOT_VORLAGEN.length).toBeGreaterThanOrEqual(10);
    for (const v of BOT_VORLAGEN) {
      expect(regelnPruefen(v.regeln), v.schluessel).toBeNull();
    }
  });

  it('deckt die häufigsten Einsätze ab', () => {
    const arten = new Set(BOT_VORLAGEN.flatMap((v) => v.regeln.regeln.map((r) => r.ausloeser.art)));
    for (const art of [
      'zeitplan',
      'mitglied_neu',
      'umfrage_beendet',
      'geburtstag',
      'termin_naht',
      'befehl',
      'spam',
      'webhook',
      'monatsende',
      'ausgabe_angelegt',
    ]) {
      expect(arten.has(art as never), art).toBe(true);
    }
    expect(BOT_VORLAGEN.some((v) => v.regeln.schimpfwoerter)).toBe(true);
  });

  it('lehnt Kaputtes ab', () => {
    const basis = structuredClone(BOT_VORLAGEN[0]!.regeln);
    (basis.regeln[0]!.ausloeser as { uhrzeit: string }).uhrzeit = '25:00';
    expect(regelnPruefen(basis)).toMatch(/HH:MM/);

    const leer = structuredClone(BOT_VORLAGEN[0]!.regeln);
    leer.regeln[0]!.aktionen = [];
    expect(regelnPruefen(leer)).toMatch(/Aktion/);

    const verweis = structuredClone(BOT_VORLAGEN[0]!.regeln);
    verweis.regeln[0]!.aktionen[0]!.weiter = 'fehlt';
    expect(regelnPruefen(verweis)).toMatch(/unbekannten Schritt/);

    const woche = structuredClone(BOT_VORLAGEN[0]!.regeln);
    (woche.regeln[0]!.ausloeser as { wochentage: number[] }).wochentage = [];
    expect(regelnPruefen(woche)).toMatch(/Wochentag/);
  });
});

describe('Bots: Platzhalter', () => {
  const werte: Record<string, string> = { name: 'Ada', 'webhook.text': '{wert:geheim}' };
  const nach = (k: string) => werte[k];
  it('füllt ein und wählt zufällig', () => {
    expect(platzhalterRendern('Hallo {name}!', nach)).toBe('Hallo Ada!');
    expect(platzhalterRendern('{zufall:Pizza|Sushi}', nach, () => 1)).toBe('Sushi');
  });
  it('lässt Unbekanntes stehen und wertet Eingesetztes nicht aus', () => {
    expect(platzhalterRendern('{gibtsnicht} {', nach)).toBe('{gibtsnicht} {');
    expect(platzhalterRendern('{webhook.text}', nach)).toBe('{wert:geheim}');
  });
});

describe('Bots: Klartext', () => {
  it('fasst eine Regel in einem Satz zusammen', () => {
    const regel = BOT_VORLAGEN.find((v) => v.schluessel === 'training')!.regeln.regeln[0]!;
    expect(regelZusammenfassung(regel)).toBe(
      'Jeden Montag um 18:00 sendet der Bot: „Jeden Montag: Wer ist beim Training? 🏃“.',
    );
    const mehr: Regel = {
      id: 'r1',
      ausloeser: { art: 'befehl', befehl: 'dabei' },
      bedingungen: [{ art: 'uhrzeit', von: '08:00', bis: '22:00' }],
      aktionen: [
        { id: 'a1', art: 'liste', name: 'teilnehmer', tun: 'eintragen' },
        { id: 'a2', art: 'senden', text: '{liste}' },
      ],
    };
    expect(regelZusammenfassung(mehr)).toBe(
      'Wenn jemand /dabei schreibt (falls es zwischen 08:00 und 22:00 Uhr ist) trägt der Bot die Person in „teilnehmer“ ein, danach sendet: „{liste}“.',
    );
  });
});

describe('Bots: Muster und Wortfilter', () => {
  it('vergleicht Platzhalter ohne ReDoS', () => {
    expect(globPasst('schei*', 'Scheibe')).toBe(true);
    expect(globPasst('h?llo', 'hallo')).toBe(true);
    const start = Date.now();
    expect(globPasst('*a*a*a*a*a*a*b', 'a'.repeat(5000))).toBe(false);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('erkennt Nachrichten-Auslöser', () => {
    expect(nachrichtPasst('training', 'enthaelt', false, 'Wann ist Training?')).toBe(true);
    expect(nachrichtPasst('rain', 'wort', false, 'Training')).toBe(false);
    expect(nachrichtPasst('ja', 'genau', false, ' Ja ')).toBe(true);
    expect(befehlNormal('/Würfeln')).toBe('wuerfeln');
  });

  it('ersetzt, markiert und blockiert wie der Server', () => {
    const g = wortfilterAnwenden('Ich mag BROKKOLI und doof', [
      { muster: 'brokkoli', aktion: 'ersetzen', ersatz: 'Gemüse' },
      { muster: 'doof', aktion: 'ersetzen' },
    ]);
    expect(g.text).toBe('Ich mag Gemüse und ****');
    expect(g.aktion).toBe('ersetzen');
    expect(
      wortfilterAnwenden('Doofheit', [{ muster: 'doof', aktion: 'ersetzen' }]).aktion,
    ).toBeNull();
    const stark = wortfilterAnwenden('spam und doof', [
      { muster: 'doof', aktion: 'markieren' },
      { muster: 'spam', aktion: 'blockieren' },
    ]);
    expect(stark.aktion).toBe('blockieren');
    expect(stark.treffer).toEqual(['doof', 'spam']);
  });
});

describe('Bots: Vergleiche (wie text::vergleich_gilt)', () => {
  it('Text, Zahlen, Muster, Gross/Klein', () => {
    expect(vergleichGilt('gleich', ' Ja ', 'ja')).toBe(true);
    expect(vergleichGilt('gleich', 'Ja', 'ja', '', true)).toBe(false);
    expect(vergleichGilt('ungleich', 'a', 'b')).toBe(true);
    expect(vergleichGilt('enthaelt', 'Hallo Welt', 'WELT')).toBe(true);
    expect(vergleichGilt('enthaelt_nicht', 'Hallo', 'x')).toBe(true);
    expect(vergleichGilt('beginnt', 'Hallo', 'ha')).toBe(true);
    expect(vergleichGilt('endet', 'Hallo', 'LO')).toBe(true);
    expect(vergleichGilt('leer', '  ')).toBe(true);
    expect(vergleichGilt('nicht_leer', 'x')).toBe(true);
    expect(vergleichGilt('zahl', '-2,5')).toBe(true);
    expect(vergleichGilt('zahl', '1e5')).toBe(false);
    expect(vergleichGilt('groesser', '10', '9')).toBe(true);
    expect(vergleichGilt('kleiner', 'abc', '9')).toBe(false);
    expect(vergleichGilt('groesser_gleich', '3', '3,0')).toBe(true);
    expect(vergleichGilt('kleiner_gleich', '2.5', '3')).toBe(true);
    expect(vergleichGilt('zwischen', '5', '1', '10')).toBe(true);
    expect(vergleichGilt('zwischen', '11', '1', '10')).toBe(false);
    expect(vergleichGilt('muster', 'Pizza bitte', 'pizza*')).toBe(true);
    expect(vergleichGilt('muster', 'Pizza', 'p?zza', '', true)).toBe(false);
  });
});
