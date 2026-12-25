/**
 * „Wo steckt der Treffer?“ – die Fundstellen einer Datei, die man aus der
 * Suche nach Inhalt heraus öffnet (`/dateien/{id}/fundstellen`). Bei
 * verschlüsselten Dateien rechnet das Gerät sie selbst
 * (`lib/geheimIndex/suche.ts`).
 */
import { useEffect, useRef, useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

/** Links, oben, Breite, Höhe – als Anteile des Bildes. */
export type Kasten = [number, number, number, number];

export interface Stelle {
  /** `seite` (von/bis: Seiten), sonst Millisekunden. */
  art: 'seite' | 'ton' | 'bild' | 'person';
  von: number;
  bis: number;
  /** Treffer stehen zwischen U+0002 und U+0003. */
  zitat: string | null;
  sinngemaess: boolean;
}

export interface Fundstellen {
  kasten: Kasten | null;
  ganz: boolean;
  /** Der Server kann noch einmal genauer hinsehen. */
  genauer: boolean;
  rahmen: { kasten: Kasten; name: string | null }[];
  stellen: Stelle[];
}

/** Wonach gesucht wurde, als die Datei gefunden wurde. */
export interface FundFrage {
  q: string;
  wurzelId: string;
  verschluesselt: boolean;
  /** Mein Urteil von früher. */
  passt?: boolean;
}

export const AN = '\u0002';
export const AUS = '\u0003';

/** Ein Zitat in Stücke: abwechselnd gewöhnlich und Treffer. */
export function markiert(zitat: string): { text: string; treffer: boolean }[] {
  return zitat
    .split(AN)
    .flatMap((teil, i) => {
      if (i === 0) return [{ text: teil, treffer: false }];
      const [wort, ...rest] = teil.split(AUS);
      return [
        { text: wort!, treffer: true },
        { text: rest.join(AUS), treffer: false },
      ];
    })
    .filter((t) => t.text !== '');
}

/** Die markierten Wörter eines Zitats, klein geschrieben. */
export function trefferWoerter(zitat: string | null): string[] {
  const worte = markiert(zitat ?? '').filter((t) => t.treffer);
  return [...new Set(worte.flatMap((t) => t.text.toLowerCase().split(/[^\p{L}\p{N}]+/u)))].filter(
    (w) => w.length > 1,
  );
}

const pfad = (id: string) => `/dateien/${encodeURIComponent(id)}/fundstellen`;

async function holen(datei: AttachmentDto, frage: FundFrage): Promise<Fundstellen> {
  if (frage.verschluesselt) {
    const { geheimStellen } = await import('../../lib/geheimIndex/suche.js');
    return geheimStellen(frage.wurzelId, frage.q);
  }
  return request<Fundstellen>('GET', pfad(datei.id), { query: { q: frage.q } });
}

const genauHolen = (datei: AttachmentDto, frage: FundFrage, ms?: number) =>
  request<Fundstellen>('GET', pfad(datei.id), {
    query: { q: frage.q, genau: 'true', ms },
    timeoutMs: 60_000,
  });

/** „Passt“ (true), „Passt nicht“ (false) oder zurücknehmen (null). */
export const urteilen = (id: string, q: string, passt: boolean | null) =>
  request<void>('PUT', `/dateien/${encodeURIComponent(id)}/urteil`, { body: { q, passt } });

/** Was bei diesen Wörtern ausgeblendet ist, wieder zeigen. */
export const ausgeblendeteZeigen = (q: string) =>
  request<void>('DELETE', '/dateien/suche/urteile', { query: { q } });

export interface Fund {
  stand: Fundstellen | null;
  /** Der Server sieht sich das Bild gerade noch einmal an. */
  sucht: boolean;
  /** Videos: das Bild, um das es gerade geht, und wo darin. */
  bild: { ms: number; kasten: Kasten | null } | null;
  bildZeigen: (ms: number) => void;
}

/** Wer nur vorbeiblättert, löst noch keine Rechnung auf dem Server aus. */
const RUHE_MS = 500;

export function useFund(
  datei: AttachmentDto | undefined,
  frage: FundFrage | undefined,
  startMs: number | undefined,
): Fund {
  const [stand, setStand] = useState<Fundstellen | null>(null);
  const [sucht, setSucht] = useState(false);
  const [bild, setBild] = useState<Fund['bild']>(null);
  const lauf = useRef(0);
  const id = datei?.id;
  const q = frage?.q;

  const genauer = async (nummer: number, ms?: number): Promise<Fundstellen | null> => {
    if (!datei || !frage) return null;
    setSucht(true);
    // Klappt es nicht, bleibt die grobe Stelle stehen.
    const g = await genauHolen(datei, frage, ms).catch(() => null);
    if (nummer !== lauf.current) return null;
    setSucht(false);
    return g;
  };

  const bildZeigen = (ms: number) => {
    const nummer = ++lauf.current;
    setBild({ ms, kasten: null });
    if (!frage?.verschluesselt) {
      void genauer(nummer, ms).then((g) => g && setBild({ ms, kasten: g.kasten }));
    }
  };

  useEffect(() => {
    const nummer = ++lauf.current;
    setStand(null);
    setBild(null);
    setSucht(false);
    if (!datei || !frage) return undefined;
    const t = setTimeout(() => {
      void holen(datei, frage)
        .catch(() => null)
        .then(async (grob) => {
          if (nummer !== lauf.current || !grob) return;
          setStand(grob);
          if (!grob.genauer) return;
          if (datei.kind === 'video') {
            const erste = grob.stellen.find((s) => s.art === 'bild' && s.von === startMs);
            if (erste) bildZeigen(erste.von);
            return;
          }
          const g = await genauer(nummer);
          if (!g) return;
          setStand({
            ...grob,
            kasten: g.ganz ? null : (g.kasten ?? grob.kasten),
            ganz: g.ganz || (grob.ganz && !g.kasten),
            rahmen: [...grob.rahmen, ...g.rahmen],
          });
        });
    }, RUHE_MS);
    return () => {
      clearTimeout(t);
      lauf.current += 1;
    };
    // Neu nur bei anderer Datei oder anderer Suche.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, q]);

  return { stand, sucht, bild, bildZeigen };
}
