import { describe, expect, it } from 'vitest';
import {
  antwortenIm,
  imVerlauf,
  strangZeile,
  strangZielFuer,
  strangZielSetzen,
} from './straenge.js';

describe('Antwortstränge', () => {
  it('zählt Antworten und nennt, wann zuletzt', () => {
    const jetzt = new Date(2026, 11, 23, 15, 0);
    const heute = new Date(2026, 11, 23, 14, 3).toISOString();
    const gestern = new Date(2026, 11, 22, 9, 0).toISOString();
    const frueher = new Date(2026, 10, 3, 9, 0).toISOString();
    expect(strangZeile({ antworten: 5, zuletztAt: heute, teilnehmer: [] }, jetzt)).toBe(
      '5 Antworten · zuletzt 14:03',
    );
    expect(strangZeile({ antworten: 1, zuletztAt: gestern, teilnehmer: [] }, jetzt)).toBe(
      '1 Antwort · zuletzt gestern',
    );
    expect(strangZeile({ antworten: 2, zuletztAt: frueher, teilnehmer: [] }, jetzt)).toBe(
      '2 Antworten · zuletzt 3.11.',
    );
    expect(strangZeile({ antworten: 3, zuletztAt: null, teilnehmer: [] }, jetzt)).toBe(
      '3 Antworten',
    );
  });

  it('trennt Verlauf und Strang', () => {
    expect(imVerlauf({})).toBe(true);
    expect(imVerlauf({ nurImStrang: false })).toBe(true);
    expect(imVerlauf({ nurImStrang: true })).toBe(false);
    const liste = [
      { id: 'w', createdAt: '2026-01-01T10:00:00Z' },
      { id: 'b', strangId: 'w', createdAt: '2026-01-01T10:02:00Z' },
      { id: 'x', createdAt: '2026-01-01T10:03:00Z' },
      { id: 'a', strangId: 'w', createdAt: '2026-01-01T10:01:00Z' },
      { id: 'c', strangId: 'anders', createdAt: '2026-01-01T10:04:00Z' },
    ];
    expect(antwortenIm(liste, 'w').map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('schickt nur in den offenen Strang desselben Chats', () => {
    strangZielSetzen({ conversationId: 'c1', wurzelId: 'w', auchImChat: true });
    expect(strangZielFuer('c1')).toEqual({ conversationId: 'c1', wurzelId: 'w', auchImChat: true });
    expect(strangZielFuer('c2')).toBeNull();
    strangZielSetzen(null);
    expect(strangZielFuer('c1')).toBeNull();
  });
});
