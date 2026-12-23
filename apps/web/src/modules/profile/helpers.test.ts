import { describe, expect, it } from 'vitest';
import { DEFAULT_PRIVACY, type SelfUserDto } from '@initiative/shared';
import {
  mitteilungsInhalt,
  connectionInfo,
  errorMessage,
  memberSince,
  notificationSettings,
  stand,
} from './helpers.js';

function user(overrides: Partial<SelfUserDto> = {}): SelfUserDto {
  return {
    id: '11111111-1111-7111-8111-111111111111',
    username: 'mia',
    displayName: 'Mia',
    avatarUrl: null,
    bio: null,
    accent: '#6d7cff',
    lastSeenAt: null,
    createdAt: '2026-03-14T10:00:00.000Z',
    calendarToken: 'token',
    settings: {
      theme: 'system',
      marke: 'dezent',
      locale: 'de',
      notifications: { push: true, sound: true, previews: true },
      modules: {},
      privacy: DEFAULT_PRIVACY,
    },
    ...overrides,
  };
}

describe('connectionInfo', () => {
  it('names the three states a person can see', () => {
    expect(connectionInfo('online').label).toBe('Online');
    expect(connectionInfo('connecting').label).toBe('Verbindet …');
    expect(connectionInfo('idle').label).toBe('Verbindet …');
    expect(connectionInfo('offline').label).toBe('Offline');
  });

  it('keeps tone and label in sync', () => {
    expect(connectionInfo('online').tone).toBe('online');
    expect(connectionInfo('connecting').tone).toBe('pending');
    expect(connectionInfo('offline').tone).toBe('offline');
  });
});

describe('memberSince', () => {
  it('formats month and year in German', () => {
    expect(memberSince('2026-03-14T10:00:00.000Z')).toBe('Mitglied seit März 2026');
  });

  it('stays quiet without a usable date', () => {
    expect(memberSince(null)).toBeNull();
    expect(memberSince('keine Zeit')).toBeNull();
  });
});

describe('notificationSettings', () => {
  it('falls back to the defaults for an unknown user', () => {
    expect(notificationSettings(null)).toEqual({ push: true, sound: true, previews: true });
  });

  it('keeps what the account stores', () => {
    const settings = notificationSettings(
      user({
        settings: {
          theme: 'dark',
          marke: 'dezent',
          locale: 'de',
          notifications: { push: false, sound: true, previews: false },
          modules: {},
          privacy: DEFAULT_PRIVACY,
        },
      }),
    );
    expect(settings).toEqual({ push: false, sound: true, previews: false });
  });
});

describe('errorMessage', () => {
  it('prefers the message of a real error', () => {
    expect(errorMessage(new Error('Netz weg'), 'Ersatz')).toBe('Netz weg');
  });

  it('uses the fallback for anything else', () => {
    expect(errorMessage({ nope: true }, 'Ersatz')).toBe('Ersatz');
    expect(errorMessage(new Error(''), 'Ersatz')).toBe('Ersatz');
  });
});

describe('stand', () => {
  it('nimmt nur eine Git-Kennung aus stand.txt', () => {
    expect(stand('abc1234\n')).toBe('abc1234');
    expect(stand('0123456789abcdef0123')).toBe('0123456789ab');
    expect(stand('dev\n')).toBe('dev');
    // Die SPA-Weiche liefert index.html, wenn stand.txt fehlt.
    expect(stand('<!doctype html><html lang="de">')).toBe('dev');
    expect(stand('')).toBe('dev');
  });
});

describe('mitteilungsInhalt', () => {
  const basis = { push: true, sound: true, previews: true };
  it('nimmt die eigene Wahl, sonst die alte Vorschau', () => {
    expect(mitteilungsInhalt(basis)).toBe('voll');
    expect(mitteilungsInhalt({ ...basis, previews: false })).toBe('nichts');
    expect(mitteilungsInhalt({ ...basis, previews: false, inhalt: 'name' })).toBe('name');
  });
});
