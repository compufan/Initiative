import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AufgabeDto } from '@initiative/shared';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { useVerbindung } from '../../lib/verbindung.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { aufgabenApi } from './aufgabenApi.js';
import { einsetzen } from './helpers.js';

/** Eine Aufgabe, live: geladen per REST, aktuell gehalten über `aufgabe.updated`. */
export function useAufgabe(id: string | null): {
  aufgabe: AufgabeDto | null;
  laedt: boolean;
  weg: boolean;
  setzen: (a: AufgabeDto) => void;
} {
  const [aufgabe, setAufgabe] = useState<AufgabeDto | null>(null);
  const [laedt, setLaedt] = useState(Boolean(id));
  const [weg, setWeg] = useState(false);
  // Eine offline gemachte Änderung wurde abgelehnt: den Serverstand neu holen.
  const abgelehnt = useVerbindung((s) => s.abgelehnt);
  const [runde, setRunde] = useState(0);
  useEffect(() => realtime.nachVerbindung(() => setRunde((r) => r + 1)), []);

  useEffect(() => {
    if (!id) return undefined;
    let abgebrochen = false;
    setLaedt(true);
    aufgabenApi
      .laden(id)
      .then((a) => {
        if (!abgebrochen) setAufgabe(a);
      })
      .catch((fehler: unknown) => {
        if (!abgebrochen && fehler instanceof ApiError && fehler.status === 404) setWeg(true);
      })
      .finally(() => {
        if (!abgebrochen) setLaedt(false);
      });
    const aus1 = realtime.on('aufgabe.updated', ({ aufgabe: neu }) => {
      if (neu.id === id) setAufgabe(neu);
    });
    const aus2 = realtime.on('aufgabe.deleted', ({ aufgabeId }) => {
      if (aufgabeId === id) setWeg(true);
    });
    return () => {
      abgebrochen = true;
      aus1();
      aus2();
    };
  }, [id, abgelehnt, runde]);

  return { aufgabe, laedt, weg, setzen: setAufgabe };
}

/**
 * Eine Liste von Aufgaben, live. `passt` entscheidet, ob eine geänderte
 * Aufgabe hineingehört (Chat, Termin, „meine“).
 */
export function useAufgabenListe(
  laden: (() => Promise<{ items: AufgabeDto[] }>) | null,
  passt: (a: AufgabeDto) => boolean,
): {
  liste: AufgabeDto[];
  laedt: boolean;
  fehler: boolean;
  neuLaden: () => void;
  setzen: (a: AufgabeDto) => void;
} {
  const [liste, setListe] = useState<AufgabeDto[]>([]);
  const [laedt, setLaedt] = useState(true);
  const [fehler, setFehler] = useState(false);
  const [runde, setRunde] = useState(0);
  const abgelehnt = useVerbindung((s) => s.abgelehnt);
  useEffect(() => realtime.nachVerbindung(() => setRunde((r) => r + 1)), []);

  useEffect(() => {
    if (!laden) return undefined;
    let abgebrochen = false;
    setLaedt(true);
    laden()
      .then(({ items }) => {
        if (!abgebrochen) {
          setListe(items);
          setFehler(false);
        }
      })
      .catch(() => {
        if (!abgebrochen) setFehler(true);
      })
      .finally(() => {
        if (!abgebrochen) setLaedt(false);
      });
    return () => {
      abgebrochen = true;
    };
  }, [laden, runde, abgelehnt]);

  const setzen = useCallback(
    (a: AufgabeDto) =>
      setListe((alt) => (passt(a) ? einsetzen(alt, a) : alt.filter((x) => x.id !== a.id))),
    [passt],
  );

  useEffect(() => {
    const aus1 = realtime.on('aufgabe.updated', ({ aufgabe }) => setzen(aufgabe));
    const aus2 = realtime.on('aufgabe.deleted', ({ aufgabeId }) =>
      setListe((alt) => alt.filter((a) => a.id !== aufgabeId)),
    );
    return () => {
      aus1();
      aus2();
    };
  }, [setzen]);

  return { liste, laedt, fehler, neuLaden: () => setRunde((r) => r + 1), setzen };
}

/** Bin ich Admin (oder Besitzer) in diesem Chat? */
export function useIchAdmin(conversationId: string): boolean {
  const myId = useMyId();
  const conversations = useChat((state) => state.conversations);
  return useMemo(() => {
    const chat = conversations.find((c) => c.id === conversationId);
    const ich = chat?.members.find((m) => m.userId === myId);
    return ich ? ich.role !== 'member' : false;
  }, [conversations, conversationId, myId]);
}
