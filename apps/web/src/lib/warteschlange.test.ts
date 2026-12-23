import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Warteschlange für offline geänderte Kleinigkeiten (lib/warteschlange.ts). */

const meta = new Map<string, unknown>();
const requestMock = vi.fn();

class MockApiError extends Error {
  constructor(
    readonly status: number,
    message = 'fehler',
  ) {
    super(message);
  }
  get isOffline() {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

vi.mock('./api.js', () => ({
  ApiError: MockApiError,
  request: (...args: unknown[]) => requestMock(...args),
}));
vi.mock('./db.js', () => ({
  readMeta: async (k: string) => structuredClone(meta.get(k) ?? null),
  metaAendern: async (k: string, f: (alt: unknown) => unknown) => {
    const neu = f(structuredClone(meta.get(k) ?? null));
    if (neu === null) meta.delete(k);
    else meta.set(k, structuredClone(neu));
    return neu;
  },
  writeMeta: vi.fn(),
  metaSchluessel: vi.fn(async () => []),
  metaLoeschen: vi.fn(),
}));

const ws = await import('./warteschlange.js');
const { vorratKonto } = await import('./lesevorrat.js');
const { useVerbindung } = await import('./verbindung.js');

const haken = (erledigt: boolean) => ({
  schluessel: 'aufgabe:1:erledigt',
  art: 'aufgabe',
  methode: 'POST' as const,
  pfad: `/aufgaben/1/${erledigt ? 'erledigt' : 'oeffnen'}`,
  bezeichnung: 'Abhaken',
});

beforeEach(() => {
  meta.clear();
  requestMock.mockReset();
  vorratKonto('ich');
  useVerbindung.setState({ wartend: 0, abgelehnt: 0 });
});

describe('Listenlogik', () => {
  it('ersetzt die frühere Absicht für dasselbe Ding und behält andere', () => {
    const basis = {
      konto: 'k',
      art: 'a',
      methode: 'POST' as const,
      bezeichnung: null,
      angelegt: 0,
    };
    let liste = ws.einreihen([], { ...basis, id: '1', schluessel: 'x', pfad: '/x/an' });
    liste = ws.einreihen(liste, { ...basis, id: '2', schluessel: 'y', pfad: '/y' });
    liste = ws.einreihen(liste, { ...basis, id: '3', schluessel: 'x', pfad: '/x/aus' });
    expect(liste.map((a) => a.id)).toEqual(['2', '3']);
    // Entfernen trifft nur genau diese Kennung – die neuere Absicht bleibt.
    expect(ws.entfernen(liste, '1').map((a) => a.id)).toEqual(['2', '3']);
  });

  it('mischt Einstellungen wie der Server (bis in die dritte Ebene)', () => {
    const alt = { settings: { notifications: { a: true }, modules: { figur: { x: 1, y: 2 } } } };
    const neu = { settings: { notifications: { b: false }, modules: { figur: { x: 5 } } } };
    expect(ws.tiefMischen(alt, neu)).toEqual({
      settings: { notifications: { a: true, b: false }, modules: { figur: { x: 5 } } },
    });
  });

  it('wartet bei Netz- und Serverfehlern, verwirft bei Ablehnung', () => {
    expect(ws.fehlerFolge(new MockApiError(0))).toBe('warten');
    expect(ws.fehlerFolge(new MockApiError(503))).toBe('warten');
    expect(ws.fehlerFolge(new MockApiError(500))).toBe('warten');
    expect(ws.fehlerFolge(new MockApiError(401))).toBe('warten');
    expect(ws.fehlerFolge(new MockApiError(409))).toBe('verwerfen');
  });
});

describe('Senden und Nachspielen', () => {
  it('reiht offline ein, gibt den optimistischen Stand zurück und spielt genau einmal nach', async () => {
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    const ergebnis = await ws.sofortOderSpaeter(haken(true), { optimistisch: true });
    expect(ergebnis).toEqual({ optimistisch: true });
    expect(useVerbindung.getState().wartend).toBe(1);

    // Zweimal gleichzeitig angestossen (online + Rückkehr): ein Durchlauf.
    requestMock.mockResolvedValue({ id: '1' });
    await Promise.all([ws.abarbeiten(), ws.abarbeiten()]);
    expect(requestMock).toHaveBeenCalledTimes(2);
    const [, pfad, optionen] = requestMock.mock.calls[1] as [
      string,
      string,
      { kopfzeilen: Record<string, string> },
    ];
    expect(pfad).toBe('/aufgaben/1/erledigt');
    expect(optionen.kopfzeilen['x-client-id']).toBeTruthy();
    expect(meta.get('warteschlange')).toBeUndefined();
    expect(useVerbindung.getState().wartend).toBe(0);
  });

  it('entfernt erst nach der Antwort: Abbruch dazwischen heisst noch einmal senden', async () => {
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    await ws.sofortOderSpaeter(haken(true), null);
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    await ws.abarbeiten();
    expect((meta.get('warteschlange') as unknown[]).length).toBe(1);
    requestMock.mockResolvedValueOnce({});
    await ws.abarbeiten();
    expect(meta.get('warteschlange')).toBeUndefined();
  });

  it('hält die Reihenfolge je Ding: Wartet etwas, geht Neues nicht vorbei', async () => {
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    await ws.sofortOderSpaeter(haken(true), null);
    // Noch offline: die Gegenabsicht wird NICHT direkt gesendet, sondern ersetzt.
    await ws.sofortOderSpaeter(haken(false), null);
    const liste = meta.get('warteschlange') as { pfad: string }[];
    expect(liste.map((a) => a.pfad)).toEqual(['/aufgaben/1/oeffnen']);
  });

  it('rollt bei Ablehnung zurück und sagt es', async () => {
    const hinweis = vi.fn();
    const abgelehnt = vi.fn();
    ws.hinweisSetzen(hinweis);
    ws.beiNachspielen('aufgabe', { abgelehnt });
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    await ws.sofortOderSpaeter(haken(true), null);
    requestMock.mockRejectedValueOnce(
      new MockApiError(409, 'Die Aufgabe wurde inzwischen geändert'),
    );
    await ws.abarbeiten();
    expect(abgelehnt).toHaveBeenCalledTimes(1);
    expect(useVerbindung.getState().abgelehnt).toBe(1);
    expect(hinweis).toHaveBeenLastCalledWith(expect.stringContaining('Stand des Servers'), 'error');
    expect(meta.get('warteschlange')).toBeUndefined();
  });

  it('sendet nie Einträge eines anderen Kontos', async () => {
    requestMock.mockRejectedValueOnce(new MockApiError(0));
    await ws.sofortOderSpaeter(haken(true), null);
    vorratKonto('jemand-anderes');
    requestMock.mockReset();
    await ws.abarbeiten();
    expect(requestMock).not.toHaveBeenCalled();
  });
});
