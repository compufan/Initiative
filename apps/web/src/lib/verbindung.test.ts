import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeSetzen, useVerbindung, verbindungMelden } from './verbindung.js';

describe('Server erreichbar?', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useVerbindung.setState({ serverWeg: false, netzWeg: false });
  });
  afterEach(() => vi.useRealTimers());

  it('eine misslungene Anfrage allein ist kein Ausfall', async () => {
    probeSetzen(() => Promise.resolve(true));
    verbindungMelden(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(useVerbindung.getState().serverWeg).toBe(false);
  });

  it('bricht auch die erste Probe ab, zählt die zweite', async () => {
    let n = 0;
    probeSetzen(() => (n++ === 0 ? Promise.reject(new Error('Netz')) : Promise.resolve(true)));
    verbindungMelden(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(n).toBe(2);
    expect(useVerbindung.getState().serverWeg).toBe(false);
  });

  it('meldet den Ausfall und nimmt ihn von selbst zurück', async () => {
    let da = false;
    probeSetzen(() => Promise.resolve(da));
    verbindungMelden(false);
    verbindungMelden(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useVerbindung.getState().serverWeg).toBe(true);
    da = true;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(useVerbindung.getState().serverWeg).toBe(false);
  });
});
