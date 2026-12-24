/**
 * Der Hintergrund eines Chats – was gilt, wie er aussieht, was zum Server geht.
 *
 * Für alle im Chat gleich (Server: `services::chat_hintergrund`, Migration
 * 0111). Drei Zustände: Standard (das Hintergrundbild aus der Verwaltung,
 * also nichts am Chat), eine Vorlage oder ein eigenes Bild. Rein, damit es
 * ohne DOM prüfbar ist.
 */
import {
  HINTERGRUND_SCHLEIER_MAX,
  type ConversationDto,
  type Hintergrund,
} from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

export const HINTERGRUND_NAMEN: Record<Hintergrund, string> = {
  sand: tr('Sand'),
  salbei: tr('Salbei'),
  himmel: tr('Himmel'),
  flieder: tr('Flieder'),
  nacht: tr('Nacht'),
  punkte: tr('Punkte'),
  wellen: tr('Wellen'),
  karo: tr('Karo'),
};

/**
 * Der Zuschnitt für ein eigenes Bild: Hochformat wie ein Telefon. Auf einem
 * breiten Schirm schneidet `background-size: cover` oben und unten ab – das
 * Motiv in der Mitte bleibt.
 */
export const HOCHFORMAT = 9 / 16;

/**
 * Ein Hauch Schleier liegt immer über einem Bild.
 *
 * Die Blasen tragen ihre eigene, deckende Farbe – deren Text bleibt lesbar,
 * gleich was darunter liegt. Was frei auf dem Bild steht (Absendername,
 * Trennlinien), braucht etwas Ruhe darunter; zehn Prozent sieht man am Bild
 * kaum, an einem grellen Foto aber sehr wohl.
 */
export const SCHLEIER_MIN = 10;
export const SCHLEIER_START = 25;

export type HintergrundWahl =
  | { art: 'standard' }
  | { art: 'vorlage'; name: Hintergrund }
  | { art: 'bild'; anhangId: string; abdunkeln: number };

type MitHintergrund = Pick<ConversationDto, 'hintergrund' | 'hintergrundBild'>;

/** Was gerade gilt. */
export function aktuelleWahl(chat: MitHintergrund | null | undefined): HintergrundWahl {
  if (chat?.hintergrundBild) {
    return {
      art: 'bild',
      anhangId: chat.hintergrundBild.anhangId,
      abdunkeln: chat.hintergrundBild.abdunkeln,
    };
  }
  if (chat?.hintergrund) return { art: 'vorlage', name: chat.hintergrund };
  return { art: 'standard' };
}

/** Der Rumpf für `PATCH /conversations/{id}`. */
export function hintergrundPatch(wahl: HintergrundWahl): Record<string, unknown> {
  switch (wahl.art) {
    case 'standard':
      return { hintergrund: null };
    case 'vorlage':
      return { hintergrund: wahl.name };
    case 'bild':
      return {
        hintergrundBild: { anhangId: wahl.anhangId, abdunkeln: schleier(wahl.abdunkeln) },
      };
  }
}

/** Der Schleier in Prozent – nie unter `SCHLEIER_MIN`, nie über das Höchste. */
export function schleier(abdunkeln: number): number {
  const wert = Number.isFinite(abdunkeln) ? Math.round(abdunkeln) : SCHLEIER_START;
  return Math.min(HINTERGRUND_SCHLEIER_MAX, Math.max(SCHLEIER_MIN, wert));
}

/** Die CSS-Variablen für ein Bild (siehe `chatHintergrund.css`). */
export function bildStil(adresse: string, abdunkeln: number): Record<string, string> {
  return {
    // Wie `--marke-bild` (lib/instanz.ts): als JSON-Zeichenkette, damit eine
    // Klammer oder ein Anführungszeichen in der Adresse nichts aufbricht.
    '--hg-bild': `url(${JSON.stringify(adresse)})`,
    '--hg-schleier': `${schleier(abdunkeln)}%`,
  };
}

export interface HintergrundAnzeige {
  /** Klassen für `.msg-body`, mit führendem Leerzeichen (oder leer). */
  klasse: string;
  stil?: Record<string, string>;
}

/**
 * Wie der Verlauf aussieht. Ohne Vorlage und Bild: nichts – dann scheint das
 * Bild aus der Verwaltung (`--marke-bild` am Rumpf) durch.
 *
 * `adresse` macht aus der Adresse des Servers eine ladbare (API auf anderem
 * Host).
 */
export function hintergrundAnzeige(
  chat: MitHintergrund | null | undefined,
  adresse: (url: string) => string,
): HintergrundAnzeige {
  if (chat?.hintergrundBild) {
    return {
      klasse: ' hat-hintergrundbild',
      stil: bildStil(adresse(chat.hintergrundBild.url), chat.hintergrundBild.abdunkeln),
    };
  }
  if (chat?.hintergrund) return { klasse: ` hg-${chat.hintergrund} hat-hintergrund` };
  return { klasse: '' };
}

/** Kurz in Worten, was gilt – für die Zeile in der Chat-Info. */
export function hintergrundBeschreibung(chat: MitHintergrund | null | undefined): string {
  const wahl = aktuelleWahl(chat);
  if (wahl.art === 'bild') return tr('Eigenes Bild');
  if (wahl.art === 'vorlage') return HINTERGRUND_NAMEN[wahl.name];
  return tr('Standard (aus der Verwaltung)');
}
