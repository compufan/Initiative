/**
 * Bots – das Regelwerk „Wenn … / Und … / Dann …“ (Stufe 1 des Baukastens).
 *
 * Dieselbe Form und dieselben Grenzen wie `apps/api/src/services/bots/regeln.rs`;
 * der Server prüft verbindlich, dieses Schema gibt dem Assistenten früh
 * Rückmeldung. Aktionen sind Knoten mit `id` und optionalem `weiter` (bzw.
 * `dann`/`sonst` bei `verzweigen`) – Stufe 1 baut lineare Ketten, der
 * Knoten-Editor (Stufe 2) dieselben Daten als Graph.
 *
 * Muster sind bewusst keine regulären Ausdrücke: `*` und `?` als Platzhalter,
 * verglichen in höchstens Textlänge × Musterlänge Schritten (kein ReDoS).
 */
import { z } from 'zod';
import vorlagenRoh from './bots/vorlagen.json' with { type: 'json' };
import {
  KANTEN_MAX,
  flussPruefen,
  teilablaeufePruefen,
  teilablaufFehler,
  type FlussKante,
} from './botsFluss.js';
import { tr } from './sprache.js';

export * from './botsFluss.js';

export const BOT_GRENZEN = {
  regeln: 20,
  /** Kästchen je Regel (Schritte und Bedingungs-Kästchen zusammen). */
  aktionen: 25,
  kanten: KANTEN_MAX,
  bedingungen: 5,
  wortfilter: 200,
  text: 2000,
  muster: 100,
  name: 60,
  kennung: 40,
  optionen: 10,
  botsJeChat: 10,
  /** Grösste Koordinate eines Kästchens im Knoten-Editor (±, Bildpunkte). */
  lage: 20000,
  betreff: 150,
  mailMitglieder: 50,
  /** Auslöser je Regel (der erste plus weitere – jeder startet die Regel). */
  ausloeser: 5,
  /** Teilabläufe je Bot, Verschachtelung beim Ausführen. */
  teilablaeufe: 10,
  teilTiefe: 3,
  knoepfe: 8,
  knopfText: 40,
  weichen: 8,
  /** Durchgänge eines „Für jeden Eintrag“. */
  durchgaenge: 500,
  /** Kästchen-Ausführungen je Lauf (inklusive Schleifen und Teilabläufe). */
  operationen: 5000,
} as const;

/* ---------- Typen ---------------------------------------------------------- */

export type Mustermodus = 'enthaelt' | 'wort' | 'beginnt' | 'genau';
export type Rhythmus = 'taeglich' | 'woechentlich' | 'monatlich' | 'einmalig';
/** `lauf`: nur in diesem Lauf (wird nicht gespeichert). */
export type Bereich = 'chat' | 'person' | 'lauf';
export type Zeitraum = 'stunde' | 'tag' | 'woche' | 'monat';
export type RechenArt =
  'plus' | 'minus' | 'mal' | 'geteilt' | 'rest' | 'runden' | 'min' | 'max' | 'abs';
export type TextArt =
  | 'teilen'
  | 'ersetzen'
  | 'laenge'
  | 'gross'
  | 'klein'
  | 'wortanfang'
  | 'trimmen'
  | 'teilstueck'
  | 'zahl'
  | 'anhaengen';
export type JedenQuelle = 'liste' | 'variable' | 'mitglieder';
export type ZaehlerVergleich = 'mindestens' | 'hoechstens' | 'gleich';
export type FilterAktion = 'blockieren' | 'ausblenden' | 'markieren' | 'ersetzen';
export type ListeTun = 'eintragen' | 'austragen' | 'zeigen' | 'leeren';
/** Empfänger von „E-Mail senden“: Auslöser-Person, alle oder ausgewählte Mitglieder. */
export type MailAn = 'ausloeser' | 'alle' | 'mitglieder';

export type Ausloeser =
  | { art: 'nachricht'; muster: string; modus?: Mustermodus; grossKlein?: boolean }
  | { art: 'befehl'; befehl: string }
  | {
      art: 'zeitplan';
      rhythmus: Rhythmus;
      uhrzeit: string;
      wochentage?: number[];
      tagImMonat?: number | null;
      datum?: string | null;
      zeitzone?: string;
    }
  | { art: 'mitglied_neu' }
  | { art: 'mitglied_weg' }
  | { art: 'termin_angelegt' }
  | { art: 'termin_naht'; minuten?: number }
  | { art: 'umfrage_beendet' }
  | { art: 'ausgabe_angelegt' }
  | { art: 'spiel_beendet' }
  | { art: 'aufgabe_erstellt' }
  | { art: 'aufgabe_erledigt' }
  | { art: 'aufgabe_ueberfaellig' }
  | { art: 'ausleihe_ueberfaellig' }
  | { art: 'beitrag_faellig' }
  | { art: 'beitrag_ueberfaellig' }
  | { art: 'monatsende'; uhrzeit: string; zeitzone?: string }
  | { art: 'geburtstag'; uhrzeit: string; zeitzone?: string }
  | { art: 'webhook' }
  | { art: 'spam'; anzahl: number; sekunden: number }
  /** Jemand tippt einen Knopf unter einer Nachricht dieses Bots (leer: jeder Knopf). */
  | { art: 'knopf'; knopf?: string };

export type AusloeserArt = Ausloeser['art'];

export type Bedingung =
  | { art: 'absender_admin'; ist?: boolean }
  | { art: 'uhrzeit'; von: string; bis: string; zeitzone?: string }
  | { art: 'wochentag'; tage: number[]; zeitzone?: string }
  | { art: 'variable'; name: string; gleich: string; bereich?: Bereich }
  | { art: 'zufall'; prozent: number }
  | { art: 'nachricht'; muster: string; modus?: Mustermodus; grossKlein?: boolean }
  | {
      art: 'vergleich';
      quelle: Quelle;
      /** Variable, Antwort-Variable, Nummer des Arguments oder eine Vorlage. */
      name?: string;
      bereich?: Bereich;
      op: Vergleich;
      wert?: string;
      bis?: string;
      grossKlein?: boolean;
    }
  /** Wie oft „Zähler je Zeitraum“ im laufenden Zeitraum gezählt hat. */
  | {
      art: 'zaehler';
      name: string;
      zeitraum: Zeitraum;
      op: ZaehlerVergleich;
      anzahl: number;
      bereich?: Bereich;
    };

/** Was eine Vergleichs-Bedingung prüft. */
export type Quelle = 'text' | 'args' | 'arg' | 'variable' | 'antwort' | 'vorlage';
export type Vergleich =
  | 'gleich'
  | 'ungleich'
  | 'enthaelt'
  | 'enthaelt_nicht'
  | 'beginnt'
  | 'endet'
  | 'leer'
  | 'nicht_leer'
  | 'zahl'
  | 'groesser'
  | 'kleiner'
  | 'groesser_gleich'
  | 'kleiner_gleich'
  | 'zwischen'
  | 'muster';
export type Zeiteinheit = 'sekunden' | 'minuten' | 'stunden' | 'tage';

/** Wo ein Kästchen im Knoten-Editor steht (ganze Bildpunkte). */
export interface Lage {
  x: number;
  y: number;
}

export type AktionArt =
  | { art: 'senden'; text: string }
  | { art: 'antworten'; text: string }
  | { art: 'reagieren'; emoji: string }
  | {
      art: 'umfrage';
      frage: string;
      optionen: string[];
      mehrfach?: boolean;
      endetNachStunden?: number | null;
    }
  | {
      art: 'termin';
      titel: string;
      inTagen?: number;
      uhrzeit: string;
      dauerMinuten?: number;
      zeitzone?: string;
    }
  | { art: 'erinnern'; text: string; inMinuten: number }
  | { art: 'ausblenden' }
  | { art: 'markieren'; grund?: string | null }
  | { art: 'langsamer_modus'; sekunden: number; minuten: number }
  | { art: 'warten'; frage: string; variable: string; sekunden?: number }
  | {
      art: 'merken';
      name: string;
      wert: string;
      bereich?: Bereich;
      /** Der Wert verfällt nach dieser Zeit (1 Minute bis 365 Tage). */
      ablauf?: { dauer: number; einheit: Zeiteinheit } | null;
    }
  | { art: 'zaehlen'; name: string; um?: number; bereich?: Bereich }
  | { art: 'liste'; name: string; tun: ListeTun }
  | { art: 'wuerfeln'; seiten?: number; text?: string | null }
  | { art: 'zufall'; optionen?: string[]; text?: string | null }
  | { art: 'ausgaben'; text?: string | null }
  | { art: 'http'; url: string; text?: string | null }
  | {
      art: 'email';
      betreff: string;
      text: string;
      /** Nur Mitglieder mit bestätigter Adresse – nie freie Adressen. */
      an?: MailAn;
      mitglieder?: string[];
    }
  | { art: 'verzoegern'; dauer: number; einheit: Zeiteinheit }
  | { art: 'knoepfe'; text: string; knoepfe: string[]; einmal?: boolean }
  | {
      art: 'rechnen';
      a: string;
      op: RechenArt;
      b?: string;
      /** Nachkommastellen für `runden` (0–6). */
      stellen?: number;
      variable?: string | null;
      bereich?: Bereich;
    }
  | {
      art: 'abrufen';
      url: string;
      /** JSON-Feld wie `a.b[0].c`; leer: der Text (höchstens 2000 Zeichen). */
      pfad?: string | null;
      variable: string;
      bereich?: Bereich;
    }
  | {
      art: 'text_bearbeiten';
      op: TextArt;
      text: string;
      variable?: string | null;
      bereich?: Bereich;
      suche?: string;
      ersatz?: string;
      trenner?: string;
      von?: number;
      bis?: number;
    }
  | { art: 'zaehler'; name: string; zeitraum: Zeitraum; bereich?: Bereich }
  | { art: 'zufallsweiche'; gewichte: number[] }
  | {
      art: 'fuer_jeden';
      quelle: JedenQuelle;
      /** Liste bzw. Variable. */
      name?: string;
      trenner?: string;
      bereich?: Bereich;
      /** Statt (oder zusätzlich zu) den Kästchen am Ausgang „je Eintrag“. */
      teilablauf?: string | null;
      max?: number;
    }
  | { art: 'teilablauf'; teilablauf: string }
  | {
      art: 'verzweigen';
      bedingung: Bedingung;
      /** Ergebnis umdrehen („nicht“). */
      nicht?: boolean;
      dann?: string | null;
      sonst?: string | null;
    };

/**
 * `weiter` zeigt auf den nächsten Knoten; fehlt es, folgt der nächste
 * Eintrag der Liste – ausser bei `ende` (dann ist nach diesem Knoten
 * Schluss). `lage` braucht nur der Knoten-Editor.
 */
export type Aktion = AktionArt & {
  id: string;
  weiter?: string;
  ende?: boolean;
  lage?: Lage;
  /** Zusammenfluss bei mehreren Eingängen (nur mit `kanten`): Standard `alle`. */
  eingang?: 'alle' | 'eine';
};

export interface Regel {
  id: string;
  name?: string;
  aktiv?: boolean;
  ausloeser: Ausloeser;
  /** Weitere Auslöser: Jeder startet dieselbe Regel (höchstens 4). */
  weitereAusloeser?: Ausloeser[];
  bedingungen?: Bedingung[];
  aktionen: Aktion[];
  /** Lage von Auslöser und Bedingungen im Knoten-Editor. */
  lagen?: { ausloeser?: Lage; bedingungen?: Lage[]; weitere?: Lage[] };
  /**
   * Ablauf mit Verbindungen (Knoten-Editor): Ist das Feld da, gelten nur
   * diese Kanten – `weiter`, `ende`, `dann`, `sonst` und die Liste der
   * Bedingungen nicht. Siehe `botsFluss.ts`.
   */
  kanten?: FlussKante[];
}

export const ZEITEINHEIT_SEKUNDEN: Record<Zeiteinheit, number> = {
  sekunden: 1,
  minuten: 60,
  stunden: 3600,
  tage: 86400,
};
/** Verzögerung: 10 Sekunden bis 30 Tage. */
export const VERZOEGERUNG = { min: 10, max: 30 * 86400 } as const;

export interface Wortfilter {
  muster: string;
  aktion: FilterAktion;
  ersatz?: string | null;
  grossKlein?: boolean;
  ganzesWort?: boolean;
}

/** Ein wiederverwendbarer Ablauf ohne Auslöser (Start: Kanten von `@start`). */
export interface Teilablauf {
  id: string;
  name: string;
  aktionen: Aktion[];
  kanten: FlussKante[];
  lagen?: { ausloeser?: Lage };
}

export interface BotRegeln {
  version: 1;
  regeln: Regel[];
  teilablaeufe?: Teilablauf[];
  wortfilter?: Wortfilter[];
  schimpfwoerter?: { aktion: FilterAktion; ersatz?: string | null } | null;
}

export interface BotDto {
  id: string;
  conversationId: string;
  name: string;
  vorlage: string | null;
  aktiv: boolean;
  pausiertGrund: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  darfVerwalten: boolean;
  regeln?: BotRegeln;
  webhookUrl?: string;
  fehlerInFolge?: number;
}

export interface BotLaufDto {
  id: string;
  regelId: string | null;
  ausloeser: string;
  ergebnis: 'ok' | 'fehler' | 'uebersprungen' | 'test';
  meldung: string | null;
  createdAt: string;
}

export interface BotTestErgebnis {
  ausgefuehrt: boolean;
  schritte: string[];
  /** Kennungen der durchlaufenen Knoten (Hervorhebung im Knoten-Editor). */
  pfad?: string[];
  nachrichten: string[];
  fehler: string | null;
}

/** Was der Server an Nachrichten hängt, die mit Bots zu tun haben. */
export interface BotMetadaten {
  /** Die Nachricht kommt von einem Bot (Hinweis an der Blase). */
  bot?: { id: string; name: string };
  /** Ein Wortfilter hat gegriffen (vor dem Speichern). */
  botFilter?: { id: string; name: string; art: 'ersetzt' | 'markiert' | 'ausgeblendet' };
  /** Ein Bot hat die Nachricht markiert. */
  botMarkiert?: { id: string; name: string; grund?: string | null };
  /** Reaktionen von Bots (keine Personen – darum nicht in `reactions`). */
  botReaktionen?: { emoji: string; bot: { id: string; name: string } }[];
  /** Knöpfe unter einer Bot-Nachricht. */
  botKnoepfe?: { knoepfe: string[]; einmal?: boolean };
}

export interface BotVorlage {
  schluessel: string;
  symbol: string;
  titel: string;
  beschreibung: string;
  name: string;
  regeln: BotRegeln;
}

export const BOT_VORLAGEN = vorlagenRoh as unknown as BotVorlage[];

/* ---------- Schema --------------------------------------------------------- */

const G = BOT_GRENZEN;
const kennung = z
  .string()
  .min(1)
  .max(G.kennung)
  .regex(/^[A-Za-z0-9_-]+$/, tr('nur Buchstaben, Ziffern, _ und -'));
const uhrzeit = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, tr('Uhrzeit als HH:MM'));
const zeitzone = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9/_+-]+$/, tr('Zeitzone ungültig'));
const text = z.string().trim().min(1).max(G.text);
const wochentag = z.number().int().min(1).max(7);
const bereich = z.enum(['chat', 'person', 'lauf']);
const zeitraum = z.enum(['stunde', 'tag', 'woche', 'monat']);
const optKennung = kennung.nullable().optional();
/** Ein Rechen-Eingang: Zahl, Variable oder Platzhalter. */
const operand = z.string().trim().min(1, tr('Wert fehlt')).max(200);
export const VERGLEICHE = [
  'gleich',
  'ungleich',
  'enthaelt',
  'enthaelt_nicht',
  'beginnt',
  'endet',
  'leer',
  'nicht_leer',
  'zahl',
  'groesser',
  'kleiner',
  'groesser_gleich',
  'kleiner_gleich',
  'zwischen',
  'muster',
] as const satisfies readonly Vergleich[];

export const bedingungSchema = z.discriminatedUnion('art', [
  z.object({ art: z.literal('absender_admin'), ist: z.boolean().optional() }),
  z.object({
    art: z.literal('uhrzeit'),
    von: uhrzeit,
    bis: uhrzeit,
    zeitzone: zeitzone.optional(),
  }),
  z.object({
    art: z.literal('wochentag'),
    tage: z.array(wochentag).min(1).max(7),
    zeitzone: zeitzone.optional(),
  }),
  z.object({
    art: z.literal('variable'),
    name: kennung,
    gleich: z.string().max(200),
    bereich: bereich.optional(),
  }),
  z.object({ art: z.literal('zufall'), prozent: z.number().int().min(0).max(100) }),
  z.object({
    art: z.literal('nachricht'),
    muster: z.string().trim().min(1, tr('Muster fehlt')).max(G.muster),
    modus: z.enum(['enthaelt', 'wort', 'beginnt', 'genau']).optional(),
    grossKlein: z.boolean().optional(),
  }),
  z.object({
    art: z.literal('vergleich'),
    quelle: z.enum(['text', 'args', 'arg', 'variable', 'antwort', 'vorlage']),
    name: z.string().max(200).optional(),
    bereich: bereich.optional(),
    op: z.enum(VERGLEICHE),
    wert: z.string().max(200).optional(),
    bis: z.string().max(200).optional(),
    grossKlein: z.boolean().optional(),
  }),
  z.object({
    art: z.literal('zaehler'),
    name: kennung,
    zeitraum,
    op: z.enum(['mindestens', 'hoechstens', 'gleich']),
    anzahl: z.number().int().min(0).max(1000000),
    bereich: bereich.optional(),
  }),
]);

/**
 * Was das Schema der Einzelteile nicht ausdrücken kann (zod erlaubt in
 * einer `discriminatedUnion` keine Verfeinerung) – wie `regeln.rs`.
 */
export function zusatzFehler(a: AktionArt | Bedingung): string | null {
  if (a.art === 'verzweigen') return zusatzFehler(a.bedingung);
  if (a.art === 'vergleich') {
    const name = (a.name ?? '').trim();
    if (
      (a.quelle === 'variable' || a.quelle === 'antwort') &&
      !/^[A-Za-z0-9_-]{1,40}$/.test(name)
    ) {
      return tr('Vergleich: Name der Variable fehlt');
    }
    if (a.quelle === 'arg' && !/^[1-9]$/.test(name)) return tr('Vergleich: Argument 1 bis 9');
    if (a.quelle === 'vorlage' && name === '') return tr('Vergleich: Vorlage fehlt');
  }
  if (a.art === 'rechnen' && !['runden', 'abs'].includes(a.op) && !(a.b ?? '').trim()) {
    return tr('Rechnen: zweiten Wert angeben');
  }
  if (a.art === 'fuer_jeden' && a.quelle !== 'mitglieder' && !a.name) {
    return a.quelle === 'liste'
      ? tr('Für jeden: Liste angeben')
      : tr('Für jeden: Variable angeben');
  }
  if (a.art === 'text_bearbeiten') {
    if (a.op === 'ersetzen' && !a.suche) return tr('Text ersetzen: Suchtext angeben');
    if ((a.op === 'anhaengen' || a.op === 'teilen') && !a.variable) {
      return tr('Text bearbeiten: Variable angeben');
    }
    if (a.op === 'teilstueck' && (a.von ?? 1) > (a.bis ?? G.text)) {
      return tr('Teilstück: „von“ muss vor „bis“ liegen');
    }
  }
  if (a.art === 'merken' && a.ablauf) {
    const s = a.ablauf.dauer * ZEITEINHEIT_SEKUNDEN[a.ablauf.einheit];
    if (s < 60 || s > 365 * 86400) return tr('Ablauf: 1 Minute bis 365 Tage');
  }
  if (a.art === 'verzoegern') {
    const s = a.dauer * ZEITEINHEIT_SEKUNDEN[a.einheit];
    if (s < VERZOEGERUNG.min || s > VERZOEGERUNG.max)
      return tr('Verzögerung: 10 Sekunden bis 30 Tage');
  }
  return null;
}

const koordinate = z
  .number()
  .int(tr('Lage: ganze Bildpunkte'))
  .min(-G.lage, tr('Kästchen liegt zu weit aussen'))
  .max(G.lage, tr('Kästchen liegt zu weit aussen'));
export const lageSchema = z.object({ x: koordinate, y: koordinate });

export const ausloeserSchema = z
  .discriminatedUnion('art', [
    z.object({
      art: z.literal('nachricht'),
      muster: z.string().trim().min(1).max(G.muster),
      modus: z.enum(['enthaelt', 'wort', 'beginnt', 'genau']).optional(),
      grossKlein: z.boolean().optional(),
    }),
    z.object({
      art: z.literal('befehl'),
      befehl: z
        .string()
        .refine((b) => /^[a-z0-9_-]{1,32}$/.test(befehlNormal(b)), tr('Befehl: 1 bis 32 Zeichen')),
    }),
    z.object({
      art: z.literal('zeitplan'),
      rhythmus: z.enum(['taeglich', 'woechentlich', 'monatlich', 'einmalig']),
      uhrzeit,
      wochentage: z.array(wochentag).optional(),
      tagImMonat: z.number().int().min(1).max(31).nullable().optional(),
      datum: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
      zeitzone: zeitzone.optional(),
    }),
    z.object({ art: z.literal('mitglied_neu') }),
    z.object({ art: z.literal('mitglied_weg') }),
    z.object({ art: z.literal('termin_angelegt') }),
    z.object({
      art: z.literal('termin_naht'),
      minuten: z.number().int().min(5).max(10080).optional(),
    }),
    z.object({ art: z.literal('umfrage_beendet') }),
    z.object({ art: z.literal('ausgabe_angelegt') }),
    z.object({ art: z.literal('spiel_beendet') }),
    z.object({ art: z.literal('aufgabe_erstellt') }),
    z.object({ art: z.literal('aufgabe_erledigt') }),
    z.object({ art: z.literal('aufgabe_ueberfaellig') }),
    z.object({ art: z.literal('ausleihe_ueberfaellig') }),
    z.object({ art: z.literal('beitrag_faellig') }),
    z.object({ art: z.literal('beitrag_ueberfaellig') }),
    z.object({ art: z.literal('monatsende'), uhrzeit, zeitzone: zeitzone.optional() }),
    z.object({ art: z.literal('geburtstag'), uhrzeit, zeitzone: zeitzone.optional() }),
    z.object({ art: z.literal('webhook') }),
    z.object({
      art: z.literal('spam'),
      anzahl: z.number().int().min(2).max(100),
      sekunden: z.number().int().min(5).max(600),
    }),
    z.object({ art: z.literal('knopf'), knopf: z.string().max(G.knopfText).optional() }),
  ])
  .superRefine((a, ctx) => {
    // Was je Rhythmus dazugehört (wie `ausloeser_pruefen` auf dem Server).
    if (a.art !== 'zeitplan') return;
    if (a.rhythmus === 'woechentlich' && (a.wochentage?.length ?? 0) === 0) {
      ctx.addIssue({ code: 'custom', message: tr('Wöchentlich: mindestens ein Wochentag') });
    }
    if (a.rhythmus === 'monatlich' && a.tagImMonat == null) {
      ctx.addIssue({ code: 'custom', message: tr('Monatlich: Tag 1 bis 31') });
    }
    if (a.rhythmus === 'einmalig' && !a.datum) {
      ctx.addIssue({ code: 'custom', message: tr('Einmalig: Datum angeben') });
    }
  });

const optText = text.nullable().optional();
const aktionBasis = {
  id: kennung,
  weiter: kennung.optional(),
  ende: z.boolean().optional(),
  lage: lageSchema.optional(),
  eingang: z.enum(['alle', 'eine']).optional(),
};

export const aktionSchema = z.discriminatedUnion('art', [
  z.object({ ...aktionBasis, art: z.literal('senden'), text }),
  z.object({ ...aktionBasis, art: z.literal('antworten'), text }),
  z.object({ ...aktionBasis, art: z.literal('reagieren'), emoji: z.string().min(1).max(16) }),
  z.object({
    ...aktionBasis,
    art: z.literal('umfrage'),
    frage: z.string().trim().min(1).max(300),
    optionen: z.array(z.string().trim().min(1).max(100)).min(2).max(G.optionen),
    mehrfach: z.boolean().optional(),
    endetNachStunden: z.number().int().min(1).max(720).nullable().optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('termin'),
    titel: z.string().trim().min(1).max(200),
    inTagen: z.number().int().min(0).max(365).optional(),
    uhrzeit,
    dauerMinuten: z.number().int().min(5).max(1440).optional(),
    zeitzone: zeitzone.optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('erinnern'),
    text,
    inMinuten: z.number().int().min(1).max(525600),
  }),
  z.object({ ...aktionBasis, art: z.literal('ausblenden') }),
  z.object({
    ...aktionBasis,
    art: z.literal('markieren'),
    grund: z.string().max(200).nullable().optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('langsamer_modus'),
    sekunden: z.number().int().min(5).max(3600),
    minuten: z.number().int().min(1).max(1440),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('warten'),
    frage: text,
    variable: kennung,
    sekunden: z.number().int().min(10).max(86400).optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('merken'),
    name: kennung,
    wert: z.string().max(500),
    bereich: bereich.optional(),
    ablauf: z
      .object({
        dauer: z.number().int().min(1).max(525600),
        einheit: z.enum(['sekunden', 'minuten', 'stunden', 'tage']),
      })
      .nullable()
      .optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('zaehlen'),
    name: kennung,
    um: z.number().int().min(-1000000).max(1000000).optional(),
    bereich: bereich.optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('liste'),
    name: kennung,
    tun: z.enum(['eintragen', 'austragen', 'zeigen', 'leeren']),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('wuerfeln'),
    seiten: z.number().int().min(2).max(1000).optional(),
    text: optText,
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('zufall'),
    optionen: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    text: optText,
  }),
  z.object({ ...aktionBasis, art: z.literal('ausgaben'), text: optText }),
  z.object({
    ...aktionBasis,
    art: z.literal('http'),
    url: z
      .string()
      .url()
      .max(500)
      .regex(/^https?:\/\//),
    text: optText,
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('email'),
    betreff: z.string().trim().min(1).max(G.betreff),
    text,
    an: z.enum(['ausloeser', 'alle', 'mitglieder']).optional(),
    mitglieder: z.array(z.string().uuid()).max(G.mailMitglieder).optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('verzoegern'),
    dauer: z.number().int().min(1).max(VERZOEGERUNG.max),
    einheit: z.enum(['sekunden', 'minuten', 'stunden', 'tage']),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('knoepfe'),
    text,
    knoepfe: z
      .array(z.string().trim().min(1, tr('Knopf ohne Beschriftung')).max(G.knopfText))
      .min(2, tr('Mindestens 2 Knöpfe'))
      .max(G.knoepfe, tr('Höchstens {knoepfe} Knöpfe', { knoepfe: G.knoepfe })),
    einmal: z.boolean().optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('rechnen'),
    a: operand,
    op: z.enum(['plus', 'minus', 'mal', 'geteilt', 'rest', 'runden', 'min', 'max', 'abs']),
    b: z.string().trim().max(200).optional(),
    stellen: z.number().int().min(0).max(6).optional(),
    variable: optKennung,
    bereich: bereich.optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('abrufen'),
    url: z
      .string()
      .max(500)
      .regex(/^https?:\/\/[^/{}\s]+/, tr('Adresse: http(s)://… (der Host ohne Platzhalter)')),
    pfad: z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9_.\-[\]]*$/, tr('Pfad wie a.b[0].c'))
      .nullable()
      .optional(),
    variable: kennung,
    bereich: bereich.optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('text_bearbeiten'),
    op: z.enum([
      'teilen',
      'ersetzen',
      'laenge',
      'gross',
      'klein',
      'wortanfang',
      'trimmen',
      'teilstueck',
      'zahl',
      'anhaengen',
    ]),
    text: z.string().max(G.text),
    variable: optKennung,
    bereich: bereich.optional(),
    suche: z.string().max(200).optional(),
    ersatz: z.string().max(200).optional(),
    trenner: z.string().max(20).optional(),
    von: z.number().int().min(1).max(G.text).optional(),
    bis: z.number().int().min(1).max(G.text).optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('zaehler'),
    name: kennung,
    zeitraum,
    bereich: bereich.optional(),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('zufallsweiche'),
    gewichte: z
      .array(z.number().int().min(1, tr('Gewicht 1 bis 100')).max(100, tr('Gewicht 1 bis 100')))
      .min(2, tr('Mindestens 2 Ausgänge'))
      .max(G.weichen, tr('Höchstens {weichen} Ausgänge', { weichen: G.weichen })),
  }),
  z.object({
    ...aktionBasis,
    art: z.literal('fuer_jeden'),
    quelle: z.enum(['liste', 'variable', 'mitglieder']),
    name: kennung.optional(),
    trenner: z.string().max(20).optional(),
    bereich: bereich.optional(),
    teilablauf: optKennung,
    max: z.number().int().min(1).max(G.durchgaenge).optional(),
  }),
  z.object({ ...aktionBasis, art: z.literal('teilablauf'), teilablauf: kennung }),
  z.object({
    ...aktionBasis,
    art: z.literal('verzweigen'),
    bedingung: bedingungSchema,
    nicht: z.boolean().optional(),
    dann: kennung.nullable().optional(),
    sonst: kennung.nullable().optional(),
  }),
]);

const wortfilterSchema = z.object({
  muster: z.string().trim().min(1).max(G.muster),
  aktion: z.enum(['blockieren', 'ausblenden', 'markieren', 'ersetzen']),
  ersatz: z.string().max(G.muster).nullable().optional(),
  grossKlein: z.boolean().optional(),
  ganzesWort: z.boolean().optional(),
});

const ZEIT_ARTEN: string[] = ['zeitplan', 'monatsende', 'geburtstag'];
const NUR_MIT_KANTEN: string[] = ['zufallsweiche', 'fuer_jeden'];
const kantenSchema = z.array(
  z.object({
    von: z.string().max(G.kennung),
    nach: kennung,
    ausgang: z
      .string()
      .regex(/^(dann|sonst|jeder|fertig|w[0-7])$/, tr('Unbekannter Ausgang'))
      .optional() as z.ZodType<FlussKante['ausgang']>,
  }),
);

export const teilablaufSchema = z
  .object({
    id: kennung,
    name: z.string().trim().min(1, tr('Teilablauf ohne Namen')).max(G.name),
    aktionen: z.array(aktionSchema).min(1, tr('Teilablauf ohne Schritte')).max(G.aktionen),
    kanten: kantenSchema,
    lagen: z.object({ ausloeser: lageSchema.optional() }).optional(),
  })
  .superRefine((t, ctx) => {
    for (const a of t.aktionen as AktionArt[]) {
      const f = zusatzFehler(a);
      if (f) ctx.addIssue({ code: 'custom', message: f });
    }
    const f = teilablaufFehler(t as Teilablauf)[0];
    if (f)
      ctx.addIssue({
        code: 'custom',
        message: tr('Teilablauf „{name}“: {text}', { name: t.name, text: f.text }),
      });
  });

export const regelSchema = z
  .object({
    id: kennung,
    name: z.string().max(G.name).optional(),
    aktiv: z.boolean().optional(),
    ausloeser: ausloeserSchema,
    weitereAusloeser: z
      .array(ausloeserSchema)
      .max(
        G.ausloeser - 1,
        tr('Höchstens {ausloeser} Auslöser je Regel', { ausloeser: G.ausloeser }),
      )
      .optional(),
    bedingungen: z.array(bedingungSchema).max(G.bedingungen).optional(),
    aktionen: z.array(aktionSchema).min(1, tr('Mindestens eine Aktion')).max(G.aktionen),
    lagen: z
      .object({
        ausloeser: lageSchema.optional(),
        bedingungen: z.array(lageSchema).max(G.bedingungen).optional(),
        weitere: z.array(lageSchema).max(G.ausloeser).optional(),
      })
      .optional(),
    kanten: kantenSchema.optional(),
  })
  .superRefine((regel, ctx) => {
    const zeit = [regel.ausloeser, ...(regel.weitereAusloeser ?? [])].filter((a) =>
      ZEIT_ARTEN.includes(a.art),
    );
    if (zeit.length > 1) {
      ctx.addIssue({
        code: 'custom',
        message: tr('Höchstens ein zeitgesteuerter Auslöser je Regel'),
      });
    }
    if (!regel.kanten && regel.aktionen.some((a) => NUR_MIT_KANTEN.includes(a.art))) {
      ctx.addIssue({
        code: 'custom',
        message: tr('Zufallsweiche und „Für jeden“ gibt es nur im Knoten-Editor'),
      });
    }
    const ids = new Set<string>();
    for (const a of regel.aktionen) {
      if (ids.has(a.id))
        ctx.addIssue({ code: 'custom', message: tr('Zwei Aktionen mit derselben Kennung') });
      ids.add(a.id);
    }
    for (const t of [...(regel.bedingungen ?? []), ...regel.aktionen] as (
      Bedingung | AktionArt
    )[]) {
      const f = zusatzFehler(t);
      if (f) ctx.addIssue({ code: 'custom', message: f });
    }
    if (regel.kanten) {
      const f = flussPruefen(regel as Regel)[0];
      if (f) ctx.addIssue({ code: 'custom', message: f.text });
    }
    for (const a of regel.kanten ? [] : (regel.aktionen as Aktion[])) {
      const ziele = [
        a.weiter,
        a.art === 'verzweigen' ? a.dann : null,
        a.art === 'verzweigen' ? a.sonst : null,
      ];
      if (ziele.some((z) => z && !ids.has(z))) {
        ctx.addIssue({
          code: 'custom',
          message: tr('Eine Aktion verweist auf einen unbekannten Schritt'),
        });
      }
    }
    for (const a of regel.aktionen as Aktion[]) {
      if (a.art === 'email' && a.an === 'mitglieder' && (a.mitglieder?.length ?? 0) === 0) {
        ctx.addIssue({ code: 'custom', message: tr('E-Mail: mindestens ein Mitglied auswählen') });
      }
    }
    if (!regel.kanten && hatEndlosschleife(regel.aktionen as Aktion[])) {
      ctx.addIssue({
        code: 'custom',
        message: tr(
          'Endlosschleife: Ein Kreis von Schritten muss an einem „Auf Antwort warten“ anhalten',
        ),
      });
    }
  });

/**
 * Die Nachfolger eines Knotens als Listenplätze – genau wie der Server
 * läuft (`Aktion::nachfolger`): `verzweigen` über `dann`/`sonst`, sonst
 * `weiter`, ohne beides der nächste Eintrag (nicht nach `ende`).
 */
export function nachfolgerIndizes(liste: Aktion[], i: number): number[] {
  const a = liste[i]!;
  const finde = (id: string | null | undefined) => (id ? liste.findIndex((x) => x.id === id) : -1);
  if (a.art === 'verzweigen') return [finde(a.dann), finde(a.sonst)].filter((x) => x >= 0);
  if (a.ende) return [];
  if (a.weiter) return [finde(a.weiter)].filter((x) => x >= 0);
  return i + 1 < liste.length ? [i + 1] : [];
}

/** Ein Kreis, der an keinem „Warten“ anhält? (wie `hat_endlosschleife`) */
export function hatEndlosschleife(liste: Aktion[]): boolean {
  return schleifenKnoten(liste).size > 0;
}

/** Die Listenplätze aller Knoten, die in einem Kreis ohne „Warten“ liegen. */
export function schleifenKnoten(liste: Aktion[]): Set<number> {
  const haelt = (i: number) => liste[i]!.art === 'warten';
  const kanten = liste.map((_, i) =>
    haelt(i) ? [] : nachfolgerIndizes(liste, i).filter((z) => !haelt(z)),
  );
  // Tarjan: starke Zusammenhangskomponenten; Grösse > 1 oder Selbstschleife.
  const index = new Map<number, number>();
  const tief = new Map<number, number>();
  const stapel: number[] = [];
  const aufStapel = new Set<number>();
  const aus = new Set<number>();
  let zaehler = 0;
  const besuche = (v: number) => {
    index.set(v, zaehler);
    tief.set(v, zaehler);
    zaehler++;
    stapel.push(v);
    aufStapel.add(v);
    for (const w of kanten[v]!) {
      if (!index.has(w)) {
        besuche(w);
        tief.set(v, Math.min(tief.get(v)!, tief.get(w)!));
      } else if (aufStapel.has(w)) {
        tief.set(v, Math.min(tief.get(v)!, index.get(w)!));
      }
    }
    if (tief.get(v) === index.get(v)) {
      const teil: number[] = [];
      let w: number;
      do {
        w = stapel.pop()!;
        aufStapel.delete(w);
        teil.push(w);
      } while (w !== v);
      if (teil.length > 1 || kanten[v]!.includes(v)) teil.forEach((x) => aus.add(x));
    }
  };
  liste.forEach((_, i) => {
    if (!index.has(i)) besuche(i);
  });
  return aus;
}

export const botRegelnSchema = z
  .object({
    version: z.literal(1),
    regeln: z.array(regelSchema).max(G.regeln),
    teilablaeufe: z
      .array(teilablaufSchema)
      .max(
        G.teilablaeufe,
        tr('Höchstens {teilablaeufe} Teilabläufe', { teilablaeufe: G.teilablaeufe }),
      )
      .optional(),
    wortfilter: z.array(wortfilterSchema).max(G.wortfilter).optional(),
    schimpfwoerter: z
      .object({
        aktion: z.enum(['blockieren', 'ausblenden', 'markieren', 'ersetzen']),
        ersatz: z.string().max(G.muster).nullable().optional(),
      })
      .nullable()
      .optional(),
  })
  .superRefine((werk, ctx) => {
    const ids = new Set<string>();
    for (const r of werk.regeln) {
      if (ids.has(r.id))
        ctx.addIssue({ code: 'custom', message: tr('Zwei Regeln mit derselben Kennung') });
      ids.add(r.id);
    }
    const f = teilablaeufePruefen(werk as BotRegeln);
    if (f) ctx.addIssue({ code: 'custom', message: f });
  });

/** Die erste verständliche Fehlermeldung – oder `null`, wenn alles passt. */
export function regelnPruefen(werk: unknown): string | null {
  const ergebnis = botRegelnSchema.safeParse(werk);
  if (ergebnis.success) return null;
  const fehler = ergebnis.error.issues[0];
  return fehler ? fehler.message : tr('Regeln ungültig');
}

/* ---------- Befehle und Muster -------------------------------------------- */

/** Wie der Server: klein, ohne „/“, Umlaute ausgeschrieben. */
export function befehlNormal(text: string): string {
  return text
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');
}

const falten = (c: string, grossKlein: boolean) => (grossKlein ? c : c.toLowerCase());
const istWortzeichen = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** `*` beliebig viel, `?` genau ein Zeichen – über das GANZE Wort/den Text. */
export function globPasst(muster: string, text: string, grossKlein = false): boolean {
  const m = [...muster];
  const t = [...text];
  let mi = 0;
  let ti = 0;
  let stern = -1;
  let merk = 0;
  while (ti < t.length) {
    if (
      mi < m.length &&
      (m[mi] === '?' || falten(m[mi]!, grossKlein) === falten(t[ti]!, grossKlein))
    ) {
      mi++;
      ti++;
    } else if (mi < m.length && m[mi] === '*') {
      stern = mi;
      merk = ti;
      mi++;
    } else if (stern >= 0) {
      mi = stern + 1;
      merk++;
      ti = merk;
    } else {
      return false;
    }
  }
  while (mi < m.length && m[mi] === '*') mi++;
  return mi === m.length;
}

const hatPlatzhalter = (m: string) => m.includes('*') || m.includes('?');

function woerter(t: string[]): [number, number][] {
  const aus: [number, number][] = [];
  let start = -1;
  t.forEach((c, i) => {
    if (istWortzeichen(c)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      aus.push([start, i]);
      start = -1;
    }
  });
  if (start >= 0) aus.push([start, t.length]);
  return aus;
}

function fundstellen(
  m: string[],
  t: string[],
  grossKlein: boolean,
  ganzesWort: boolean,
): [number, number][] {
  const aus: [number, number][] = [];
  if (m.length === 0 || m.length > t.length) return aus;
  let i = 0;
  while (i + m.length <= t.length) {
    const ende = i + m.length;
    const passt = m.every((c, k) => falten(c, grossKlein) === falten(t[i + k]!, grossKlein));
    const grenzen = !ganzesWort || (!istWortzeichen(t[i - 1]) && !istWortzeichen(t[ende]));
    if (passt && grenzen) {
      aus.push([i, ende]);
      i = ende;
    } else {
      i++;
    }
  }
  return aus;
}

function treffer(
  muster: string,
  t: string[],
  grossKlein: boolean,
  ganzesWort: boolean,
): [number, number][] {
  const m = muster.trim();
  if (hatPlatzhalter(m)) {
    return woerter(t).filter(([a, b]) => globPasst(m, t.slice(a, b).join(''), grossKlein));
  }
  return fundstellen([...m], t, grossKlein, ganzesWort);
}

/** Löst ein Nachrichten-Auslöser aus? (wie `text::nachricht_passt`) */
export function nachrichtPasst(
  muster: string,
  modus: Mustermodus,
  grossKlein: boolean,
  text: string,
): boolean {
  const t = text.trim();
  const m = muster.trim();
  switch (modus) {
    case 'genau':
      return globPasst(m, t, grossKlein);
    case 'beginnt':
      return globPasst(`${m}*`, t, grossKlein);
    case 'wort':
      return treffer(m, [...t], grossKlein, true).length > 0;
    default:
      return hatPlatzhalter(m)
        ? globPasst(`*${m}*`, t, grossKlein)
        : fundstellen([...m], [...t], grossKlein, false).length > 0;
  }
}

const STAERKE: Record<FilterAktion, number> = {
  ersetzen: 1,
  markieren: 2,
  ausblenden: 3,
  blockieren: 4,
};

export interface Gefiltert {
  text: string;
  aktion: FilterAktion | null;
  treffer: string[];
}

/**
 * Wortfilter wie auf dem Server (für die Vorschau im Editor). Die eingebaute
 * Schimpfwortliste kennt nur der Server; sie lässt sich hier als `extra`
 * übergeben.
 */
export function wortfilterAnwenden(
  text: string,
  filter: Wortfilter[],
  extra: Wortfilter[] = [],
): Gefiltert {
  let zeichen = [...text];
  let aktion: FilterAktion | null = null;
  const getroffen: string[] = [];
  for (const f of [...filter, ...extra]) {
    const muster = f.muster.trim();
    if (!muster) continue;
    const stellen = treffer(muster, zeichen, f.grossKlein ?? false, f.ganzesWort ?? true);
    if (stellen.length === 0) continue;
    if (!getroffen.includes(muster)) getroffen.push(muster);
    if (aktion === null || STAERKE[f.aktion] > STAERKE[aktion]) aktion = f.aktion;
    if (f.aktion === 'ersetzen') {
      for (const [a, b] of [...stellen].reverse()) {
        const neu = f.ersatz ? [...f.ersatz] : Array.from({ length: b - a }, () => '*');
        zeichen = [...zeichen.slice(0, a), ...neu, ...zeichen.slice(b)];
      }
    }
  }
  return { text: zeichen.join(''), aktion, treffer: getroffen };
}

/* ---------- Platzhalter ---------------------------------------------------- */

/** Platzhalter, die der Assistent zum Einfügen anbietet. */
export const PLATZHALTER: { name: string; erklaerung: string }[] = [
  { name: '{name}', erklaerung: tr('Name der Person, die ausgelöst hat') },
  { name: '{datum}', erklaerung: tr('heutiges Datum') },
  { name: '{uhrzeit}', erklaerung: tr('aktuelle Uhrzeit') },
  { name: '{wochentag}', erklaerung: tr('heutiger Wochentag') },
  { name: '{chat}', erklaerung: tr('Name der Gruppe') },
  { name: '{args}', erklaerung: tr('was nach dem Befehl steht') },
  { name: '{ergebnis}', erklaerung: tr('Ergebnis von Würfeln, Zufall, Zählen') },
  { name: '{liste}', erklaerung: tr('die Anmeldeliste') },
  { name: '{anzahl}', erklaerung: tr('Einträge der Liste') },
  { name: '{zufall:a|b|c}', erklaerung: tr('zufällig eines davon') },
  { name: '{wert:name}', erklaerung: tr('eine gemerkte Variable') },
  { name: '{webhook.feld}', erklaerung: tr('ein Feld aus dem Webhook') },
  { name: '{termin.titel}', erklaerung: tr('Titel des Termins') },
  { name: '{termin.beginn}', erklaerung: tr('Beginn des Termins') },
  { name: '{umfrage.frage}', erklaerung: tr('Frage der Umfrage') },
  { name: '{umfrage.ergebnis}', erklaerung: tr('Stimmen je Antwort') },
  { name: '{umfrage.gewinner}', erklaerung: tr('Antwort mit den meisten Stimmen') },
  { name: '{ausgabe.titel}', erklaerung: tr('Titel der Ausgabe') },
  { name: '{ausgabe.betrag}', erklaerung: tr('Betrag der Ausgabe') },
  { name: '{ausgabe.von}', erklaerung: tr('wer bezahlt hat') },
  { name: '{spiel.gewinner}', erklaerung: tr('Gewinner der Partie') },
  { name: '{aufgabe.titel}', erklaerung: tr('Titel der Aufgabe') },
  { name: '{aufgabe.frist}', erklaerung: tr('Frist der Aufgabe') },
  { name: '{aufgabe.zustaendig}', erklaerung: tr('wer zuständig ist') },
  { name: '{aufgabe.erledigt_von}', erklaerung: tr('wer sie abgehakt hat') },
  { name: '{ausleihe.gegenstand}', erklaerung: tr('was ausgeliehen ist') },
  { name: '{ausleihe.menge}', erklaerung: tr('wie viele Stück') },
  { name: '{ausleihe.bis}', erklaerung: tr('Rückgabedatum') },
  { name: '{ausleihe.entleiher}', erklaerung: tr('wer es hat') },
  { name: '{beitrag.name}', erklaerung: tr('Name des Mitgliedsbeitrags') },
  { name: '{beitrag.zeitraum}', erklaerung: tr('Zeitraum des Beitrags, z. B. „Jan–Mär 2027“') },
  { name: '{beitrag.betrag}', erklaerung: tr('Betrag je Zeitraum') },
  { name: '{beitrag.faellig}', erklaerung: tr('Fälligkeitsdatum') },
  {
    name: '{offene_beitraege}',
    erklaerung: tr('wer noch offene Beiträge hat (Namen nur, wenn der Chat das zeigt)'),
  },
  { name: '{geburtstagskinder}', erklaerung: tr('wer heute Geburtstag hat') },
  { name: '{summe}', erklaerung: tr('Summe der Ausgaben im Monat') },
  { name: '{knopf}', erklaerung: tr('Beschriftung des gedrückten Knopfs') },
  { name: '{eintrag}', erklaerung: tr('aktueller Eintrag in „Für jeden“') },
  { name: '{nr}', erklaerung: tr('Nummer des Eintrags (ab 1)') },
];

/**
 * Füllt Platzhalter wie der Server: ein Durchgang (Eingesetztes wird nicht
 * erneut ausgewertet), Unbekanntes bleibt stehen, `{zufall:a|b}` wählt.
 */
export function platzhalterRendern(
  vorlage: string,
  nachschlagen: (schluessel: string) => string | undefined,
  zufall: (n: number) => number = (n) => Math.floor(Math.random() * n),
  max = 8000,
): string {
  let aus = '';
  let rest = vorlage;
  for (;;) {
    const start = rest.indexOf('{');
    if (start < 0) break;
    aus += rest.slice(0, start);
    const nach = rest.slice(start + 1);
    const ende = nach.indexOf('}');
    if (ende < 0 || ende > 300 || nach.slice(0, ende).includes('{')) {
      aus += '{';
      rest = nach;
      continue;
    }
    const inhalt = nach.slice(0, ende).trim();
    let ersatz: string | undefined;
    if (inhalt.startsWith('zufall:')) {
      const teile = inhalt
        .slice(7)
        .split('|')
        .map((t) => t.trim());
      ersatz = teile[Math.min(zufall(teile.length), teile.length - 1)];
    } else {
      ersatz = nachschlagen(inhalt);
    }
    aus += ersatz ?? `{${nach.slice(0, ende)}}`;
    rest = nach.slice(ende + 1);
  }
  aus += rest;
  return [...aus].slice(0, max).join('');
}

/** Beispielwerte für die Vorschau im Assistenten. */
export function beispielWerte(name: string): Record<string, string> {
  const jetzt = new Date();
  return {
    name,
    datum: jetzt.toLocaleDateString('de-DE'),
    uhrzeit: jetzt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
    wochentag: jetzt.toLocaleDateString('de-DE', { weekday: 'long' }),
    chat: tr('Gruppe'),
    args: '',
    ergebnis: '4',
    liste: `1. ${name}`,
    anzahl: '1',
    summe: '42,00 €',
    'termin.titel': tr('Training'),
    'termin.beginn': tr('Mo, 18:00'),
    'umfrage.frage': tr('Was machen wir?'),
    'umfrage.ergebnis': tr('Kino: 3, Wandern: 1'),
    'umfrage.gewinner': tr('Kino'),
    'ausgabe.titel': tr('Pizza'),
    'ausgabe.betrag': '24,50 €',
    'ausgabe.von': name,
    'spiel.gewinner': name,
    'aufgabe.titel': tr('Getränke kaufen'),
    'aufgabe.frist': '24.12.2026 18:00',
    'aufgabe.zustaendig': name,
    'aufgabe.erledigt_von': name,
    'ausleihe.gegenstand': tr('Beamer'),
    'ausleihe.menge': '1',
    'ausleihe.bis': '24.12.2026 18:00',
    'ausleihe.entleiher': name,
    'beitrag.name': tr('Mitgliedsbeitrag'),
    'beitrag.zeitraum': tr('Jan 2027'),
    'beitrag.betrag': '10,00 €',
    'beitrag.faellig': '01.01.2027',
    offene_beitraege: `• ${name}: 10,00 €`,
    geburtstagskinder: name,
  };
}

/* ---------- Klartext ------------------------------------------------------- */

const TAGE = [
  tr('Montag'),
  tr('Dienstag'),
  tr('Mittwoch'),
  tr('Donnerstag'),
  tr('Freitag'),
  tr('Samstag'),
  tr('Sonntag'),
];

function tageText(tage: number[]): string {
  const namen = [...tage].sort((a, b) => a - b).map((t) => TAGE[t - 1] ?? '?');
  if (namen.length === 7) return tr('Jeden Tag');
  if (namen.length === 1) return tr('Jeden {namen}', { namen: namen[0] });
  return tr('Jeden {namen} und {at}', { namen: namen.slice(0, -1).join(', '), at: namen.at(-1) });
}

function datumText(iso: string | null | undefined): string {
  if (!iso) return '?';
  const [j, m, t] = iso.split('-');
  return `${t}.${m}.${j}`;
}

/** „Jeden Montag um 18:00“, „Wenn jemand /würfeln schreibt“ … */
export function ausloeserText(a: Ausloeser): string {
  switch (a.art) {
    case 'nachricht': {
      const modus = a.modus ?? 'enthaelt';
      const wie =
        modus === 'genau'
          ? tr('genau')
          : modus === 'beginnt'
            ? tr('beginnend mit')
            : modus === 'wort'
              ? tr('mit dem Wort')
              : tr('mit');
      return tr('Wenn jemand eine Nachricht {wie} „{muster}“ schreibt', { wie, muster: a.muster });
    }
    case 'befehl':
      return tr('Wenn jemand /{replace} schreibt', { replace: a.befehl.replace(/^\//, '') });
    case 'zeitplan':
      switch (a.rhythmus) {
        case 'taeglich':
          return tr('Jeden Tag um {uhrzeit}', { uhrzeit: a.uhrzeit });
        case 'woechentlich':
          return tr('{tageText} um {uhrzeit}', {
            tageText: tageText(a.wochentage ?? []),
            uhrzeit: a.uhrzeit,
          });
        case 'monatlich':
          return tr('Jeden Monat am {tagImMonat}. um {uhrzeit}', {
            tagImMonat: a.tagImMonat ?? '?',
            uhrzeit: a.uhrzeit,
          });
        default:
          return tr('Am {datumText} um {uhrzeit}', {
            datumText: datumText(a.datum),
            uhrzeit: a.uhrzeit,
          });
      }
    case 'mitglied_neu':
      return tr('Wenn jemand neu in die Gruppe kommt');
    case 'mitglied_weg':
      return tr('Wenn jemand die Gruppe verlässt');
    case 'termin_angelegt':
      return tr('Wenn ein Termin angelegt wird');
    case 'termin_naht': {
      const m = a.minuten ?? 60;
      const wann =
        m % 1440 === 0
          ? tr('{m} Tag(e)', { m: m / 1440 })
          : m % 60 === 0
            ? tr('{m} Stunde(n)', { m: m / 60 })
            : tr('{m} Minuten', { m });
      return tr('{wann} vor einem Termin', { wann });
    }
    case 'umfrage_beendet':
      return tr('Wenn eine Umfrage endet');
    case 'ausgabe_angelegt':
      return tr('Wenn eine Ausgabe eingetragen wird');
    case 'spiel_beendet':
      return tr('Wenn eine Partie endet');
    case 'aufgabe_erstellt':
      return tr('Wenn eine Aufgabe angelegt wird');
    case 'aufgabe_erledigt':
      return tr('Wenn eine Aufgabe erledigt wird');
    case 'aufgabe_ueberfaellig':
      return tr('Wenn eine Aufgabe überfällig wird');
    case 'ausleihe_ueberfaellig':
      return tr('Wenn eine Ausleihe überfällig wird');
    case 'beitrag_faellig':
      return tr('Wenn ein Mitgliedsbeitrag fällig wird');
    case 'beitrag_ueberfaellig':
      return tr('Wenn ein Mitgliedsbeitrag überfällig ist');
    case 'monatsende':
      return tr('Am letzten Tag jedes Monats um {uhrzeit}', { uhrzeit: a.uhrzeit });
    case 'geburtstag':
      return tr('An Geburtstagen um {uhrzeit}', { uhrzeit: a.uhrzeit });
    case 'webhook':
      return tr('Wenn eine Meldung über den Webhook kommt');
    case 'spam':
      return tr('Wenn jemand {anzahl} Nachrichten in {sekunden} Sekunden schreibt', {
        anzahl: a.anzahl,
        sekunden: a.sekunden,
      });
    case 'knopf':
      return a.knopf?.trim()
        ? tr('Wenn jemand den Knopf „{knopf}“ drückt', { knopf: a.knopf.trim() })
        : tr('Wenn jemand einen Knopf des Bots drückt');
  }
}

export const ZEITRAUM_TEXT: Record<Zeitraum, string> = {
  stunde: tr('in dieser Stunde'),
  tag: tr('heute'),
  woche: tr('diese Woche'),
  monat: tr('diesen Monat'),
};

export const RECHEN_TEXT: Record<RechenArt, string> = {
  plus: '+',
  minus: '−',
  mal: '×',
  geteilt: '÷',
  rest: tr('% (Rest)'),
  runden: tr('runden'),
  min: tr('Minimum'),
  max: tr('Maximum'),
  abs: tr('Betrag'),
};

export const TEXT_ART_TEXT: Record<TextArt, string> = {
  teilen: tr('teilen'),
  ersetzen: tr('ersetzen'),
  laenge: tr('Länge'),
  gross: tr('GROSS'),
  klein: tr('klein'),
  wortanfang: tr('Wortanfang groß'),
  trimmen: tr('Leerzeichen am Rand weg'),
  teilstueck: tr('Teilstück'),
  zahl: tr('Zahl herausziehen'),
  anhaengen: tr('anhängen'),
};

export function bedingungText(b: Bedingung): string {
  switch (b.art) {
    case 'absender_admin':
      return b.ist === false ? tr('die Person kein Admin ist') : tr('die Person Admin ist');
    case 'uhrzeit':
      return tr('es zwischen {von} und {bis} Uhr ist', { von: b.von, bis: b.bis });
    case 'wochentag':
      return tr('heute {map} ist', { map: b.tage.map((t) => TAGE[t - 1]).join(tr(' oder ')) });
    case 'variable':
      return tr('„{name}“ gleich „{gleich}“ ist', { name: b.name, gleich: b.gleich });
    case 'zufall':
      return tr('der Zufall es will ({prozent} %)', { prozent: b.prozent });
    case 'nachricht':
      return b.modus === 'genau'
        ? tr('die Nachricht „{muster}“ genau ist', { muster: b.muster })
        : b.modus === 'beginnt'
          ? tr('die Nachricht „{muster}“ am Anfang hat', { muster: b.muster })
          : b.modus === 'wort'
            ? tr('die Nachricht „{muster}“ als Wort enthält', { muster: b.muster })
            : tr('die Nachricht „{muster}“ enthält', { muster: b.muster });
    case 'vergleich': {
      const links = QUELLE_TEXT[b.quelle](b.name ?? '');
      const op = VERGLEICH_TEXT[b.op];
      const wert = OHNE_WERT.has(b.op)
        ? ''
        : b.op === 'zwischen'
          ? tr(' {wert} und {bis}', { wert: b.wert ?? '', bis: b.bis ?? '' })
          : ` ${tr('„{name}“', { name: b.wert ?? '' })}`;
      return `${links} ${op}${wert}`.replace(/ ist ist/, ' ist');
    }
    case 'zaehler': {
      const op = { mindestens: tr('mindestens'), hoechstens: tr('höchstens'), gleich: tr('genau') }[
        b.op
      ];
      return tr('„{name}“ {ZEITRAUM_TEXT} {op} {anzahl}-mal gezählt wurde', {
        name: b.name,
        ZEITRAUM_TEXT: ZEITRAUM_TEXT[b.zeitraum],
        op,
        anzahl: b.anzahl,
      });
    }
  }
}

export const QUELLE_TEXT: Record<Quelle, (name: string) => string> = {
  text: () => tr('der Nachrichtentext'),
  args: () => tr('der Text nach dem Befehl'),
  arg: (n) => tr('Argument {n}', { n: n || '1' }),
  variable: (n) => tr('die Variable „{n}“', { n }),
  antwort: (n) => tr('die Antwort „{n}“', { n }),
  vorlage: (n) => tr('„{name}“', { name: n }),
};

export const VERGLEICH_TEXT: Record<Vergleich, string> = {
  gleich: tr('gleich'),
  ungleich: tr('ungleich'),
  enthaelt: tr('enthält'),
  enthaelt_nicht: tr('enthält nicht'),
  beginnt: tr('beginnt mit'),
  endet: tr('endet mit'),
  leer: tr('ist leer'),
  nicht_leer: tr('ist nicht leer'),
  zahl: tr('ist eine Zahl'),
  groesser: tr('grösser als'),
  kleiner: tr('kleiner als'),
  groesser_gleich: tr('grösser oder gleich'),
  kleiner_gleich: tr('kleiner oder gleich'),
  zwischen: tr('zwischen'),
  muster: tr('passt auf das Muster'),
};

const OHNE_WERT = new Set<Vergleich>(['leer', 'nicht_leer', 'zahl']);

/** Eine Zahl wie `3`, `-2,5` oder `1.75` – sonst `null` (wie `text::zahl`). */
export function zahlLesen(t: string): number | null {
  const s = t.trim().replace(',', '.');
  return /^[+-]?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/** Ein Vergleich wie im Server (`text::vergleich_gilt`). */
export function vergleichGilt(
  op: Vergleich,
  links: string,
  wert = '',
  bis = '',
  grossKlein = false,
): boolean {
  const f = (t: string) => (grossKlein ? t.trim() : t.trim().toLowerCase());
  const l = f(links);
  const w = f(wert);
  const zahlen = (): [number, number] | null => {
    const a = zahlLesen(links);
    const b = zahlLesen(wert);
    return a === null || b === null ? null : [a, b];
  };
  switch (op) {
    case 'gleich':
      return l === w;
    case 'ungleich':
      return l !== w;
    case 'enthaelt':
      return l.includes(w);
    case 'enthaelt_nicht':
      return !l.includes(w);
    case 'beginnt':
      return l.startsWith(w);
    case 'endet':
      return l.endsWith(w);
    case 'leer':
      return l === '';
    case 'nicht_leer':
      return l !== '';
    case 'zahl':
      return zahlLesen(links) !== null;
    case 'groesser':
    case 'kleiner':
    case 'groesser_gleich':
    case 'kleiner_gleich': {
      const z = zahlen();
      if (!z) return false;
      const [a, b] = z;
      return op === 'groesser'
        ? a > b
        : op === 'kleiner'
          ? a < b
          : op === 'groesser_gleich'
            ? a >= b
            : a <= b;
    }
    case 'zwischen': {
      const a = zahlLesen(links);
      const v = zahlLesen(wert);
      const b = zahlLesen(bis);
      return a !== null && v !== null && b !== null && v <= a && a <= b;
    }
    case 'muster':
      return globPasst(wert.trim(), links.trim(), grossKlein);
  }
}

const kurz = (t: string, n = 60) => {
  const z = [...t.replace(/\s+/g, ' ').trim()];
  return z.length > n ? `${z.slice(0, n - 1).join('')}…` : z.join('');
};

export function aktionText(a: AktionArt): string {
  switch (a.art) {
    case 'senden':
      return tr('sendet der Bot: „{kurz}“', { kurz: kurz(a.text) });
    case 'antworten':
      return tr('antwortet der Bot: „{kurz}“', { kurz: kurz(a.text) });
    case 'reagieren':
      return tr('reagiert der Bot mit {emoji}', { emoji: a.emoji });
    case 'umfrage':
      return tr('legt der Bot die Umfrage „{kurz}“ an', { kurz: kurz(a.frage, 40) });
    case 'termin':
      return tr('legt der Bot den Termin „{kurz}“ an', { kurz: kurz(a.titel, 40) });
    case 'erinnern':
      return tr('erinnert der Bot nach {inMinuten} Minuten: „{kurz}“', {
        inMinuten: a.inMinuten,
        kurz: kurz(a.text, 40),
      });
    case 'ausblenden':
      return tr('blendet der Bot die Nachricht aus');
    case 'markieren':
      return tr('markiert der Bot die Nachricht');
    case 'langsamer_modus':
      return tr('schaltet der Bot für {minuten} Minuten den langsamen Modus ({sekunden} s) ein', {
        minuten: a.minuten,
        sekunden: a.sekunden,
      });
    case 'warten':
      return tr('fragt der Bot „{kurz}“ und wartet auf die Antwort', { kurz: kurz(a.frage, 40) });
    case 'merken':
      return tr('merkt sich der Bot „{name}“', { name: a.name });
    case 'zaehlen':
      return (a.um ?? 1) >= 0
        ? tr('zählt der Bot „{name}“ hoch', { name: a.name })
        : tr('zählt der Bot „{name}“ herunter', { name: a.name });
    case 'liste':
      return {
        eintragen: tr('trägt der Bot die Person in „{name}“ ein', { name: a.name }),
        austragen: tr('trägt der Bot die Person aus „{name}“ aus', { name: a.name }),
        zeigen: tr('zeigt der Bot die Liste „{name}“', { name: a.name }),
        leeren: tr('leert der Bot die Liste „{name}“', { name: a.name }),
      }[a.tun];
    case 'wuerfeln':
      return tr('würfelt der Bot (W{seiten})', { seiten: a.seiten ?? 6 });
    case 'zufall':
      return (a.optionen?.length ?? 0) > 0
        ? tr('wählt der Bot zufällig aus {anzahl} Möglichkeiten', { anzahl: a.optionen!.length })
        : tr('wählt der Bot zufällig ein Mitglied');
    case 'ausgaben':
      return tr('fasst der Bot die Ausgaben des Monats zusammen');
    case 'http':
      return tr('ruft der Bot {kurz} auf', { kurz: kurz(a.url, 40) });
    case 'email': {
      const wem =
        a.an === 'alle'
          ? tr('allen Mitgliedern')
          : a.an === 'mitglieder'
            ? tr('{anzahl} Mitglied(ern)', { anzahl: a.mitglieder?.length ?? 0 })
            : tr('der Person');
      return tr('schickt der Bot {wem} eine E-Mail „{kurz}“', { wem, kurz: kurz(a.betreff, 40) });
    }
    case 'verzoegern':
      return tr('wartet der Bot {dauer} {EINHEIT_TEXT}', {
        dauer: a.dauer,
        EINHEIT_TEXT: EINHEIT_TEXT[a.einheit],
      });
    case 'verzweigen':
      return a.nicht
        ? tr('prüft der Bot, ob NICHT {bedingungText}', {
            bedingungText: bedingungText(a.bedingung),
          })
        : tr('prüft der Bot, ob {bedingungText}', { bedingungText: bedingungText(a.bedingung) });
    case 'knoepfe':
      return tr('sendet der Bot „{kurz}“ mit {anzahl} Knöpfen', {
        kurz: kurz(a.text, 30),
        anzahl: a.knoepfe.length,
      });
    case 'rechnen':
      return ['runden', 'abs'].includes(a.op)
        ? tr('rechnet der Bot: {RECHEN_TEXT} von {kurz}', {
            RECHEN_TEXT: RECHEN_TEXT[a.op],
            kurz: kurz(a.a, 20),
          })
        : tr('rechnet der Bot: {kurz} {RECHEN_TEXT} {kurz2}', {
            kurz: kurz(a.a, 20),
            RECHEN_TEXT: RECHEN_TEXT[a.op],
            kurz2: kurz(a.b ?? '', 20),
          });
    case 'abrufen':
      return tr('ruft der Bot Daten von {kurz} ab', { kurz: kurz(a.url, 40) });
    case 'text_bearbeiten':
      return tr('bearbeitet der Bot einen Text ({TEXT_ART_TEXT})', {
        TEXT_ART_TEXT: TEXT_ART_TEXT[a.op],
      });
    case 'zaehler':
      return tr('zählt der Bot „{name}“ {ZEITRAUM_TEXT}', {
        name: a.name,
        ZEITRAUM_TEXT: ZEITRAUM_TEXT[a.zeitraum],
      });
    case 'zufallsweiche':
      return tr('wählt der Bot zufällig einen von {anzahl} Wegen', { anzahl: a.gewichte.length });
    case 'fuer_jeden':
      return a.quelle === 'mitglieder'
        ? tr('geht der Bot alle Mitglieder Eintrag für Eintrag durch')
        : tr('geht der Bot „{name}“ Eintrag für Eintrag durch', { name: a.name ?? '' });
    case 'teilablauf':
      return tr('führt der Bot den Teilablauf „{teilablauf}“ aus', { teilablauf: a.teilablauf });
  }
}

export const EINHEIT_TEXT: Record<Zeiteinheit, string> = {
  sekunden: tr('Sekunden'),
  minuten: tr('Minuten'),
  stunden: tr('Stunden'),
  tage: tr('Tage'),
};

/** Die ganze Regel in einem Satz: „Jeden Montag um 18:00 sendet der Bot: …“ */
export function regelZusammenfassung(regel: Regel): string {
  const wenn = ausloeserText(regel.ausloeser);
  const und = (regel.bedingungen ?? []).map(bedingungText);
  const dann = regel.aktionen.map(aktionText);
  const bedingt = und.length > 0 ? tr(' (falls {und})', { und: und.join(tr(' und ')) }) : '';
  if (dann.length === 0) return `${wenn}${bedingt}.`;
  const [erste, ...weitere] = dann;
  const rest =
    weitere.length > 0
      ? tr(', danach {map}', { map: weitere.map((t) => t.replace(/ der Bot/, '')).join(', ') })
      : '';
  return `${wenn}${bedingt} ${erste}${rest}.`;
}

/** Eine freie Kennung wie `a3` für einen neuen Knoten. */
export function neueKennung(praefix: string, vorhanden: string[]): string {
  for (let i = 1; ; i++) {
    const id = `${praefix}${i}`;
    if (!vorhanden.includes(id)) return id;
  }
}

/** Auswahl im Assistenten: Auslöser mit Klartext und Voreinstellung. */
export const AUSLOESER_AUSWAHL: { art: AusloeserArt; label: string; neu: () => Ausloeser }[] = [
  {
    art: 'befehl',
    label: tr('Befehl wie /würfeln'),
    neu: () => ({ art: 'befehl', befehl: 'befehl' }),
  },
  {
    art: 'nachricht',
    label: tr('Nachricht enthält …'),
    neu: () => ({ art: 'nachricht', muster: 'hallo', modus: 'wort' }),
  },
  {
    art: 'zeitplan',
    label: tr('Zu einer Uhrzeit'),
    neu: () => ({
      art: 'zeitplan',
      rhythmus: 'woechentlich',
      uhrzeit: '18:00',
      wochentage: [1],
      zeitzone: 'Europe/Berlin',
    }),
  },
  { art: 'mitglied_neu', label: tr('Neues Mitglied'), neu: () => ({ art: 'mitglied_neu' }) },
  { art: 'mitglied_weg', label: tr('Mitglied verlässt'), neu: () => ({ art: 'mitglied_weg' }) },
  { art: 'termin_angelegt', label: tr('Termin angelegt'), neu: () => ({ art: 'termin_angelegt' }) },
  {
    art: 'termin_naht',
    label: tr('Termin naht'),
    neu: () => ({ art: 'termin_naht', minuten: 60 }),
  },
  { art: 'umfrage_beendet', label: tr('Umfrage beendet'), neu: () => ({ art: 'umfrage_beendet' }) },
  {
    art: 'ausgabe_angelegt',
    label: tr('Ausgabe eingetragen'),
    neu: () => ({ art: 'ausgabe_angelegt' }),
  },
  { art: 'spiel_beendet', label: tr('Spiel beendet'), neu: () => ({ art: 'spiel_beendet' }) },
  {
    art: 'aufgabe_erstellt',
    label: tr('Aufgabe angelegt'),
    neu: () => ({ art: 'aufgabe_erstellt' }),
  },
  {
    art: 'aufgabe_erledigt',
    label: tr('Aufgabe erledigt'),
    neu: () => ({ art: 'aufgabe_erledigt' }),
  },
  {
    art: 'aufgabe_ueberfaellig',
    label: tr('Aufgabe überfällig'),
    neu: () => ({ art: 'aufgabe_ueberfaellig' }),
  },
  {
    art: 'ausleihe_ueberfaellig',
    label: tr('Ausleihe überfällig'),
    neu: () => ({ art: 'ausleihe_ueberfaellig' }),
  },
  {
    art: 'beitrag_faellig',
    label: tr('Beitrag fällig'),
    neu: () => ({ art: 'beitrag_faellig' }),
  },
  {
    art: 'beitrag_ueberfaellig',
    label: tr('Beitrag überfällig'),
    neu: () => ({ art: 'beitrag_ueberfaellig' }),
  },
  {
    art: 'monatsende',
    label: tr('Monatsende'),
    neu: () => ({ art: 'monatsende', uhrzeit: '20:00', zeitzone: 'Europe/Berlin' }),
  },
  {
    art: 'geburtstag',
    label: tr('Geburtstag'),
    neu: () => ({ art: 'geburtstag', uhrzeit: '09:00', zeitzone: 'Europe/Berlin' }),
  },
  { art: 'webhook', label: tr('Webhook (von außen)'), neu: () => ({ art: 'webhook' }) },
  { art: 'spam', label: tr('Spam erkannt'), neu: () => ({ art: 'spam', anzahl: 6, sekunden: 15 }) },
  { art: 'knopf', label: tr('Knopf gedrückt'), neu: () => ({ art: 'knopf', knopf: '' }) },
];

/** Auswahl im Assistenten: Aktionen mit Klartext und Voreinstellung. */
export const AKTION_AUSWAHL: { art: AktionArt['art']; label: string; neu: () => AktionArt }[] = [
  {
    art: 'senden',
    label: tr('Nachricht senden'),
    neu: () => ({ art: 'senden', text: tr('Hallo {name}!') }),
  },
  {
    art: 'antworten',
    label: tr('Antworten'),
    neu: () => ({ art: 'antworten', text: tr('Danke, {name}!') }),
  },
  { art: 'reagieren', label: tr('Reagieren'), neu: () => ({ art: 'reagieren', emoji: '👍' }) },
  {
    art: 'umfrage',
    label: tr('Umfrage anlegen'),
    neu: () => ({
      art: 'umfrage',
      frage: tr('Wer ist dabei?'),
      optionen: [tr('Ja'), tr('Nein')],
      endetNachStunden: 24,
    }),
  },
  {
    art: 'termin',
    label: tr('Termin anlegen'),
    neu: () => ({ art: 'termin', titel: tr('Treffen'), inTagen: 1, uhrzeit: '18:00' }),
  },
  {
    art: 'erinnern',
    label: tr('Später erinnern'),
    neu: () => ({ art: 'erinnern', text: tr('Erinnerung!'), inMinuten: 60 }),
  },
  {
    art: 'warten',
    label: tr('Fragen und auf Antwort warten'),
    neu: () => ({ art: 'warten', frage: tr('Wie heisst du?'), variable: 'antwort', sekunden: 600 }),
  },
  {
    art: 'verzoegern',
    label: tr('Verzögerung (später weiter)'),
    neu: () => ({ art: 'verzoegern', dauer: 10, einheit: 'minuten' }),
  },
  {
    art: 'merken',
    label: tr('Wert merken'),
    neu: () => ({ art: 'merken', name: 'wert', wert: '{args}' }),
  },
  { art: 'zaehlen', label: tr('Zählen'), neu: () => ({ art: 'zaehlen', name: 'zaehler', um: 1 }) },
  {
    art: 'liste',
    label: tr('Anmeldeliste'),
    neu: () => ({ art: 'liste', name: 'teilnehmer', tun: 'eintragen' }),
  },
  {
    art: 'wuerfeln',
    label: tr('Würfeln'),
    neu: () => ({ art: 'wuerfeln', seiten: 6, text: tr('🎲 {name} würfelt eine {ergebnis}.') }),
  },
  {
    art: 'zufall',
    label: tr('Zufallsauswahl'),
    neu: () => ({ art: 'zufall', optionen: ['A', 'B'], text: '{ergebnis}' }),
  },
  { art: 'ausgaben', label: tr('Ausgaben zusammenfassen'), neu: () => ({ art: 'ausgaben' }) },
  { art: 'markieren', label: tr('Nachricht markieren'), neu: () => ({ art: 'markieren' }) },
  { art: 'ausblenden', label: tr('Nachricht ausblenden'), neu: () => ({ art: 'ausblenden' }) },
  {
    art: 'langsamer_modus',
    label: tr('Langsamer Modus'),
    neu: () => ({ art: 'langsamer_modus', sekunden: 30, minuten: 10 }),
  },
  {
    art: 'email',
    label: tr('E-Mail senden'),
    neu: () => ({
      art: 'email',
      betreff: tr('Nachricht aus {chat}'),
      text: tr('Hallo {name}!'),
      an: 'ausloeser',
    }),
  },
  {
    art: 'http',
    label: tr('Webhook aufrufen'),
    neu: () => ({ art: 'http', url: 'https://', text: '{text}' }),
  },
  {
    art: 'knoepfe',
    label: tr('Nachricht mit Knöpfen'),
    neu: () => ({
      art: 'knoepfe',
      text: tr('Was meinst du?'),
      knoepfe: [tr('Ja'), tr('Nein')],
      einmal: true,
    }),
  },
  {
    art: 'rechnen',
    label: tr('Rechnen'),
    neu: () => ({ art: 'rechnen', a: '{wert:punkte}', op: 'plus', b: '1', variable: 'punkte' }),
  },
  {
    art: 'text_bearbeiten',
    label: tr('Text bearbeiten'),
    neu: () => ({ art: 'text_bearbeiten', op: 'gross', text: '{args}' }),
  },
  {
    art: 'zaehler',
    label: tr('Zähler je Zeitraum'),
    neu: () => ({ art: 'zaehler', name: 'nutzung', zeitraum: 'tag', bereich: 'person' }),
  },
  {
    art: 'abrufen',
    label: tr('Daten abrufen'),
    neu: () => ({ art: 'abrufen', url: 'https://', pfad: '', variable: 'daten', bereich: 'lauf' }),
  },
  {
    art: 'zufallsweiche',
    label: tr('Zufallsweiche'),
    neu: () => ({ art: 'zufallsweiche', gewichte: [50, 50] }),
  },
  {
    art: 'fuer_jeden',
    label: tr('Für jeden Eintrag'),
    neu: () => ({ art: 'fuer_jeden', quelle: 'liste', name: 'teilnehmer' }),
  },
  {
    art: 'teilablauf',
    label: tr('Teilablauf ausführen'),
    neu: () => ({ art: 'teilablauf', teilablauf: 't1' }),
  },
];

/* ---------- Export und Import ---------------------------------------------- */

export const BOT_DATEI_FORMAT = 'initiative-bot';

/**
 * Ein Bot als Datei: Name, Vorlage und Regeln – ohne Zustand (Variablen,
 * Listen, Protokoll) und ohne Webhook-Geheimnis (das steht nie in den Regeln).
 */
export interface BotDatei {
  format: typeof BOT_DATEI_FORMAT;
  version: 1;
  name: string;
  vorlage: string | null;
  regeln: BotRegeln;
}

export function botDatei(bot: Pick<BotDto, 'name' | 'vorlage'> & { regeln: BotRegeln }): BotDatei {
  return {
    format: BOT_DATEI_FORMAT,
    version: 1,
    name: bot.name,
    vorlage: bot.vorlage,
    regeln: JSON.parse(JSON.stringify(bot.regeln)) as BotRegeln,
  };
}

/** Liest und prüft eine Bot-Datei vollständig (dieselbe Prüfung wie beim Anlegen). */
export function botDateiLesen(
  text: string,
): { ok: true; datei: BotDatei } | { ok: false; fehler: string } {
  let roh: unknown;
  try {
    roh = JSON.parse(text);
  } catch {
    return { ok: false, fehler: tr('Keine Bot-Datei (kein JSON)') };
  }
  const d = roh as Partial<BotDatei> | null;
  if (!d || typeof d !== 'object' || d.format !== BOT_DATEI_FORMAT) {
    return { ok: false, fehler: tr('Keine Bot-Datei') };
  }
  if (d.version !== 1) return { ok: false, fehler: tr('Unbekannte Fassung der Bot-Datei') };
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (!name || name.length > BOT_GRENZEN.name) {
    return { ok: false, fehler: tr('Name: 1 bis {name} Zeichen', { name: BOT_GRENZEN.name }) };
  }
  const fehler = regelnPruefen(d.regeln);
  if (fehler) return { ok: false, fehler };
  return {
    ok: true,
    datei: {
      format: BOT_DATEI_FORMAT,
      version: 1,
      name,
      vorlage: typeof d.vorlage === 'string' ? d.vorlage.slice(0, 40) : null,
      regeln: d.regeln as BotRegeln,
    },
  };
}
