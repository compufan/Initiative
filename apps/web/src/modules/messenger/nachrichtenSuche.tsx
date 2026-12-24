import { useEffect, useRef, useState } from 'react';
import {
  suchAnfrage,
  trefferStellen,
  type MessageDto,
  type SuchArt,
  type SuchSortierung,
} from '@initiative/shared';
import { api } from '../../lib/api.js';
import { tr } from '../../lib/sprache.js';

/**
 * Gemeinsame Bausteine der Nachrichtensuche (Chatliste und Suche im Chat):
 * Filterleiste, Zeitraum und das Laden mit Verzögerung, Weiterblättern und
 * Schutz vor veralteten Antworten.
 */

export const SUCH_ARTEN: { art: SuchArt | null; label: string }[] = [
  { art: null, label: tr('Alle') },
  { art: 'text', label: tr('Text') },
  { art: 'medien', label: tr('Medien') },
  { art: 'links', label: tr('Links') },
  { art: 'dateien', label: tr('Dateien') },
  { art: 'audio', label: tr('Sprache') },
];

export const SORTIERUNGEN: { wert: SuchSortierung; label: string }[] = [
  { wert: 'relevanz', label: tr('Relevanz') },
  { wert: 'neu', label: tr('Neueste zuerst') },
  { wert: 'alt', label: tr('Älteste zuerst') },
];

export type Zeitraum = 'immer' | 'woche' | 'monat' | 'jahr' | 'eigen';

export const ZEITRAEUME: { wert: Zeitraum; label: string }[] = [
  { wert: 'immer', label: tr('Jederzeit') },
  { wert: 'woche', label: tr('Letzte 7 Tage') },
  { wert: 'monat', label: tr('Letzte 30 Tage') },
  { wert: 'jahr', label: tr('Letztes Jahr') },
  { wert: 'eigen', label: tr('Zeitraum wählen …') },
];

export interface ZeitraumWahl {
  art: Zeitraum;
  /** `JJJJ-MM-TT` für „eigen“, sonst leer. */
  von: string;
  bis: string;
}

export const JEDERZEIT: ZeitraumWahl = { art: 'immer', von: '', bis: '' };

/** Die Grenzen als ISO-Zeitpunkte; `bis` schliesst den gewählten Tag ein. */
export function zeitraumGrenzen(
  wahl: ZeitraumWahl,
  jetzt: Date = new Date(),
): { von?: string; bis?: string } {
  const tage = { woche: 7, monat: 30, jahr: 365 } as const;
  if (wahl.art === 'immer') return {};
  if (wahl.art !== 'eigen') {
    return { von: new Date(jetzt.getTime() - tage[wahl.art] * 86_400_000).toISOString() };
  }
  const tag = (text: string, plus: number) => {
    const [j, m, t] = text.split('-').map(Number);
    if (!j || !m || !t) return undefined;
    return new Date(j, m - 1, t + plus).toISOString();
  };
  return {
    von: wahl.von ? tag(wahl.von, 0) : undefined,
    bis: wahl.bis ? tag(wahl.bis, 1) : undefined,
  };
}

/**
 * Ein Ausschnitt um den ersten Treffer – damit „geh“ in einem langen Text
 * nicht hinter der Kürzung verschwindet.
 */
export function auszug(text: string, begriff: string, laenge = 90): string {
  const stellen = trefferStellen(text, suchAnfrage(begriff));
  if (text.length <= laenge || stellen.length === 0 || stellen[0][0] < laenge / 2) {
    return text.length > laenge ? `${text.slice(0, laenge)} …` : text;
  }
  const anfang = Math.max(0, stellen[0][0] - 30);
  const rest = text.slice(anfang, anfang + laenge);
  return `… ${rest}${anfang + laenge < text.length ? ' …' : ''}`;
}

export interface SuchParameter {
  begriff: string;
  conversationId?: string;
  art: SuchArt | null;
  senderId?: string;
  sortierung: SuchSortierung;
  zeitraum: ZeitraumWahl;
  limit?: number;
}

/** Ob überhaupt gesucht wird: Begriff ab 2 Zeichen oder ein Filter. */
export function suchtUeberhaupt(p: SuchParameter): boolean {
  return (
    suchAnfrage(p.begriff).length > 0 ||
    Boolean(p.art) ||
    Boolean(p.senderId) ||
    p.zeitraum.art !== 'immer'
  );
}

/**
 * Lädt Treffer mit 300 ms Verzögerung nach der letzten Eingabe. Jede neue
 * Anfrage macht ältere ungültig – eine langsame Antwort zum vorigen Begriff
 * überschreibt nie die zum neuen. `mehr()` blättert mit dem Cursor des
 * Servers weiter (für jede Sortierung).
 */
export function useNachrichtenSuche(p: SuchParameter, aktiv = true) {
  const [treffer, setTreffer] = useState<MessageDto[]>([]);
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState(false);
  const [weiter, setWeiter] = useState<string | null>(null);
  const anfrage = useRef(0);
  const schluessel = JSON.stringify([
    p.begriff.trim(),
    p.conversationId,
    p.art,
    p.senderId,
    p.sortierung,
    p.zeitraum,
    p.limit,
  ]);

  function laden(cursor: string | null) {
    const nummer = ++anfrage.current;
    setLaeuft(true);
    setFehler(false);
    return api.messages
      .search(p.begriff.trim(), p.conversationId, {
        art: p.art ?? undefined,
        senderId: p.senderId || undefined,
        sortierung: p.sortierung,
        cursor: cursor ?? undefined,
        limit: p.limit ?? 30,
        ...zeitraumGrenzen(p.zeitraum),
      })
      .then(({ items, nextCursor }) => {
        if (nummer !== anfrage.current) return null;
        setTreffer((alt) => (cursor ? [...alt, ...items] : items));
        setWeiter(nextCursor ?? null);
        return items;
      })
      .catch(() => {
        if (nummer !== anfrage.current) return null;
        if (!cursor) setTreffer([]);
        setFehler(true);
        return null;
      })
      .finally(() => {
        if (nummer === anfrage.current) setLaeuft(false);
      });
  }

  const ersteSeite = useRef<((items: MessageDto[]) => void) | null>(null);

  useEffect(() => {
    if (!aktiv || !suchtUeberhaupt(p)) {
      anfrage.current += 1;
      setTreffer([]);
      setWeiter(null);
      setLaeuft(false);
      setFehler(false);
      return undefined;
    }
    setLaeuft(true);
    const wecker = window.setTimeout(() => {
      void laden(null).then((items) => {
        if (items) ersteSeite.current?.(items);
      });
    }, 300);
    return () => window.clearTimeout(wecker);
    // `schluessel` fasst alle Parameter zusammen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schluessel, aktiv]);

  return {
    treffer,
    laeuft,
    fehler,
    hatMehr: weiter !== null,
    mehr: () => (weiter && !laeuft ? laden(weiter) : Promise.resolve(null)),
    /** Wird mit der ersten Seite jeder neuen Suche aufgerufen. */
    beiErsterSeite: (rueckruf: (items: MessageDto[]) => void) => {
      ersteSeite.current = rueckruf;
    },
  };
}
