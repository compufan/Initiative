import { describe, expect, it } from 'vitest';
import {
  CHAT_VOREINSTELLUNGEN,
  type ConversationDto,
  type ConversationMemberDto,
  type MemberRole,
} from '@initiative/shared';
import {
  aktuelleWahl,
  bildStil,
  hintergrundAnzeige,
  hintergrundBeschreibung,
  hintergrundPatch,
  schleier,
} from './chatHintergrund.js';
import { darfHintergrundAendern } from './gruppenRechte.js';

function mitglied(userId: string, role: MemberRole): ConversationMemberDto {
  return {
    userId,
    role,
    joinedAt: '2026-01-01T00:00:00Z',
    nickname: null,
    lastReadMessageId: null,
    siehtAb: null,
    user: { id: userId, displayName: userId } as ConversationMemberDto['user'],
  };
}

function chat(teil: Partial<ConversationDto> = {}): ConversationDto {
  return {
    id: 'c',
    type: 'group',
    title: 'G',
    avatarUrl: null,
    createdBy: 'o',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    members: [mitglied('o', 'owner'), mitglied('a', 'admin'), mitglied('m', 'member')],
    lastMessage: null,
    unreadCount: 0,
    verdeckterVerlauf: false,
    mutedUntil: null,
    archived: false,
    ...CHAT_VOREINSTELLUNGEN,
    ...teil,
  };
}

const bild = { anhangId: 'b1', url: '/api/v1/media/b1', abdunkeln: 40 };
const adresse = (url: string) => `https://api.example${url}`;

describe('Was gilt', () => {
  it('ohne alles: Standard – nichts am Verlauf, das Bild der Verwaltung scheint durch', () => {
    expect(aktuelleWahl(chat())).toEqual({ art: 'standard' });
    expect(hintergrundAnzeige(chat(), adresse)).toEqual({ klasse: '' });
    expect(hintergrundBeschreibung(chat())).toBe('Standard (aus der Verwaltung)');
  });
  it('eine Vorlage setzt nur ihre Klasse', () => {
    const c = chat({ hintergrund: 'salbei' });
    expect(aktuelleWahl(c)).toEqual({ art: 'vorlage', name: 'salbei' });
    expect(hintergrundAnzeige(c, adresse)).toEqual({ klasse: ' hg-salbei hat-hintergrund' });
  });
  it('ein eigenes Bild gewinnt und kommt als Variable mit Schleier', () => {
    const c = chat({ hintergrund: 'sand', hintergrundBild: bild });
    expect(aktuelleWahl(c)).toEqual({ art: 'bild', anhangId: 'b1', abdunkeln: 40 });
    const anzeige = hintergrundAnzeige(c, adresse);
    expect(anzeige.klasse).toBe(' hat-hintergrundbild');
    expect(anzeige.stil).toEqual({
      '--hg-bild': 'url("https://api.example/api/v1/media/b1")',
      '--hg-schleier': '40%',
    });
    expect(hintergrundBeschreibung(c)).toBe('Eigenes Bild');
  });
});

describe('Schleier', () => {
  it('nie ganz ohne, nie mehr als der Server erlaubt', () => {
    expect(schleier(0)).toBe(10);
    expect(schleier(33.4)).toBe(33);
    expect(schleier(95)).toBe(80);
    expect(schleier(Number.NaN)).toBe(25);
  });
  it('eine Adresse mit Anführungszeichen bricht die Regel nicht auf', () => {
    expect(bildStil('/a"b)', 20)['--hg-bild']).toBe('url("/a\\"b)")');
  });
});

describe('Was zum Server geht', () => {
  it('Standard, Vorlage, Bild', () => {
    expect(hintergrundPatch({ art: 'standard' })).toEqual({ hintergrund: null });
    expect(hintergrundPatch({ art: 'vorlage', name: 'karo' })).toEqual({ hintergrund: 'karo' });
    expect(hintergrundPatch({ art: 'bild', anhangId: 'x', abdunkeln: 3 })).toEqual({
      hintergrundBild: { anhangId: 'x', abdunkeln: 10 },
    });
  });
});

describe('Wer ändern darf – wie der Server', () => {
  it('Gruppe mit „nur Admins ändern die Info“: Admins und Besitzer', () => {
    const c = chat();
    expect(darfHintergrundAendern(c, 'o')).toBe(true);
    expect(darfHintergrundAendern(c, 'a')).toBe(true);
    expect(darfHintergrundAendern(c, 'm')).toBe(false);
  });
  it('Schalter aus: alle Mitglieder', () => {
    const c = chat({
      settings: { ...CHAT_VOREINSTELLUNGEN.settings, nurAdminsInfo: false },
    });
    expect(darfHintergrundAendern(c, 'm')).toBe(true);
  });
  it('Direktchat: beide – wer nicht drin ist, niemand', () => {
    const c = chat({ type: 'direct', members: [mitglied('o', 'owner'), mitglied('m', 'member')] });
    expect(darfHintergrundAendern(c, 'm')).toBe(true);
    expect(darfHintergrundAendern(c, 'o')).toBe(true);
    expect(darfHintergrundAendern(c, 'fremd')).toBe(false);
    expect(darfHintergrundAendern(chat(), 'fremd')).toBe(false);
  });
});
