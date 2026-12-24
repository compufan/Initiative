import { tr } from '../../../lib/sprache.js';

/**
 * Den Text-Export von WhatsApp lesen („Chat exportieren“ → `_chat.txt` bzw.
 * `WhatsApp-Chat mit X.txt`).
 *
 * Es gibt kein Format, nur Gewohnheiten – je nach Gerät, Sprache und
 * Version:
 *
 *   Android:  `12.03.24, 18:45 - Name: Text`
 *             `3/12/24, 6:45 PM - Name: Text`
 *   iOS:      `[12.03.24, 18:45:12] Name: Text`
 *             `[3/12/24, 6:45:12 PM] Name: Text`
 *
 * Dazu kommen unsichtbare Richtungszeichen (U+200E) vor Anhängen und
 * Systemzeilen, schmale geschützte Leerzeichen vor „PM“, Nachrichten über
 * mehrere Zeilen, Systemzeilen ohne Absender, ausgelassene Medien,
 * gelöschte und bearbeitete Nachrichten.
 *
 * Reine Funktion ohne Browser-Abhängigkeit – `parser.test.ts` hält jede
 * Variante mit einer Vorlage fest.
 */

export type WaArt = 'text' | 'system' | 'geloescht' | 'medienFehlen';

export interface WaNachricht {
  /** Stelle im Export, 0 … n-1 – der Schlüssel fürs Wiederaufnehmen. */
  index: number;
  /** Ortszeit des exportierenden Geräts. */
  zeit: Date;
  /** Name wie im Export; `null` bei Systemzeilen. */
  absender: string | null;
  text: string;
  art: WaArt;
  /** Dateiname eines Anhangs im ZIP. */
  anhang: string | null;
  bearbeitet: boolean;
}

export interface WaVerlauf {
  nachrichten: WaNachricht[];
  /** Alle Absender in der Reihenfolge ihres ersten Auftretens. */
  absender: string[];
  format: 'android' | 'ios';
  /** Zeilen vor der ersten erkannten Nachricht (z. B. ein Vorspann). */
  uebersprungen: number;
}

/** Richtungs- und Formatzeichen, die WhatsApp einstreut. */
const STEUERZEICHEN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** Schmale und geschützte Leerzeichen (vor „PM“, in Telefonnummern). */
const SONDERLEER = /[\u202f\u00a0\u2007]/g;

const DATUM = String.raw`(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})`;
const ZEIT = String.raw`(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s?([AaPp]\.?\s?[Mm]\.?|vorm\.|nachm\.))?`;
const IOS = new RegExp(String.raw`^\[${DATUM},?\s${ZEIT}\]\s?(.*)$`);
const ANDROID = new RegExp(String.raw`^${DATUM},?\s${ZEIT}\s[-–]\s(.*)$`);

interface Roh {
  a: string;
  b: string;
  c: string;
  trenner: string;
  stunde: number;
  minute: number;
  sekunde: number;
  ampm: string | undefined;
  rest: string;
  ios: boolean;
  /** iOS: Inhalt beginnt mit U+200E (Systemzeile oder Anhang). */
  markiert: boolean;
}

function kopfLesen(zeile: string, roh: string): Roh | null {
  const ios = IOS.exec(zeile);
  const treffer = ios ?? ANDROID.exec(zeile);
  if (!treffer) return null;
  return {
    a: treffer[1]!,
    trenner: treffer[2]!,
    b: treffer[3]!,
    c: treffer[4]!,
    stunde: Number(treffer[5]),
    minute: Number(treffer[6]),
    sekunde: treffer[7] ? Number(treffer[7]) : 0,
    ampm: treffer[8],
    rest: treffer[9] ?? '',
    ios: Boolean(ios),
    markiert: Boolean(ios) && /\]\s?(?:[^:\u200e]*:\s)?\u200e/.test(roh),
  };
}

type Reihenfolge = 'TMJ' | 'MTJ' | 'JMT';

/** Tag-Monat-Jahr oder Monat-Tag-Jahr? Entschieden über den ganzen Export. */
export function datumsReihenfolge(
  eintraege: { a: string; b: string; trenner: string; ampm?: string }[],
): Reihenfolge {
  if (eintraege.some((e) => e.a.length === 4)) return 'JMT';
  if (eintraege.length > 0 && eintraege.every((e) => e.trenner === '.')) return 'TMJ';
  if (eintraege.some((e) => Number(e.a) > 12)) return 'TMJ';
  if (eintraege.some((e) => Number(e.b) > 12)) return 'MTJ';
  return eintraege.some((e) => e.ampm) ? 'MTJ' : 'TMJ';
}

function zeitBauen(roh: Roh, reihe: Reihenfolge): Date | null {
  let jahr: number;
  let monat: number;
  let tag: number;
  if (reihe === 'JMT') {
    [jahr, monat, tag] = [Number(roh.a), Number(roh.b), Number(roh.c)];
  } else if (reihe === 'TMJ') {
    [tag, monat, jahr] = [Number(roh.a), Number(roh.b), Number(roh.c)];
  } else {
    [monat, tag, jahr] = [Number(roh.a), Number(roh.b), Number(roh.c)];
  }
  if (jahr < 100) jahr += 2000;
  let stunde = roh.stunde;
  if (roh.ampm) {
    const nachmittags = /^(p|nachm)/i.test(roh.ampm);
    if (nachmittags && stunde < 12) stunde += 12;
    if (!nachmittags && stunde === 12) stunde = 0;
  }
  if (monat < 1 || monat > 12 || tag < 1 || tag > 31 || stunde > 23 || roh.minute > 59) {
    return null;
  }
  const zeit = new Date(jahr, monat - 1, tag, stunde, roh.minute, roh.sekunde);
  // 31.2. wird sonst still zum 2.3.
  if (zeit.getMonth() !== monat - 1 || zeit.getDate() !== tag) return null;
  return zeit;
}

const GELOESCHT =
  /^(?:Diese Nachricht wurde gelöscht|Du hast diese Nachricht gelöscht|This message was deleted|You deleted this message)\.?$/i;
const BEARBEITET = /\s*<?(?:Diese Nachricht wurde bearbeitet|This message was edited)\.?>?\s*$/i;
const ANHANG_IOS =
  /<(?:angehängt|attached|anexo|allegato|pièce jointe|bijgevoegd|anexado):\s*([^>]+)>/i;
const ANHANG_ANDROID =
  /^(.+?\.[A-Za-z0-9]{1,6})\s\((?:Datei angehängt|file attached|archivo adjunto|arquivo anexado|file allegato|fichier joint|bestand bijgevoegd)\)$/i;
const AUSGELASSEN_ANDROID = /^<(?:Medien ausgelassen|Media omitted|Medien weggelassen)>$/i;
const AUSGELASSEN_IOS =
  /(?:^|\s)(?:Bild|Foto|Video|Audio|Sticker|GIF|Dokument|Kontaktkarte|image|video|audio|sticker|GIF|document|Contact card) (?:weggelassen|ausgelassen|omitted)$/i;

const NUTZERINHALT =
  /^(?:POLL|UMFRAGE|ABSTIMMUNG|Standort|Live-Standort|location|live location|Kontaktkarte|vCard)\b/i;

/** Was nach „Name: “ steht – Systemzeile, Anhang, gelöscht …? */
function inhaltDeuten(
  textRoh: string,
  markiert: boolean,
): Pick<WaNachricht, 'text' | 'art' | 'anhang' | 'bearbeitet'> {
  let text = textRoh;
  let bearbeitet = false;
  if (BEARBEITET.test(text)) {
    bearbeitet = true;
    text = text.replace(BEARBEITET, '');
  }
  const getrimmt = text.trim();

  if (GELOESCHT.test(getrimmt)) {
    return {
      text: tr('Diese Nachricht wurde gelöscht.'),
      art: 'geloescht',
      anhang: null,
      bearbeitet,
    };
  }
  const ios = ANHANG_IOS.exec(text);
  if (ios) {
    const rest = text.replace(ANHANG_IOS, '').trim();
    return { text: rest, art: 'text', anhang: ios[1]!.trim(), bearbeitet };
  }
  const [ersteZeile = '', ...weitere] = text.split('\n');
  const android = ANHANG_ANDROID.exec(ersteZeile.trim());
  if (android) {
    return { text: weitere.join('\n').trim(), art: 'text', anhang: android[1]!.trim(), bearbeitet };
  }
  if (AUSGELASSEN_ANDROID.test(getrimmt) || AUSGELASSEN_IOS.test(getrimmt)) {
    const vorne = getrimmt
      .replace(AUSGELASSEN_ANDROID, '')
      .replace(AUSGELASSEN_IOS, '')
      .replace(/\s*•\s*$/, '')
      .trim();
    return {
      text: vorne
        ? tr('{vorne} – Medien nicht im Export', { vorne })
        : tr('Medien nicht im Export'),
      art: 'medienFehlen',
      anhang: null,
      bearbeitet,
    };
  }
  // iOS setzt U+200E vor Systemzeilen – aber auch vor Umfragen und Standorten,
  // die gehören dem Absender. Anhänge und Ausgelassenes sind oben schon weg.
  const system = markiert && !NUTZERINHALT.test(getrimmt);
  return { text, art: system ? 'system' : 'text', anhang: null, bearbeitet };
}

/** Sieht dieser „Name“ nach einer Systemzeile mit Doppelpunkt aus? */
function istSystemName(name: string): boolean {
  return (
    name.length > 60 || /["„“”«»]/.test(name) || /\s(?:hat|hast|has|have|wurde|was)\s/.test(name)
  );
}

export function exportLesen(inhalt: string): WaVerlauf {
  const zeilen = inhalt.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const roh: Roh[] = [];
  let uebersprungen = 0;
  for (const zeileRoh of zeilen) {
    const zeile = zeileRoh.replace(STEUERZEICHEN, '').replace(SONDERLEER, ' ');
    const kopf = kopfLesen(zeile, zeileRoh.replace(SONDERLEER, ' '));
    if (kopf) {
      roh.push(kopf);
    } else if (roh.length > 0) {
      roh[roh.length - 1]!.rest += `\n${zeile}`;
    } else if (zeile.trim()) {
      uebersprungen += 1;
    }
  }

  const reihe = datumsReihenfolge(roh);
  const nachrichten: WaNachricht[] = [];
  const absender: string[] = [];
  const bekannt = new Set<string>();
  for (const eintrag of roh) {
    const zeit = zeitBauen(eintrag, reihe);
    if (!zeit) {
      // Kein gültiges Datum: dann war es wohl doch Text der vorigen Nachricht.
      const vorige = nachrichten[nachrichten.length - 1];
      if (vorige) vorige.text += `\n${eintrag.rest}`;
      continue;
    }
    const stelle = eintrag.rest.indexOf(': ');
    let name: string | null = stelle > 0 ? eintrag.rest.slice(0, stelle).trim() : null;
    let textRoh = stelle > 0 ? eintrag.rest.slice(stelle + 2) : eintrag.rest;
    if (name && !eintrag.ios && istSystemName(name)) {
      name = null;
      textRoh = eintrag.rest;
    }
    const gedeutet = name
      ? inhaltDeuten(textRoh, eintrag.markiert)
      : { text: textRoh.trim(), art: 'system' as const, anhang: null, bearbeitet: false };
    // iOS: Systemzeilen stehen unter dem Gruppennamen – der ist kein Absender.
    const istSystem = gedeutet.art === 'system';
    const wer = istSystem ? null : name;
    if (wer && !bekannt.has(wer)) {
      bekannt.add(wer);
      absender.push(wer);
    }
    nachrichten.push({
      index: nachrichten.length,
      zeit,
      absender: wer,
      text: istSystem ? gedeutet.text.trim() : gedeutet.text.replace(/\s+$/, ''),
      art: gedeutet.art,
      anhang: gedeutet.anhang,
      bearbeitet: gedeutet.bearbeitet,
    });
  }

  return {
    nachrichten,
    absender,
    format: roh.some((e) => e.ios) ? 'ios' : 'android',
    uebersprungen,
  };
}

/** „WhatsApp Chat with Verein.zip“ → „Verein“ (für einen neuen Chat). */
export function chatNameAusDatei(dateiname: string): string | null {
  const ohne = dateiname.replace(/\.(zip|txt)$/i, '').trim();
  const treffer =
    /^WhatsApp[- ]Chat (?:mit|with|con|avec|met|com) (.+)$/i.exec(ohne) ??
    /^WhatsApp[- ]Chat - (.+)$/i.exec(ohne);
  const name = treffer?.[1]?.replace(/\s*\(\d+\)$/, '').trim();
  return name || null;
}

/** Welche Art von Anhang ist diese Datei? (Für Typ und Darstellung.) */
export function anhangArt(dateiname: string): 'image' | 'video' | 'audio' | 'file' {
  const endung = (dateiname.split('.').pop() ?? '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif'].includes(endung)) {
    return 'image';
  }
  if (['mp4', 'm4v', 'mov', 'webm', 'mkv', '3gp'].includes(endung)) return 'video';
  if (['opus', 'ogg', 'mp3', 'm4a', 'aac', 'wav', 'amr'].includes(endung)) return 'audio';
  return 'file';
}
