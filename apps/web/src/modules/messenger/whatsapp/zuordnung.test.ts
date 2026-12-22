import { describe, expect, it } from 'vitest';
import type { MessageDto } from '@initiative/shared';
import { doppeltZugeordnet, herkunftText, waehlbar, zuordnungAnwenden } from './zuordnung.js';
import { zuordnungVorschlagen } from './importieren.js';

function nachricht(
  id: string,
  importiert: Record<string, unknown> | undefined,
  extra: Partial<MessageDto> = {},
): MessageDto {
  return {
    id,
    conversationId: 'c1',
    senderId: null,
    type: 'text',
    body: 'x',
    metadata: importiert ? { importiert } : {},
    attachments: [],
    reactions: [],
    createdAt: '2024-03-12T17:45:00Z',
    editedAt: null,
    deletedAt: null,
    replyToId: null,
    ...extra,
  } as unknown as MessageDto;
}

const imp = (name: string, gast = true) => ({
  quelle: 'whatsapp',
  id: 'i1',
  index: 0,
  zeit: '2024-03-12T17:45:00Z',
  name,
  ...(gast ? { gast: true } : {}),
});

describe('zuordnungAnwenden', () => {
  const liste = [
    nachricht('a', imp('Max')),
    nachricht('b', imp('Moritz')),
    nachricht('c', imp('Max')),
    nachricht('d', undefined, { senderId: 'u9' }),
    nachricht('e', { ...imp('Max'), gast: undefined }, { type: 'system' }),
    nachricht('f', { ...imp('Max'), id: 'i2' }),
  ];

  it('setzt Absender und nimmt „gast“ nur bei diesem Namen dieses Imports', () => {
    const neu = zuordnungAnwenden(liste, {
      conversationId: 'c1',
      importId: 'i1',
      name: 'Max',
      userId: 'u1',
    });
    expect(neu).not.toBeNull();
    expect(neu!.geaendert.map((m) => m.id)).toEqual(['a', 'c']);
    expect(neu!.alle[0]!.senderId).toBe('u1');
    expect(neu!.alle[0]!.metadata.importiert?.gast).toBeUndefined();
    expect(neu!.alle[0]!.metadata.importiert?.name).toBe('Max');
    // Unbeteiligte bleiben dieselben Objekte.
    expect(neu!.alle[1]).toBe(liste[1]);
    expect(neu!.alle[4]).toBe(liste[4]);
    expect(neu!.alle[5]).toBe(liste[5]);
  });

  it('macht einen Namen wieder offen', () => {
    const zugeordnet = [nachricht('a', imp('Max', false), { senderId: 'u1' })];
    const neu = zuordnungAnwenden(zugeordnet, {
      conversationId: 'c1',
      importId: 'i1',
      name: 'Max',
      userId: null,
    });
    expect(neu!.alle[0]!.senderId).toBeNull();
    expect(neu!.alle[0]!.metadata.importiert?.gast).toBe(true);
  });

  it('meldet „nichts geändert“, wenn alles schon stimmt oder ein anderer Chat gemeint ist', () => {
    expect(
      zuordnungAnwenden(liste, { conversationId: 'c1', importId: 'i1', name: 'Max', userId: null }),
    ).toBeNull();
    expect(
      zuordnungAnwenden(liste, { conversationId: 'c2', importId: 'i1', name: 'Max', userId: 'u1' }),
    ).toBeNull();
  });
});

describe('eine Person je Name', () => {
  it('findet doppelt vergebene Personen', () => {
    expect([...doppeltZugeordnet({ A: 'u1', B: 'u1', C: 'u2', D: null })].sort()).toEqual([
      'A',
      'B',
    ]);
    expect(doppeltZugeordnet({ A: 'u1', B: null }).size).toBe(0);
  });

  it('bietet nur freie Personen an – und wer abgelehnt hat, nur sich selbst', () => {
    const mitglieder = [{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }];
    const namen = [
      { name: 'Max', userId: 'u1' },
      { name: 'Moritz', userId: null },
    ];
    expect(waehlbar(mitglieder, 'Moritz', namen, ['u3'], 'u2').map((m) => m.userId)).toEqual([
      'u2',
    ]);
    expect(waehlbar(mitglieder, 'Moritz', namen, ['u3'], 'u3').map((m) => m.userId)).toEqual([
      'u2',
      'u3',
    ]);
    // Der eigene Name behält seine Person in der Auswahl.
    expect(waehlbar(mitglieder, 'Max', namen, [], null).map((m) => m.userId)).toEqual([
      'u1',
      'u2',
      'u3',
    ]);
  });

  it('schlägt jede Person höchstens einmal vor', () => {
    const vorschlag = zuordnungVorschlagen(
      ['Anna', 'anna ', 'Bodo'],
      [
        { userId: 'u1', namen: ['Anna'] },
        { userId: 'u2', namen: ['Bodo'] },
      ],
    );
    expect(vorschlag).toEqual({ Anna: 'u1', 'anna ': null, Bodo: 'u2' });
  });
});

describe('herkunftText', () => {
  it('nennt Import, Namen und Zuordnung', () => {
    const text = herkunftText({
      importId: 'i1',
      importiertVon: 'u1',
      importiertVonName: 'Anna',
      importiertAm: '2025-03-12T10:00:00Z',
      name: 'Bodo WA',
      zugeordnet: null,
      zugeordnetName: null,
    });
    expect(text).toBe(
      'Importiert aus WhatsApp von Anna am 12.3.2025 · dort „Bodo WA“ · nicht zugeordnet',
    );
  });
});
