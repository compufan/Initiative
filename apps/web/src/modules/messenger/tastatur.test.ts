import { expect, it } from 'vitest';
import { tastaturHoehe } from './tastatur.js';

const offen = { fenster: 800, sichtbar: 500, oben: 0, zoom: 1, schreibt: true };

it('Abstand nur mit offener Tastatur', () => {
  expect(tastaturHoehe(offen)).toBe(300);
  // Tastatur zu, aber das Ereignis kam nie: Das Feld hat den Fokus nicht mehr.
  expect(tastaturHoehe({ ...offen, schreibt: false })).toBe(0);
  // Mit zwei Fingern vergrössert: Der Ausschnitt ist kleiner, keine Tastatur.
  expect(tastaturHoehe({ ...offen, zoom: 1.6 })).toBe(0);
  expect(tastaturHoehe({ ...offen, sichtbar: 760 })).toBe(0);
});
