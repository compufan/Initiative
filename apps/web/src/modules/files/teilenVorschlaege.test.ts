import { describe, expect, it } from 'vitest';
import type { ConversationDto } from '@initiative/shared';
import { teilenVorschlaege } from './teilenVorschlaege.js';

function chat(id: string, leute: [string, string][]) {
  return {
    id,
    members: leute.map(([userId, displayName]) => ({ userId, user: { displayName } })),
  } as unknown as Pick<ConversationDto, 'id' | 'members'>;
}

describe('teilenVorschlaege', () => {
  const chats = [
    chat('c1', [
      ['ich', 'Ich'],
      ['z', 'Zora'],
      ['b', 'Bea'],
    ]),
    chat('c2', [
      ['ich', 'Ich'],
      ['a', 'Anton'],
      ['b', 'Bea'],
    ]),
  ];

  it('zeigt ohne Herkunftschat alle Bekannten – ohne mich, jede Person einmal', () => {
    expect(teilenVorschlaege(chats, 'ich', null).map((p) => p.displayName)).toEqual([
      'Anton',
      'Bea',
      'Zora',
    ]);
  });

  it('stellt die Mitglieder des Herkunftschats nach vorn', () => {
    expect(teilenVorschlaege(chats, 'ich', 'c2').map((p) => p.id)).toEqual(['a', 'b', 'z']);
  });

  it('bleibt leer nur, wenn es niemanden gibt', () => {
    expect(teilenVorschlaege([], 'ich', null)).toEqual([]);
  });
});
