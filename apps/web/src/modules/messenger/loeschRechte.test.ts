import { describe, expect, it } from 'vitest';
import type { ConversationDto } from '@initiative/shared';
import {
  darfFremdLoeschen,
  fremdGeloeschtText,
  gruppenNameBestaetigt,
  istGeloeschtesKonto,
} from './loeschRechte.js';

function gruppe(
  rollen: Record<string, 'owner' | 'admin' | 'member'>,
  type: 'group' | 'direct' = 'group',
) {
  return {
    type,
    members: Object.entries(rollen).map(([userId, role]) => ({ userId, role })),
  } as unknown as Pick<ConversationDto, 'type' | 'members'>;
}

describe('darfFremdLoeschen – dieselbe Rangordnung wie der Server', () => {
  const chat = gruppe({ olga: 'owner', anna: 'admin', arne: 'admin', mia: 'member' });

  it('Besitzer löscht alles, Admin nur echt darunter, Mitglied nichts', () => {
    expect(darfFremdLoeschen(chat, 'olga', 'anna')).toBe(true);
    expect(darfFremdLoeschen(chat, 'olga', 'mia')).toBe(true);
    expect(darfFremdLoeschen(chat, 'anna', 'mia')).toBe(true);
    expect(darfFremdLoeschen(chat, 'anna', 'arne')).toBe(false);
    expect(darfFremdLoeschen(chat, 'anna', 'olga')).toBe(false);
    expect(darfFremdLoeschen(chat, 'mia', 'anna')).toBe(false);
  });

  it('ohne Absender (gelöschtes Konto) und Ausgetretene: die Verwaltung', () => {
    expect(darfFremdLoeschen(chat, 'anna', null)).toBe(true);
    expect(darfFremdLoeschen(chat, 'anna', 'weg')).toBe(true);
    expect(darfFremdLoeschen(chat, 'mia', null)).toBe(false);
  });

  it('im Direktchat moderiert niemand', () => {
    expect(darfFremdLoeschen(gruppe({ a: 'owner', b: 'member' }, 'direct'), 'a', 'b')).toBe(false);
  });
});

describe('Platzhalter und gelöschte Konten', () => {
  it('nennt Absender, Löschenden und Rolle', () => {
    expect(fremdGeloeschtText('Anna', 'Ben', 'admin')).toBe(
      'Nachricht von Anna wurde von Ben (Admin) gelöscht',
    );
    expect(fremdGeloeschtText(null, 'Olga', 'owner')).toBe(
      'Eine Nachricht wurde von Olga (Ersteller) gelöscht',
    );
  });

  it('erkennt ein gelöschtes Konto, aber keine lokale Nachricht, keinen Bot, keinen Gast', () => {
    const basis = { id: 'm1', senderId: null, type: 'text', metadata: {} };
    expect(istGeloeschtesKonto(basis)).toBe(true);
    expect(istGeloeschtesKonto({ ...basis, id: 'local:x' })).toBe(false);
    expect(istGeloeschtesKonto({ ...basis, pending: true })).toBe(false);
    expect(istGeloeschtesKonto({ ...basis, metadata: { bot: { id: 'b' } } })).toBe(false);
    expect(istGeloeschtesKonto({ ...basis, metadata: { importiert: {} } })).toBe(false);
    expect(istGeloeschtesKonto({ ...basis, type: 'system' })).toBe(false);
    expect(istGeloeschtesKonto({ ...basis, senderId: 'u1' })).toBe(false);
  });

  it('Gruppenname bestätigt ohne Gross/Klein, leerer Name heisst „Gruppe“', () => {
    expect(gruppenNameBestaetigt(' hütte ', 'Hütte')).toBe(true);
    expect(gruppenNameBestaetigt('Hütt', 'Hütte')).toBe(false);
    expect(gruppenNameBestaetigt('gruppe', null)).toBe(true);
    expect(gruppenNameBestaetigt('', '')).toBe(false);
  });
});
