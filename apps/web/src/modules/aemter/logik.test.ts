import { describe, expect, it } from 'vitest';
import type { AmtDto } from './aemterApi.js';
import {
  aemterJePerson,
  aemterVon,
  amtText,
  eingabeFehler,
  inhaberImChat,
  rechteVon,
  zielAus,
  zielWert,
} from './logik.js';

const amt = (teil: Partial<AmtDto>): AmtDto => ({
  id: teil.name ?? 'x',
  conversationId: 'c',
  vorlage: null,
  name: 'Amt',
  emoji: '🎖️',
  rechte: [],
  inhaber: [],
  ...teil,
});

const kasse = amt({
  name: 'Kassenwart',
  emoji: '💰',
  vorlage: 'kassenwart',
  rechte: ['kasse'],
  inhaber: ['a', 'b'],
});
const theke = amt({
  name: 'Thekenwart',
  emoji: '🍺',
  rechte: ['inventar', 'termine'],
  inhaber: ['a'],
});
const archiv = amt({ name: 'Archiv', emoji: '🗄️', rechte: [], inhaber: ['a'] });

describe('Ämter', () => {
  it('ordnet Vorlagen vor eigene Ämter, dann nach Namen', () => {
    expect(aemterVon([theke, archiv, kasse], 'a').map((x) => x.name)).toEqual([
      'Kassenwart',
      'Archiv',
      'Thekenwart',
    ]);
    expect(aemterVon([theke, kasse], 'c')).toEqual([]);
  });

  it('sammelt je Person und vereinigt die Rechte', () => {
    const karte = aemterJePerson([theke, kasse, archiv]);
    expect(karte.get('b')?.map((x) => x.name)).toEqual(['Kassenwart']);
    expect(karte.get('a')?.map(amtText)).toEqual(['💰 Kassenwart', '🗄️ Archiv', '🍺 Thekenwart']);
    expect([...rechteVon([theke, kasse], 'a')].sort()).toEqual(['inventar', 'kasse', 'termine']);
    expect(rechteVon([theke, kasse], 'b')).toEqual(new Set(['kasse']));
  });

  it('prüft Name und Emoji wie der Server', () => {
    expect(eingabeFehler('Vorsitz', '🎩')).toBeNull();
    expect(eingabeFehler('  ', '🎩')).toMatch(/Namen/);
    expect(eingabeFehler('x'.repeat(41), '🎩')).toMatch(/40/);
    expect(eingabeFehler('Vorsitz', 'VS')).toMatch(/Emoji/);
    expect(eingabeFehler('Vorsitz', '')).toMatch(/Emoji/);
    expect(eingabeFehler('Vorsitz', '✍️')).toBeNull();
  });

  it('zählt nur Inhaber, die noch im Chat sind', () => {
    expect(inhaberImChat(kasse, new Set(['b']))).toEqual(['b']);
  });
});

describe('Ziel: Person oder Amt', () => {
  it('passt beides in einen Auswahlwert und zurück', () => {
    expect(zielWert('p1', null)).toBe('p1');
    expect(zielWert('p1', 'a1')).toBe('amt:a1');
    expect(zielWert(null, null)).toBe('');
    expect(zielAus('amt:a1')).toEqual({ person: null, amt: 'a1' });
    expect(zielAus('p1')).toEqual({ person: 'p1', amt: null });
    expect(zielAus('')).toEqual({ person: null, amt: null });
  });
});
