import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { tr } from '../sprache.js';

export interface UserDto {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string | null;
  /** Deterministic accent colour derived from the id, used for avatar fallbacks. */
  accent: string;
  lastSeenAt: string | null;
  createdAt: string;
  /** Geburtstag `MM-TT` – freiwillig, nur für Kontakte sichtbar. */
  geburtstag?: string;
  /** Spitzname aus dem Profil – nur, wenn die Person ihn mir zeigt. */
  spitzname?: string;
  /** „Im Urlaub bis 3.1.“ – nur solange die Abwesenheit läuft. */
  abwesenheit?: AbwesenheitDto;
}

/** Was andere von einer laufenden Abwesenheit sehen. `bis` ist ausschliesslich. */
export interface AbwesenheitDto {
  bis: string;
  text: string | null;
}

/** Die eigene Abwesenheit (`GET/PUT /users/me/abwesenheit`). */
export interface AbwesenheitEinstellung {
  von: string | null;
  bis: string | null;
  text: string | null;
  autoAntwort: string | null;
  /** Mitteilungen gesammelt: höchstens eine je Chat und `taktStunden`. */
  gesammelt: boolean;
  taktStunden: 1 | 3 | 12 | 24;
  aktiv: boolean;
}

export interface SelfUserDto extends UserDto {
  /** Opaque token for the personal ICS calendar feed. */
  calendarToken: string;
  settings: UserSettings;
  /** Sprache der Oberfläche; `null`, solange nie gewählt (dann wie „automatisch“). */
  sprache?: 'auto' | 'de' | 'en' | null;
  /** Sprache des zuletzt benutzten Geräts – für Push und Mail bei „automatisch“. */
  spracheGeraet?: 'de' | 'en';
  /** Eigene Adresse (nie bei anderen sichtbar); `null` bei Bestandskonten ohne. */
  email?: string | null;
  /** Nur eine bestätigte Adresse kann das Passwort zurücksetzen. */
  emailBestaetigt?: boolean;
  /** Beantragte neue Adresse – aktiv erst nach Bestätigung. */
  emailNeu?: string | null;
  /** „Später erinnern“: vorher nicht erneut nach der Adresse fragen. */
  emailErinnernAb?: string | null;
  /** Server: jetzt nach der Adresse fragen (Pflicht an, keine Adresse, nicht vertagt). */
  emailNachfragen?: boolean;
}

export interface UserSettings {
  theme: 'system' | 'light' | 'dark';
  /**
   * Wie deutlich das Zeichen der Gruppe im Hintergrund steht.
   *
   * Gehört zum Konto und nicht nur zum Gerät – aus demselben Grund wie
   * `theme`: Wer auf dem Telefon „aus" gewählt hat, will es auf dem Tablet
   * nicht wieder anschalten müssen.
   */
  marke: 'aus' | 'dezent' | 'deutlich';
  locale: string;
  notifications: {
    push: boolean;
    sound: boolean;
    previews: boolean;
    /**
     * Wie viel eine Mitteilung verrät: `voll` (Absender und Text), `name`
     * (nur Absender) oder `nichts` („Es gibt neue Nachrichten“, zusammen-
     * gefasst). Fehlt es, gilt `previews` (aus = `nichts`).
     */
    inhalt?: MitteilungsInhalt;
  };
  /** Per-module preferences; unknown keys are preserved so new modules can extend. */
  modules: Record<string, unknown>;
  /** Wer was von mir sieht. Der Server filtert danach – die Oberfläche zeigt es nur an. */
  privacy: PrivacySettings;
  /**
   * Link-Vorschauen erzeugen (Standard aus): Nur dann holt der Server Titel und
   * Bild eines Links, den ICH sende. Die fremde Seite erfährt sonst nichts.
   */
  linkVorschauen?: boolean;
  /**
   * Nachrichten von Bots mit „🤖 Bot: …“ kennzeichnen (Standard an) – an der
   * Blase und in der Mitteilung. Nur die eigene Anzeige.
   */
  botHinweis?: boolean;
  /** Einstellungen → E-Mails. Sicherheitshinweise stehen nicht hier: Sie sind nicht abschaltbar. */
  mail?: MailEinstellungen;
}

/** Wann Termin-Einladungen per E-Mail kommen. */
export type TerminMail = 'aus' | 'immer' | 'selten';
export const TERMIN_MAIL = ['aus', 'immer', 'selten'] as const;

/**
 * Welche Mails ausser Sicherheitshinweisen kommen. Alles beginnt aus, ausser
 * Verwaltungsmails (nur Admins) und Bot-Mails (bewusst im Chat eingerichtet).
 * Nur an eine bestätigte Adresse.
 */
export interface MailEinstellungen {
  /** Einladung mit .ics; `selten`: nur, wenn ich seit 7 Tagen nicht in der App war. */
  termine: TerminMail;
  /** Erinnerung vor Terminen zusätzlich per Mail. */
  erinnerungen: boolean;
  /** Wöchentliche Zusammenfassung ungelesener Nachrichten. */
  zusammenfassung: boolean;
  /** 1 = Montag … 7 = Sonntag. */
  zusammenfassungTag: number;
  /** Stunde in der eigenen Zeitzone, 0–23. */
  zusammenfassungStunde: number;
  /** Nur Anzahlen, keine Vorschau. */
  zusammenfassungNurAnzahl: boolean;
  /** Abrechnung offener Beträge zum Monatsende. */
  ausgaben: boolean;
  /** Nur für Admins: Meldungen, Beitrittsanfragen, Betrieb. */
  verwaltung: boolean;
  /** Bot-Aktion „E-Mail senden“. */
  bots?: boolean;
  /** Kasse: offene Mitgliedsbeiträge und Wochenbericht (wenn der Chat Mails eingeschaltet hat). */
  beitraege?: boolean;
  /** Rundmails der Gruppen-Admins (je Chat zusätzlich abbestellbar). */
  rundmails?: boolean;
  /** IANA-Zeitzone für Uhrzeiten in Mails, z. B. `Europe/Berlin`. */
  zeitzone: string;
}

export const DEFAULT_MAIL_EINSTELLUNGEN: MailEinstellungen = {
  termine: 'aus',
  erinnerungen: false,
  zusammenfassung: false,
  zusammenfassungTag: 1,
  zusammenfassungStunde: 18,
  zusammenfassungNurAnzahl: false,
  ausgaben: false,
  verwaltung: true,
  bots: true,
  beitraege: true,
  zeitzone: 'Europe/Berlin',
};

export const mailEinstellungenSchema = z
  .object({
    termine: z.enum(TERMIN_MAIL),
    erinnerungen: z.boolean(),
    zusammenfassung: z.boolean(),
    zusammenfassungTag: z.number().int().min(1).max(7),
    zusammenfassungStunde: z.number().int().min(0).max(23),
    zusammenfassungNurAnzahl: z.boolean(),
    ausgaben: z.boolean(),
    verwaltung: z.boolean(),
    bots: z.boolean(),
    beitraege: z.boolean(),
    zeitzone: z.string().min(1).max(64),
  })
  .partial()
  .strict();

/**
 * Wem etwas gezeigt wird. „kontakte" heisst: wer mit mir mindestens einen
 * Chat teilt – ein eigenes Adressbuch gibt es nicht.
 */
export type Sichtbarkeit = 'alle' | 'kontakte' | 'niemand';
export const SICHTBARKEITEN = ['alle', 'kontakte', 'niemand'] as const;

export interface PrivacySettings {
  /** Wer „zuletzt online" sieht. */
  lastSeen: Sichtbarkeit;
  /** Wer den Punkt „gerade online" sieht. */
  online: Sichtbarkeit;
  /**
   * Lesebestätigungen. Gegenseitig wie bei WhatsApp: Wer sie ausschaltet,
   * verschickt keine und sieht auch die der anderen nicht. Gilt in
   * Direktchats; in Gruppen bleiben sie sichtbar (siehe docs/FEATURES.md).
   */
  readReceipts: boolean;
  /** Ob andere „schreibt …" von mir sehen. Gegenseitig wie `readReceipts`. */
  typing: boolean;
  /** Wer „Über mich" sieht (Standard: alle). */
  bio?: Sichtbarkeit;
  /** Wer den Spitznamen aus dem Profil sieht (Standard: alle). */
  spitzname?: Sichtbarkeit;
  /** Wer den Geburtstag sieht (Standard: Kontakte). Das Jahr wird nie gespeichert. */
  geburtstag?: Sichtbarkeit;
  /**
   * Wer meine Bilder/Videos in Sammlungen legen darf (Standard: nur ich).
   * `ohneErweitern`: andere, solange niemand Neues Zugriff bekommt;
   * `frei`: jeder mit Zugriff, und die Sammlung erweitert den Kreis.
   */
  bilderInSammlungen?: BilderInSammlungen;
}

export const BILDER_IN_SAMMLUNGEN = ['nurIch', 'ohneErweitern', 'frei'] as const;
export type BilderInSammlungen = (typeof BILDER_IN_SAMMLUNGEN)[number];

export const DEFAULT_PRIVACY: PrivacySettings = {
  lastSeen: 'alle',
  online: 'alle',
  readReceipts: true,
  typing: true,
  bio: 'alle',
  spitzname: 'alle',
  geburtstag: 'kontakte',
  bilderInSammlungen: 'nurIch',
};

export const privacySettingsSchema = z
  .object({
    lastSeen: z.enum(SICHTBARKEITEN),
    online: z.enum(SICHTBARKEITEN),
    readReceipts: z.boolean(),
    typing: z.boolean(),
    bio: z.enum(SICHTBARKEITEN),
    spitzname: z.enum(SICHTBARKEITEN),
    geburtstag: z.enum(SICHTBARKEITEN),
    bilderInSammlungen: z.enum(BILDER_IN_SAMMLUNGEN),
  })
  .partial();

export type MitteilungsInhalt = 'voll' | 'name' | 'nichts';

export const userSettingsSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']).optional(),
  marke: z.enum(['aus', 'dezent', 'deutlich']).optional(),
  locale: z.string().min(2).max(16).optional(),
  notifications: z
    .object({
      push: z.boolean(),
      sound: z.boolean(),
      previews: z.boolean(),
      inhalt: z.enum(['voll', 'name', 'nichts']),
    })
    .partial()
    .optional(),
  modules: z.record(z.string(), z.unknown()).optional(),
  privacy: privacySettingsSchema.optional(),
  linkVorschauen: z.boolean().optional(),
  botHinweis: z.boolean().optional(),
  mail: mailEinstellungenSchema.optional(),
});

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(LIMITS.displayNameMax).optional(),
  bio: z.string().trim().max(LIMITS.bioMax).nullable().optional(),
  avatarAttachmentId: z.string().uuid().nullable().optional(),
  settings: userSettingsSchema.optional(),
  geburtstag: z
    .string()
    .regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, tr('Geburtstag als MM-TT'))
    .nullable()
    .optional(),
  spitzname: z.string().trim().max(LIMITS.kurznameMax).nullable().optional(),
  sprache: z.enum(['auto', 'de', 'en']).optional(),
  spracheGeraet: z.enum(['de', 'en']).optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const userSearchSchema = z.object({
  q: z.string().trim().min(1).max(64),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const DEFAULT_USER_SETTINGS: UserSettings = {
  theme: 'system',
  marke: 'dezent',
  locale: 'de',
  notifications: { push: true, sound: true, previews: true },
  modules: {},
  privacy: DEFAULT_PRIVACY,
  linkVorschauen: false,
};

/*
 * Die Initialen stehen weiss auf dieser Farbe – jede hält deshalb 4,5:1
 * (WCAG AA). Die helleren Töne von vorher (Gelb 1,9:1, Grün 2,3:1) machten
 * die Buchstaben auf jedem fünften Bild unlesbar. Reihenfolge unverändert:
 * Wer bisher orange war, bleibt orange, nur dunkler.
 */
const ACCENTS = [
  '#c2410c',
  '#dc2626',
  '#be185d',
  '#9333ea',
  '#4f46e5',
  '#0369a1',
  '#0f766e',
  '#15803d',
  '#a16207',
  '#57534e',
];

/** Stable colour for avatar placeholders – same input always yields same colour. */
export function accentFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return ACCENTS[hash % ACCENTS.length]!;
}

/** Eine angemeldete Sitzung – ein Eintrag der Geräteliste. */
export interface SitzungDto {
  id: string;
  /** Roh; `geraetName` macht daraus „Firefox auf Linux“. */
  userAgent: string | null;
  angemeldetAt: string | null;
  zuletztAktiv: string | null;
  /** Das Gerät, auf dem man gerade ist. */
  aktuell: boolean;
}

export const MELDE_GRUENDE = [
  'spam',
  'belaestigung',
  'unangemessen',
  'gewalt',
  'sonstiges',
] as const;
export type MeldeGrund = (typeof MELDE_GRUENDE)[number];
export const MELDE_STATUS = ['offen', 'in_bearbeitung', 'erledigt', 'abgewiesen'] as const;
export type MeldeStatus = (typeof MELDE_STATUS)[number];

export const meldungSchema = z
  .object({
    userId: z.string().uuid().optional(),
    messageId: z.string().uuid().optional(),
    grund: z.enum(MELDE_GRUENDE),
    freitext: z.string().trim().max(1000).optional(),
  })
  .refine((wert) => wert.userId || wert.messageId, {
    message: tr('Person oder Nachricht angeben'),
  });
export type MeldungInput = z.infer<typeof meldungSchema>;

/** Eine Meldung, wie die Verwaltung sie sieht. */
export interface MeldungDto {
  id: string;
  reporterId: string | null;
  reporterName: string | null;
  targetUserId: string | null;
  targetName: string | null;
  targetUsername: string | null;
  messageId: string | null;
  conversationId: string | null;
  grund: MeldeGrund;
  freitext: string | null;
  /** Was der Meldende in dem Augenblick sah. */
  nachrichtAuszug: string | null;
  status: MeldeStatus;
  notiz: string | null;
  bearbeitetVon: string | null;
  bearbeitetAt: string | null;
  createdAt: string;
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}
