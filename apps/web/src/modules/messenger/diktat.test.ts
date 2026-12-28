import { expect, it } from 'vitest';
import { diktatFuegen } from './diktat.js';

it('fügt an der Schreibmarke ein, mit genau den fehlenden Leerzeichen', () => {
  expect(diktatFuegen('', 0, 0, 'Hallo.')).toEqual({ text: 'Hallo.', marke: 6 });
  expect(diktatFuegen('Hallo.', 6, 6, 'Wie geht es?')).toEqual({
    text: 'Hallo. Wie geht es?',
    marke: 19,
  });
  expect(diktatFuegen('Ich komme morgen', 10, 10, 'gern')).toEqual({
    text: 'Ich komme gern morgen',
    marke: 14,
  });
  expect(diktatFuegen('Bis XX!', 4, 6, 'bald')).toEqual({ text: 'Bis bald!', marke: 8 });
});
