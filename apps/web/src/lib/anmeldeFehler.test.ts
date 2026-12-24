import { describe, expect, it } from 'vitest';
import { ApiError } from './api.js';
import { eingabeFehler, nameProblem, nameVorschlag } from './anmeldeFehler.js';

describe('Benutzername bei der Anmeldung', () => {
  it('schlägt zu Umlauten und Leerzeichen etwas Erlaubtes vor', () => {
    expect(nameVorschlag('Tinö')).toBe('tinoe');
    expect(nameVorschlag('Tino\u0308 Groß')).toBe('tinoe_gross');
    expect(nameVorschlag('René')).toBe('rene');
  });
  it('nennt den Grund, statt nur „nicht verarbeitet“', () => {
    expect(nameProblem('Tino')).toBeNull();
    expect(nameProblem('ab')).toMatch(/3 bis/);
    const fehler = new ApiError(
      422,
      'validation_failed',
      'Eingabe konnte nicht verarbeitet werden',
      [{ path: 'username', message: 'x' }],
    );
    expect(eingabeFehler(fehler, 'Tinö')).toMatch(/Umlaute.*tinoe/);
    expect(eingabeFehler(new ApiError(403, 'forbidden', 'Nein'), 'x')).toBe('Nein');
  });
});
