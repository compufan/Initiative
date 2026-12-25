/**
 * Was der Service Worker mit einer Anruf-Mitteilung macht – rein, ohne
 * Browser. Aufgerufen aus `pushZeigen` (`sw.ts`).
 */
import type { PushPayload } from '@initiative/shared';
import { MUSTER, type KlingelEinstellung } from './klingelEinstellung.js';

export interface KlingelNachweis {
  person: string;
  anruf: string;
  nachweis: string;
}

export interface AnrufMitteilung {
  anrufId: string;
  /** Sie klingelt (und meldet nicht nur „vorbei“ oder „verpasst“). */
  klingelt: boolean;
  nachweis: KlingelNachweis | null;
}

/** `null`: keine Anruf-Mitteilung. Die Kennung steht im `tag` (`anruf:<id>`). */
export function anrufAusPush(payload: PushPayload): AnrufMitteilung | null {
  if (!payload.kind.startsWith('anruf') && !payload.kind.startsWith('gruppenanruf')) return null;
  const anrufId = /^(?:gruppen)?anruf:([\w-]+)$/.exec(payload.tag ?? '')?.[1];
  if (!anrufId) return null;
  const roh = (payload as PushPayload & { klingeln?: Partial<KlingelNachweis> }).klingeln;
  return {
    anrufId,
    klingelt: payload.kind === 'anruf' || payload.kind === 'gruppenanruf',
    nachweis:
      roh?.person && roh.anruf === anrufId && roh.nachweis
        ? { person: roh.person, anruf: anrufId, nachweis: roh.nachweis }
        : null,
  };
}

export type KlingelArt =
  /** Laut, bleibt stehen, mit Knöpfen. */
  | 'klingeln'
  /** Eine gewöhnliche Mitteilung („Gruppenanrufe klingeln“ ist aus). */
  | 'melden'
  /** Nichts zeigen. */
  | 'nichts'
  /** Zeigen und sofort schliessen – Safari verlangt zu jedem Push etwas. */
  | 'still';

export function klingelArt(lage: {
  kind: string;
  /** Abgelehnt, weggewischt oder beendet. */
  vorbei: boolean;
  /** Die App ist zu sehen – dann klingelt sie selbst. */
  appOffen: boolean;
  /** Diese Mitteilung steht schon da (eine Wiederholung). */
  steht: boolean;
  mussZeigen: boolean;
  einstellung: KlingelEinstellung;
}): KlingelArt {
  const nichts = lage.mussZeigen ? 'still' : 'nichts';
  if (lage.vorbei) return nichts;
  if (lage.appOffen) return 'still';
  if (lage.kind === 'gruppenanruf' && !lage.einstellung.gruppen) {
    return lage.steht ? nichts : 'melden';
  }
  return 'klingeln';
}

/** Vibration einer klingelnden Mitteilung. `[0]`: ausdrücklich keine – leer
 *  nähme Android das übliche Muster. */
export function klingelVibration(einstellung: KlingelEinstellung): number[] {
  const muster = MUSTER[einstellung.vibration];
  return muster.length > 0 ? muster : [0];
}
