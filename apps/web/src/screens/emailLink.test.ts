import { describe, expect, it } from 'vitest';
import { emailLinkErkennen } from './EmailLinkScreen.js';

function ort(pfad: string, hash: string): Location {
  return { pathname: pfad, hash } as Location;
}

describe('emailLinkErkennen', () => {
  it('liest den Token aus dem Fragment', () => {
    expect(emailLinkErkennen(ort('/email-bestaetigen', '#t=abc_-1'))).toEqual({
      art: 'bestaetigen',
      token: 'abc_-1',
    });
    expect(emailLinkErkennen(ort('/passwort-neu', '#t=xyz'))).toEqual({
      art: 'passwort',
      token: 'xyz',
    });
  });

  it('ignoriert andere Seiten und fehlende Tokens', () => {
    expect(emailLinkErkennen(ort('/chats', '#t=abc'))).toBeNull();
    expect(emailLinkErkennen(ort('/passwort-neu', ''))).toBeNull();
  });
});
