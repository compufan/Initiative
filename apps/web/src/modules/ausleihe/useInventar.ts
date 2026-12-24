import { useCallback, useEffect, useState } from 'react';
import { realtime } from '../../lib/realtime.js';
import { ausleiheApi } from './ausleiheApi.js';
import type { GegenstandDto, GegenstandMitVerlauf } from './typen.js';

/** Das Inventar eines Chats – live: `inventar.updated` lädt nach. */
export function useInventar(conversationId: string | null) {
  const [liste, setListe] = useState<GegenstandDto[]>([]);
  const [laedt, setLaedt] = useState(false);
  const [fehler, setFehler] = useState(false);

  const neuLaden = useCallback(() => {
    if (!conversationId) return;
    setLaedt(true);
    ausleiheApi
      .imChat(conversationId)
      .then(({ items }) => {
        setListe(items);
        setFehler(false);
      })
      .catch(() => setFehler(true))
      .finally(() => setLaedt(false));
  }, [conversationId]);

  useEffect(() => {
    if (!conversationId) return;
    neuLaden();
    return realtime.on('inventar.updated', (p) => {
      if (p.conversationId === conversationId) neuLaden();
    });
  }, [conversationId, neuLaden]);

  useEffect(
    () => (conversationId ? realtime.nachVerbindung(neuLaden) : undefined),
    [conversationId, neuLaden],
  );

  const setzen = useCallback((g: GegenstandDto) => {
    setListe((alt) => [...alt.filter((x) => x.id !== g.id), g]);
  }, []);

  return { liste, laedt, fehler, neuLaden, setzen };
}

/** Ein Gegenstand mit Verlauf – live wie die Liste. `null` heisst gelöscht. */
export function useGegenstand(id: string) {
  const [g, setG] = useState<GegenstandMitVerlauf | null | undefined>(undefined);

  const neuLaden = useCallback(() => {
    ausleiheApi
      .laden(id)
      .then(setG)
      .catch(() => setG(null));
  }, [id]);

  useEffect(() => {
    neuLaden();
    return realtime.on('inventar.updated', (p) => {
      if (p.gegenstandId === id) neuLaden();
    });
  }, [id, neuLaden]);

  useEffect(() => realtime.nachVerbindung(neuLaden), [neuLaden]);

  return { g, neuLaden };
}
