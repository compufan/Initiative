import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { toast } from '../../state/ui.js';
import { sitzungApi, type SitzungDto } from './sitzungApi.js';
import { tr } from '../../lib/sprache.js';

/** Fehlertext für eine gescheiterte Anfrage. */
export function fehlertext(fehler: unknown, sonst: string): string {
  if (fehler instanceof ApiError && fehler.isOffline) return tr('Keine Verbindung');
  if (fehler instanceof Error && fehler.message) return fehler.message;
  return sonst;
}

/**
 * Eine Sitzung, live: Der Rundruf `meeting.updated` sagt nur „neu holen“ –
 * was jemand sieht (Rechte, Unterlagen), hängt am Betrachter.
 */
export function useSitzung(id: string | null) {
  const [sitzung, setSitzung] = useState<SitzungDto | null>(null);
  const [fehlt, setFehlt] = useState(false);
  const [geloescht, setGeloescht] = useState(false);
  const lauf = useRef(0);

  const laden = useCallback(async () => {
    if (!id) return;
    const nummer = ++lauf.current;
    try {
      const neu = await sitzungApi.laden(id);
      if (nummer === lauf.current) {
        setSitzung(neu);
        setFehlt(false);
      }
    } catch (fehler) {
      if (nummer !== lauf.current) return;
      if (fehler instanceof ApiError && fehler.status === 404) setFehlt(true);
      else toast(fehlertext(fehler, tr('Sitzung nicht ladbar')), 'error');
    }
  }, [id]);

  useEffect(() => {
    setSitzung(null);
    void laden();
    if (!id) return undefined;
    const ab1 = realtime.on('meeting.updated', ({ meetingId }) => {
      if (meetingId === id) void laden();
    });
    const ab2 = realtime.on('meeting.deleted', ({ meetingId }) => {
      if (meetingId === id) setGeloescht(true);
    });
    const ab3 = realtime.nachVerbindung(() => void laden());
    return () => {
      ab3();
      ab1();
      ab2();
    };
  }, [id, laden]);

  /** Eine Änderung ausführen; die Antwort ist der neue Stand. */
  const ausfuehren = useCallback(
    async (aktion: () => Promise<SitzungDto>, fehlerSonst = tr('Das hat nicht geklappt')) => {
      try {
        const neu = await aktion();
        lauf.current += 1;
        setSitzung(neu);
        return true;
      } catch (fehler) {
        toast(fehlertext(fehler, fehlerSonst), 'error');
        return false;
      }
    },
    [],
  );

  return { sitzung, fehlt, geloescht, laden, ausfuehren };
}
