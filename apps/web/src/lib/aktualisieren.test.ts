import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `neueFassungAnwenden` muss auch dann neu laden, wenn der Browser das
 * Steuerer-Ereignis nie schickt (iOS) – sonst tut „Aktualisieren“ nichts.
 */
describe('neueFassungAnwenden', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function aufbau() {
    vi.useFakeTimers();
    const horcher: Record<string, () => void> = {};
    const wartend = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: (art: string, f: () => void) => (horcher[`w:${art}`] = f),
    };
    vi.stubGlobal('navigator', {
      serviceWorker: {
        addEventListener: (art: string, f: () => void) => (horcher[`n:${art}`] = f),
      },
    });
    vi.stubGlobal('window', { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
    const modul = await import('./aktualisieren.js');
    const active = { postMessage: vi.fn() };
    const anmeldung = { waiting: wartend as unknown, active };
    modul.anmeldungMerken(anmeldung as unknown as ServiceWorkerRegistration);
    const neuLaden = vi.fn();
    return { modul, wartend, horcher, neuLaden, anmeldung };
  }

  it('lädt nach der Frist neu, auch ohne controllerchange (iOS)', async () => {
    const { modul, wartend, neuLaden, anmeldung } = await aufbau();
    modul.neueFassungAnwenden(2500, neuLaden);
    anmeldung.waiting = null;
    expect(wartend.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(neuLaden).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2500);
    expect(neuLaden).toHaveBeenCalledTimes(1);
  });

  it('wartet, solange der alte Arbeiter beschäftigt ist – aber nicht ewig', async () => {
    const { modul, wartend, neuLaden, anmeldung } = await aufbau();
    modul.neueFassungAnwenden(2500, neuLaden);
    vi.advanceTimersByTime(4000);
    expect(neuLaden).not.toHaveBeenCalled();
    expect(wartend.postMessage.mock.calls.length).toBeGreaterThan(1);
    // Der alte soll laufende Abrufe abbrechen.
    expect(anmeldung.active.postMessage).toHaveBeenCalledWith({ type: 'LOSLASSEN' });
    anmeldung.waiting = null;
    vi.advanceTimersByTime(500);
    expect(neuLaden).toHaveBeenCalledTimes(1);

    const zweiter = await aufbau();
    zweiter.modul.neueFassungAnwenden(2500, zweiter.neuLaden);
    vi.advanceTimersByTime(10_500);
    expect(zweiter.neuLaden).toHaveBeenCalledTimes(1);
  });

  it('lädt sofort beim Steuererwechsel – und nur einmal', async () => {
    const { modul, horcher, neuLaden } = await aufbau();
    modul.neueFassungAnwenden(2500, neuLaden);
    horcher['n:controllerchange']!();
    vi.advanceTimersByTime(5000);
    expect(neuLaden).toHaveBeenCalledTimes(1);
  });

  it('lädt ohne wartenden Arbeiter sofort neu', async () => {
    const { modul, neuLaden } = await aufbau();
    modul.anmeldungMerken({ waiting: null } as unknown as ServiceWorkerRegistration);
    modul.neueFassungAnwenden(2500, neuLaden);
    expect(neuLaden).toHaveBeenCalledTimes(1);
  });

  /** Schale auf dem Server und Startdatei dieser Seite. */
  function schale(server: string, hier: string) {
    vi.stubGlobal('fetch', async () => new Response(`<script src="${server}"></script>`));
    vi.stubGlobal('document', { querySelectorAll: () => [{ getAttribute: () => hier }] });
  }

  it('fragt nicht, wenn die Seite schon neu ist – nur der Arbeiter wechselt', async () => {
    const { modul, wartend } = await aufbau();
    schale('/assets/index-neu.js', '/assets/index-neu.js');
    const fragen = vi.fn();
    await modul.neueFassungMelden(fragen);
    expect(fragen).toHaveBeenCalledWith(null);
    expect(wartend.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('fragt, wenn die Seite älter ist oder der Server nicht antwortet', async () => {
    const { modul, wartend } = await aufbau();
    schale('/assets/index-neu.js', '/assets/index-alt.js');
    const fragen = vi.fn();
    await modul.neueFassungMelden(fragen);
    expect(fragen).toHaveBeenCalledWith(expect.any(Function));
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    expect(await modul.seiteIstAktuell()).toBe(false);
    expect(wartend.postMessage).not.toHaveBeenCalled();
  });
});
