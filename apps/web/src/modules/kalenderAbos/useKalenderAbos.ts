import { useCallback, useEffect, useRef, useState } from 'react';
import { realtime } from '../../lib/realtime.js';
import {
  kalenderAboApi,
  type AboDto,
  type AboListeDto,
  type AboTerminDto,
} from './kalenderAboApi.js';

/*
 * Neu laden bei `kalenderabos.updated` (Abruf, neues oder gelöschtes Abo) –
 * und nach eigenen Änderungen (ausblenden, erinnern), die der Server nicht
 * an alle meldet.
 */
const lokal = new Set<() => void>();

export function aboGeaendert() {
  for (const f of lokal) f();
}

function beiAenderung(f: () => void, chat?: string | null): () => void {
  lokal.add(f);
  const weg = realtime.on('kalenderabos.updated', (p) => {
    if (chat === undefined || p.conversationId === chat) f();
  });
  const verbunden = realtime.nachVerbindung(f);
  return () => {
    verbunden();
    lokal.delete(f);
    weg();
  };
}

/** Die abonnierten Termine meiner Gruppen im Zeitraum (ohne ausgeblendete). */
export function useAboTermine(von: Date, bis: Date) {
  const vonIso = von.toISOString();
  const bisIso = bis.toISOString();
  const [termine, setTermine] = useState<AboTerminDto[]>([]);
  const anfrage = useRef(0);

  const neuLaden = useCallback(() => {
    const nummer = ++anfrage.current;
    kalenderAboApi
      .termine(new Date(vonIso), new Date(bisIso))
      .then(({ items }) => {
        if (nummer === anfrage.current) setTermine(items);
      })
      .catch(() => {
        // Ohne Abos (oder offline) bleibt der Kalender, wie er ist.
      });
  }, [vonIso, bisIso]);

  useEffect(() => {
    neuLaden();
    return beiAenderung(neuLaden);
  }, [neuLaden]);

  return { termine, neuLaden };
}

/** Alle Ebenen meiner Gruppen – auch ausgeblendete, zum Wiedereinblenden. */
export function useAboEbenen() {
  const [ebenen, setEbenen] = useState<AboDto[]>([]);

  const neuLaden = useCallback(() => {
    kalenderAboApi
      .alle()
      .then(({ items }) => setEbenen(items))
      .catch(() => {});
  }, []);

  useEffect(() => {
    neuLaden();
    return beiAenderung(neuLaden);
  }, [neuLaden]);

  return { ebenen, neuLaden };
}

/** Die Abos eines Gruppenchats – ohne Chat meine persönlichen. */
export function useAbosImChat(chat: string | null, aktiv = true) {
  const [liste, setListe] = useState<AboListeDto | null>(null);

  const neuLaden = useCallback(() => {
    kalenderAboApi
      .liste(chat)
      .then(setListe)
      .catch(() => setListe(null));
  }, [chat]);

  useEffect(() => {
    if (!aktiv) return;
    neuLaden();
    return beiAenderung(neuLaden, chat);
  }, [aktiv, chat, neuLaden]);

  return { liste, neuLaden };
}

/** Für mich aus- oder einblenden – danach laden alle Ansichten neu. */
export async function ebeneUmschalten(abo: Pick<AboDto, 'id'>, ausgeblendet: boolean) {
  await kalenderAboApi.ausblenden(abo.id, ausgeblendet);
  aboGeaendert();
}
