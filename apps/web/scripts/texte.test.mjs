import { expect, it } from 'vitest';
import { apiPruefen, beanstandungen, pruefen } from './texte.mjs';

/**
 * Jeder deutsche Text hat seine englische Fassung, keine liegt herum, die
 * Platzhalter stimmen, und nichts Neues steht ohne `tr()` im Code. Was zu tun
 * ist, steht in `docs/EXTENDING.md` („Texte und Sprachen“).
 */
it('Sprachdateien und Code passen zusammen', () => {
  expect(beanstandungen(pruefen())).toEqual([]);
}, 60_000);

it('Die Texte der API haben ihre englische Fassung', () => {
  expect(apiPruefen().aus).toEqual([]);
}, 60_000);
