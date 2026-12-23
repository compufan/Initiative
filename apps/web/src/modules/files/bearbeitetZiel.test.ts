import { describe, expect, it } from 'vitest';
import type { AttachmentDto, BearbeitungDto, CollectionItemDto } from '@initiative/shared';
import {
  ablageSatz,
  ablageZiel,
  bearbeitungsZeilen,
  gruppenWort,
  gruppieren,
} from './bearbeitetZiel.js';

const sammlung = (
  art: 'normal' | 'chat' | 'eigene' | 'bearbeitet',
  myLevel: 'view' | 'edit' | 'own' = 'own',
) => ({
  id: 's1',
  art,
  myLevel,
  conversationId: art === 'chat' ? 'c1' : null,
  name: 'Urlaub',
});

describe('ablageZiel', () => {
  it('legt in eine Sammlung, in der man ändern darf', () => {
    expect(ablageZiel({ sammlung: sammlung('normal', 'edit') })).toEqual({
      art: 'sammlung',
      sammlungId: 's1',
      name: 'Urlaub',
    });
  });
  it('ohne Änderungsrecht: nirgends, mit Hinweis', () => {
    const ziel = ablageZiel({ sammlung: { ...sammlung('normal'), myLevel: 'view' } });
    expect(ziel).toEqual({ art: 'keins', ohneRecht: 'Urlaub' });
    expect(ablageSatz(ziel)).toContain('darfst du nichts ablegen');
  });
  it('Chat-Sammlung und Chat: nicht senden, nur verknüpfen', () => {
    expect(ablageZiel({ sammlung: sammlung('chat') })).toEqual({ art: 'chat', chatId: 'c1' });
    expect(ablageZiel({ chatId: 'c2' })).toEqual({ art: 'chat', chatId: 'c2' });
    expect(ablageSatz({ art: 'chat', chatId: 'c2' })).toContain('noch nicht im Chat geteilt');
  });
  it('feste eigene Sammlungen zeigen sie von selbst', () => {
    expect(ablageZiel({ sammlung: sammlung('eigene') })).toEqual({ art: 'keins' });
    expect(ablageZiel({ sammlung: sammlung('bearbeitet') })).toEqual({ art: 'keins' });
    expect(ablageZiel({})).toEqual({ art: 'keins' });
  });
});

const item = (
  id: string,
  gruppe: string,
  rolle: 'quelle' | 'version',
  sortKey: number,
): CollectionItemDto =>
  ({
    id,
    sortKey,
    attachment: { id, bearbeitungGruppe: gruppe, bearbeitungRolle: rolle } as AttachmentDto,
  }) as CollectionItemDto;

describe('gruppieren', () => {
  it('hält die Reihenfolge der Gruppen und stellt die Ausgangsdatei vorn', () => {
    const g = gruppieren([
      item('s', 'g2', 'quelle', 0),
      item('s1', 'g2', 'version', 1),
      item('b2', 'g1', 'version', 2),
      item('b', 'g1', 'quelle', 0),
      item('b1', 'g1', 'version', 1),
    ]);
    expect(g.map((x) => x.gruppe)).toEqual(['g2', 'g1']);
    expect(g[1]!.eintraege.map((e) => e.id)).toEqual(['b', 'b1', 'b2']);
  });
  it('benennt Paar, Triplett, Quartett', () => {
    expect([2, 3, 4, 9].map(gruppenWort)).toEqual(['Paar', 'Triplett', 'Quartett', '9 Dateien']);
  });
});

describe('bearbeitungsZeilen', () => {
  const leer: BearbeitungDto = { quelle: null, versionen: [], weitere: 0, darfBearbeiten: true };
  it('nennt die Ausgangsdatei nur, wenn man sie sieht', () => {
    expect(
      bearbeitungsZeilen({
        ...leer,
        quelle: {
          sichtbar: true,
          mitgesperrt: false,
          anhang: { fileName: 'Berg.jpg' } as AttachmentDto,
        },
      }).quelle,
    ).toBe('Bearbeitete Version von Berg.jpg');
    expect(
      bearbeitungsZeilen({ ...leer, quelle: { sichtbar: false, mitgesperrt: false } }).quelle,
    ).not.toContain('Berg');
  });
  it('zählt die sichtbaren Versionen', () => {
    const v = { anhang: {} as AttachmentDto, von: null, vonName: null, eigen: true };
    expect(bearbeitungsZeilen({ ...leer, versionen: [v, v] }).versionen).toBe(
      '2 bearbeitete Versionen',
    );
    expect(bearbeitungsZeilen(leer)).toEqual({ quelle: null, versionen: null });
  });
});
