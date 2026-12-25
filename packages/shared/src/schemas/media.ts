import { z } from 'zod';
import { ATTACHMENT_KINDS, LIMITS, type AttachmentKind } from '../constants.js';
import { tr } from '../sprache.js';

export interface AttachmentDto {
  id: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  fileName: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Normalised 0..1 peaks for voice messages. */
  waveform: number[] | null;
  /** Tiny inline JPEG/WebP data URL for instant, offline-capable previews. */
  previewDataUrl: string | null;
  /** Relative API URL that redirects to (or streams) the stored object. */
  url: string;
  status: 'pending' | 'ready';
  /**
   * Wie ungern diese Datei auf den grossen, langsamen Speicher wandert.
   *
   * `niedrig` heisst „darf sofort dorthin", `hoch` heisst „erst, wenn es gar
   * nicht anders geht". Die Einstellung hängt an der Datei, nicht am
   * Sammlungseintrag: Es gibt sie nur einmal.
   */
  prioritaet: Prioritaet;
  /**
   * Wo die Bytes gerade liegen. `fern` heisst: auf dem grossen Speicher, das
   * erste Laden dauert einen Moment länger.
   */
  ablage: 'lokal' | 'wandert' | 'fern';
  createdAt: string;
  /** Verweis auf ein fremdes Bild (nicht von der Besitzerin eingestellt). */
  verweis?: boolean;
  /**
   * Die Freigabe fehlt: keine Vorschau, kein Name, keine Datei. Die Blase
   * zeigt nur den Hinweis – siehe `sammlungName`.
   */
  freigabeFehlt?: boolean;
  /** In welcher Sammlung das Bild liegt (für „nur für Mitglieder der Sammlung …“). */
  sammlungName?: string;
  /**
   * Die Besitzerin hat die Freigabe zurückgenommen (in diesem Chat, durch
   * Sperre oder nur für mich). Bei ihr selbst steht das an der Fassung, die
   * sie zurückgezogen hat – das Bild sieht sie weiter.
   */
  zurueckgezogen?: boolean;
  /** Wem die Datei gehört. Fehlt, wo die Freigabe fehlt. */
  besitzerId?: string;
  /**
   * Eine bearbeitete Fassung: die Kennung der Datei, aus der sie entstand.
   * Name und Sichtbarkeit der Ausgangsdatei sagt `/media/{id}/bearbeitung`.
   */
  bearbeitetAus?: string;
  /**
   * Nur in der Sammlung eines Chats, nur an bearbeiteten Fassungen: im Chat
   * geteilt – oder bisher nur bei der Person, die bearbeitet hat.
   */
  imChatGeteilt?: boolean;
  /** Nur in „Bearbeitete Dateien“: die Gruppe (Ausgangsdatei) … */
  bearbeitungGruppe?: string;
  /** … und die Rolle darin. */
  bearbeitungRolle?: 'quelle' | 'version';
}

/** Antwort von `GET /media/{id}/bearbeitung`. */
export interface BearbeitungDto {
  /** Diese Datei ist eine bearbeitete Fassung – von dieser Datei. */
  quelle: {
    sichtbar: boolean;
    anhang?: AttachmentDto;
    /** Die Besitzerin der Ausgangsdatei hat sie gesperrt – nur du siehst diese Fassung. */
    mitgesperrt: boolean;
  } | null;
  /** Bearbeitete Fassungen daraus, die ich sehen darf – älteste zuerst. */
  versionen: {
    anhang: AttachmentDto;
    von: string | null;
    vonName: string | null;
    eigen: boolean;
  }[];
  /** Nur für die Besitzerin: weitere Fassungen, die sie nicht sieht. */
  weitere: number;
  darfBearbeiten: boolean;
  grund?: string;
}

/** Der Hinweis an Stelle eines Bildes, dessen Freigabe fehlt. */
export function freigabeHinweis(
  anhang: Pick<AttachmentDto, 'sammlungName' | 'zurueckgezogen'>,
): string {
  if (anhang.zurueckgezogen) return tr('🔒 Freigabe zurückgezogen');
  return anhang.sammlungName
    ? tr('🔒 Freigabe fehlt – nur für Mitglieder der Sammlung „{sammlungName}“', {
        sammlungName: anhang.sammlungName,
      })
    : tr('🔒 Freigabe fehlt');
}

export const PRIORITAETEN = ['niedrig', 'normal', 'hoch'] as const;
export type Prioritaet = (typeof PRIORITAETEN)[number];

/** Was in der Oberfläche steht – und was es bedeutet. */
export const PRIORITAET_TEXT: Record<Prioritaet, { label: string; hinweis: string }> = {
  niedrig: {
    label: tr('Niedrig'),
    hinweis: tr('Wandert sofort auf den grossen Speicher. Lädt dafür etwas langsamer.'),
  },
  normal: {
    label: tr('Normal'),
    hinweis: tr('Wandert, wenn der Platz knapp wird – ältere und grössere zuerst.'),
  },
  hoch: {
    label: tr('Hoch'),
    hinweis: tr('Bleibt so lange wie möglich schnell erreichbar.'),
  },
};

export const prioritaetSetzenSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  prioritaet: z.enum(PRIORITAETEN),
});
export type PrioritaetSetzenInput = z.infer<typeof prioritaetSetzenSchema>;

export const teilenSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(LIMITS.attachmentsPerMessage),
  conversationId: z.string().uuid(),
  body: z.string().max(2000).optional(),
});
export type TeilenInput = z.infer<typeof teilenSchema>;

export const createUploadSchema = z.object({
  kind: z.enum(ATTACHMENT_KINDS),
  mime: z.string().min(3).max(160),
  size: z.number().int().min(1),
  fileName: z.string().max(256).optional(),
  /** Eine bearbeitete Fassung: aus welcher Datei … */
  bearbeitetAus: z.string().uuid().optional(),
  /** … und in welchem Chat der Editor aufging. */
  bearbeitetIm: z.string().uuid().optional(),
});
export type CreateUploadInput = z.infer<typeof createUploadSchema>;

export interface CreateUploadResult {
  attachmentId: string;
  /**
   * `presigned` → PUT the raw body to `uploadUrl` (Cloudflare R2 / S3).
   * `direct`    → POST multipart/form-data to `uploadUrl` with field `file`.
   */
  strategy: 'presigned' | 'direct';
  uploadUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
}

export const completeUploadSchema = z.object({
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  waveform: z.array(z.number().min(0).max(1)).max(512).optional(),
  previewDataUrl: z.string().startsWith('data:').max(64_000).optional(),
});
export type CompleteUploadInput = z.infer<typeof completeUploadSchema>;

/* ---------- „Wo ist diese Datei?“ (nur für die Besitzerin) ---------- */

/** `alle` – wie die eigene Sammel-Einstellung; `niemand` – nur ich; `liste` – bestimmte nicht. */
export type Weitergabe = 'alle' | 'niemand' | 'liste';

export type DateiOrtArt =
  | 'chat'
  | 'sammlung'
  | 'einzelrecht'
  | 'termin'
  | 'kasse'
  | 'profilbild'
  | 'gruppenbild'
  | 'sticker';

export interface DateiOrt {
  art: DateiOrtArt;
  bezug: string | null;
  name: string;
  von: string | null;
  vonName: string | null;
  /** Ich habe sie dort hingelegt (sonst: ein Verweis von jemand anderem). */
  eigen: boolean;
  zurueckgezogen: boolean;
  seit: string | null;
  entziehbar: boolean;
  anzahl: number;
}

export interface DateiWeg {
  /** `gespraech`, `sammlung`, `einzelrecht`, `termin`, `kasse`, `profilbild`, … */
  art: string;
  bezug: string | null;
  name: string | null;
  satz: string;
}

export interface DateiPerson {
  id: string;
  name: string;
  wege: DateiWeg[];
  verwehrt: boolean;
  weitergabeVerboten: boolean;
  sieht: boolean;
}

export interface DateiUebersichtDto {
  datei: AttachmentDto;
  /** Wo die Bytes liegen. Fehlt bei älteren Servern. */
  speicherort?: 'server' | 'box' | 'unterwegs';
  wurzelId: string;
  gesperrt: boolean;
  weitergabe: Weitergabe;
  sammelModus: 'nurIch' | 'ohneErweitern' | 'frei';
  alleAngemeldeten: boolean;
  /** Ende-zu-Ende verschlüsselt: `ausstehend` | `verschluesselt`. */
  e2e: string | null;
  orte: DateiOrt[];
  personen: DateiPerson[];
}

/** Was „zurücknehmen“ an einem Ort heisst – für Knopf und Rückfrage. */
export const ORT_ZURUECK: Record<DateiOrtArt, string> = {
  chat: tr('Freigabe in diesem Chat zurückziehen'),
  sammlung: tr('Aus dieser Sammlung nehmen'),
  einzelrecht: tr('Einzelfreigabe entziehen'),
  termin: tr('Vom Termin nehmen'),
  kasse: tr('Als Beleg entfernen'),
  profilbild: tr('Nicht mehr als Profilbild'),
  gruppenbild: tr('Nicht mehr als Gruppenbild'),
  sticker: tr('Im Sticker-Studio entfernen'),
};
