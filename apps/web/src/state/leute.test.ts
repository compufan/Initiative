import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const batch = vi.fn();
vi.mock('../lib/api.js', () => ({ api: { users: { batch: (ids: string[]) => batch(ids) } } }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  batch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useLeute', () => {
  it('fragt eine Kennung, die der Server nicht kennt, nicht bei jedem Zeichnen neu', async () => {
    batch.mockResolvedValue({ items: [{ id: 'a', displayName: 'Anna' }] });
    const { useLeute } = await import('./leute.js');
    useLeute.getState().sicherstellen(['a', 'weg']);
    await vi.advanceTimersByTimeAsync(25);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(useLeute.getState().name('a')).toBe('Anna');

    useLeute.getState().sicherstellen(['a', 'weg']);
    await vi.advanceTimersByTimeAsync(25);
    expect(batch).toHaveBeenCalledTimes(1);

    // Nach der Sperre wieder.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    useLeute.getState().sicherstellen(['weg']);
    await vi.advanceTimersByTimeAsync(25);
    expect(batch).toHaveBeenCalledTimes(2);
  });

  it('wartet nach einem Fehler, statt sofort neu zu fragen', async () => {
    batch.mockRejectedValue(new Error('offline'));
    const { useLeute } = await import('./leute.js');
    useLeute.getState().sicherstellen(['a']);
    await vi.advanceTimersByTimeAsync(25);
    useLeute.getState().sicherstellen(['a']);
    await vi.advanceTimersByTimeAsync(25);
    expect(batch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    useLeute.getState().sicherstellen(['a']);
    await vi.advanceTimersByTimeAsync(25);
    expect(batch).toHaveBeenCalledTimes(2);
  });
});
