import { describe, expect, it } from 'vitest';
import { BETREFF_MAX, empfaengerText, rundmailFehler, verbleibendText } from './rundmail.js';

describe('Rundmail', () => {
  it('prüft die Eingabe vor dem Absenden', () => {
    expect(rundmailFehler('', 'Text', false, false)).toMatch(/Betreff/);
    expect(rundmailFehler('x'.repeat(BETREFF_MAX + 1), 'Text', false, false)).toMatch(/zu lang/);
    expect(rundmailFehler('Treffen', '  ', false, false)).toMatch(/Text/);
    expect(rundmailFehler('Treffen', 'Am Freitag', false, false)).toBeNull();
    // Verschlüsselter Chat: nur mit ausdrücklicher Bestätigung.
    expect(rundmailFehler('Treffen', 'Am Freitag', true, false)).toMatch(/unverschlüsselt/);
    expect(rundmailFehler('Treffen', 'Am Freitag', true, true)).toBeNull();
  });

  it('nennt Empfänger und was heute noch geht', () => {
    expect(empfaengerText(1, 0)).toBe('an 1 Mitglied');
    expect(empfaengerText(12, 3)).toBe(
      'an 12 Mitglieder (3 Mitglieder bekommen sie nicht: keine bestätigte Adresse oder abbestellt)',
    );
    expect(verbleibendText(2, 3)).toBe('Heute noch 2 von 3 Rundmails.');
    expect(verbleibendText(0, 3)).toMatch(/keine Rundmails mehr/);
  });
});
