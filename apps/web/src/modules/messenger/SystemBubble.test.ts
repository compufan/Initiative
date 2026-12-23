import { describe as gruppe, expect, it } from 'vitest';
import { describe } from './SystemBubble.js';

gruppe('Systemzeilen der Gruppenverwaltung', () => {
  it('nennen, was sich geändert hat', () => {
    expect(describe('conversation.renamed', 'Anna', [], null, 'Grillrunde')).toBe(
      'Anna hat die Gruppe in „Grillrunde“ umbenannt',
    );
    expect(describe('member.promoted', 'Du', ['Bodo'], null)).toBe(
      'Du hast Bodo zum Admin gemacht',
    );
    expect(describe('owner.transferred', 'Anna', ['Cleo'], null)).toBe(
      'Anna hat die Gruppe an Cleo übergeben',
    );
    expect(describe('conversation.settings', 'Anna', [], null, 'nur Admins dürfen schreiben')).toBe(
      'Anna hat die Gruppeneinstellungen geändert: nur Admins dürfen schreiben',
    );
    expect(describe('member.joined', 'Du', [], null)).toBe(
      'Du bist über einen Einladungslink beigetreten',
    );
    expect(describe('conversation.hintergrund', 'Anna', [], null)).toBe(
      'Anna hat den Hintergrund geändert',
    );
    expect(describe('conversation.hintergrund.standard', 'Du', [], null)).toBe(
      'Du hast den Hintergrund auf Standard zurückgesetzt',
    );
  });
});

gruppe('Systemzeilen der Anrufe', () => {
  it('sagen dem Anrufer „nicht angenommen“ und dem Angerufenen „verpasst“', () => {
    expect(describe('anruf', 'Anna', ['Du'], null, 'Verpasster Anruf')).toBe('Verpasster Anruf');
    expect(describe('anruf', 'Du', ['Bodo'], null, 'Verpasster Anruf')).toBe(
      'Anruf nicht angenommen',
    );
    expect(describe('anruf', 'Du', ['Bodo'], null, 'Verpasster Videoanruf')).toBe(
      'Videoanruf nicht angenommen',
    );
    expect(describe('anruf', 'Du', ['Bodo'], null, 'Anruf, 3:12')).toBe('Anruf, 3:12');
  });
});

gruppe('Systemzeilen der Ämter', () => {
  it('nennen Amt, Handelnden und Betroffene', () => {
    expect(describe('amt.vergeben', 'Anna', ['Bodo'], null, '💰 Kassenwart')).toBe(
      'Anna hat Bodo das Amt „💰 Kassenwart“ gegeben',
    );
    expect(describe('amt.vergeben', 'Anna', ['Du'], null, '💰 Kassenwart')).toBe(
      'Anna hat dir das Amt „💰 Kassenwart“ gegeben',
    );
    expect(describe('amt.vergeben', 'Du', ['Du'], null, '✍️ Schriftführer')).toBe(
      'Du hast dir das Amt „✍️ Schriftführer“ gegeben',
    );
    expect(describe('amt.entzogen', 'Anna', ['Bodo', 'Cleo'], null, '📦 Inventarwart')).toBe(
      'Anna hat Bodo und Cleo das Amt „📦 Inventarwart“ entzogen',
    );
    expect(describe('amt.abgegeben', 'Bodo', ['Bodo'], null, '📅 Terminverwaltung')).toBe(
      'Bodo hat das Amt „📅 Terminverwaltung“ abgegeben',
    );
    expect(describe('amt.rechte', 'Anna', [], null, '🍺 Thekenwart')).toBe(
      'Anna hat die Rechte des Amts „🍺 Thekenwart“ geändert',
    );
    expect(describe('amt.aufgeloest', 'Anna', ['Du'], null, '🎩 Vorsitz')).toBe(
      'Anna hat das Amt „🎩 Vorsitz“ aufgelöst – Du hast es nicht mehr',
    );
  });
});
