/**
 * Einen WhatsApp-Export in einen Chat übernehmen.
 *
 * Ablauf: Datei lesen (ZIP oder `.txt`) → Absender zuordnen → in Paketen
 * hochladen. Medien gehen über den gewohnten Upload-Weg (große in Stücken,
 * Bilder verkleinert wie sonst auch); dann geht das Paket mit den
 * Anhang-Kennungen an den Server, der es ganz oder gar nicht schreibt.
 *
 * Wiederaufnehmen: Die Import-Kennung hängt am Inhalt des Exports und am
 * Ziel-Chat. Ein zweiter Anlauf mit derselben Datei fragt den Server, bis
 * wohin er schon steht, und lädt nur den Rest – auch die Medien.
 */
import { ALLOWED_MIME, type AttachmentKind } from '@initiative/shared';
import { request } from '../../../lib/api.js';
import { prepareImage, uploadBlob, videoPreview, waveformFromBlob } from '../../../lib/upload.js';
import { maxUploadBytesFuer } from '../../../lib/uploadGrenzen.js';
import { kindForFile, mimeForFile } from '../../media/helpers.js';
import { exportLesen, type WaNachricht, type WaVerlauf } from './parser.js';
import { grundname, zipAuspacken, zipVerzeichnis, type ZipEintrag } from './zip.js';
import { tr } from '../../../lib/sprache.js';

/** So lang darf eine Nachricht sein (`MESSAGE_BODY_MAX` im Server). */
export const TEXT_MAX = 8000;
/** Nachrichten je Paket – und höchstens so viele Bytes Text darin. */
export const PAKET_ANZAHL = 200;
export const PAKET_BYTES = 1_000_000;

export interface ImportQuelle {
  dateiname: string;
  verlauf: WaVerlauf;
  /** Medien im ZIP nach Dateiname. */
  medien: Map<string, ZipEintrag>;
  zip: Blob | null;
  /** SHA-256 des Textes – Grundlage der Import-Kennung. */
  pruefsumme: string;
}

async function sha256Hex(text: string): Promise<string> {
  const summe = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(summe)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Den Export lesen – ZIP aus „Chat exportieren“ oder die nackte Textdatei. */
export async function quelleLesen(datei: File): Promise<ImportQuelle> {
  const istZip =
    /\.zip$/i.test(datei.name) ||
    datei.type.includes('zip') ||
    (await datei.slice(0, 4).text()) === 'PK\u0003\u0004';
  let text: string;
  let zip: Blob | null = null;
  const medien = new Map<string, ZipEintrag>();
  if (istZip) {
    const eintraege = await zipVerzeichnis(datei);
    const texte = eintraege.filter((e) => /\.txt$/i.test(e.name));
    const chat =
      texte.find((e) => grundname(e.name) === '_chat.txt') ??
      texte.find((e) => /^WhatsApp/i.test(grundname(e.name))) ??
      texte[0];
    if (!chat) throw new Error(tr('Im ZIP liegt kein Chatverlauf (_chat.txt).'));
    text = await (await zipAuspacken(datei, chat)).text();
    for (const eintrag of eintraege) {
      if (eintrag !== chat) medien.set(grundname(eintrag.name), eintrag);
    }
    zip = datei;
  } else {
    text = await datei.text();
  }
  const verlauf = exportLesen(text);
  if (verlauf.nachrichten.length === 0) {
    throw new Error(tr('In dieser Datei wurde kein WhatsApp-Verlauf erkannt.'));
  }
  return { dateiname: datei.name, verlauf, medien, zip, pruefsumme: await sha256Hex(text) };
}

/** Die Import-Kennung: gleiche Datei, gleicher Chat → gleiche Kennung. */
export async function importKennung(pruefsumme: string, conversationId: string): Promise<string> {
  const hex = await sha256Hex(`${pruefsumme}:${conversationId}`);
  // Als UUID (Version 8 – „eigenes Verfahren“), damit der Server sie als Kennung nimmt.
  const v = `8${hex.slice(13, 16)}`;
  const variante = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${v}-${variante}-${hex.slice(20, 32)}`;
}

/**
 * Wer im Export wer ist: WhatsApp-Name → Mitglied (`userId`) oder `null` =
 * nicht zugeordnet. Gilt nur für Namen, die der Server noch nicht kennt –
 * danach ändert man es in der Chat-Info unter „WhatsApp-Import“.
 */
export type Zuordnung = Record<string, string | null>;

/**
 * Vorschlag: gleicher Name (ohne Groß/klein und Leerzeichen) → dieses Mitglied.
 * Jede Person höchstens einmal – der erste passende Name bekommt sie.
 */
export function zuordnungVorschlagen(
  absender: string[],
  mitglieder: { userId: string; namen: string[] }[],
): Zuordnung {
  const einfach = (s: string) => s.toLocaleLowerCase('de').replace(/\s+/g, '');
  const ergebnis: Zuordnung = {};
  const vergeben = new Set<string>();
  for (const name of absender) {
    const treffer = mitglieder.find(
      (m) => !vergeben.has(m.userId) && m.namen.some((n) => n && einfach(n) === einfach(name)),
    );
    if (treffer) vergeben.add(treffer.userId);
    ergebnis[name] = treffer?.userId ?? null;
  }
  return ergebnis;
}

export interface ImportEintrag {
  index: number;
  zeit: string;
  userId?: string;
  name?: string;
  text?: string;
  art: WaNachricht['art'];
  anhangId?: string;
  bearbeitet?: boolean;
}

/** Eine Nachricht des Exports als Eintrag fürs Paket (ohne Anhang). */
export function eintragBauen(nachricht: WaNachricht, zuordnung: Zuordnung): ImportEintrag {
  const eintrag: ImportEintrag = {
    index: nachricht.index,
    zeit: nachricht.zeit.toISOString(),
    art: nachricht.art,
  };
  if (nachricht.absender) {
    eintrag.name = nachricht.absender.slice(0, 100);
    const person = zuordnung[nachricht.absender];
    if (person) eintrag.userId = person;
  }
  let text = nachricht.text;
  if (text.length > TEXT_MAX) text = `${text.slice(0, TEXT_MAX - 1)}…`;
  if (text) eintrag.text = text;
  if (nachricht.bearbeitet) eintrag.bearbeitet = true;
  return eintrag;
}

/** Die Nachrichten in Pakete teilen – nach Anzahl und Textmenge. */
export function paketeBilden<T extends { text?: string }>(
  eintraege: T[],
  anzahl = PAKET_ANZAHL,
  maxBytes = PAKET_BYTES,
): T[][] {
  const pakete: T[][] = [];
  let aktuell: T[] = [];
  let bytes = 0;
  for (const eintrag of eintraege) {
    const groesse = (eintrag.text?.length ?? 0) * 3 + 200;
    if (aktuell.length > 0 && (aktuell.length >= anzahl || bytes + groesse > maxBytes)) {
      pakete.push(aktuell);
      aktuell = [];
      bytes = 0;
    }
    aktuell.push(eintrag);
    bytes += groesse;
  }
  if (aktuell.length > 0) pakete.push(aktuell);
  return pakete;
}

export const importApi = {
  stand: (conversationId: string, importId: string) =>
    request<{
      importId: string;
      anzahl: number;
      letzterIndex: number | null;
      /** Wie die Namen eines schon begonnenen Imports jetzt zugeordnet sind. */
      zuordnung?: Record<string, string | null>;
    }>('GET', `/conversations/${conversationId}/whatsapp-import/${importId}`),
  paket: (conversationId: string, importId: string, nachrichten: ImportEintrag[]) =>
    request<{ angelegt: number; vorhanden: number; letzterIndex: number | null }>(
      'POST',
      `/conversations/${conversationId}/whatsapp-import`,
      { body: { importId, nachrichten }, timeoutMs: 120_000 },
    ),
};

export interface Fortschritt {
  erledigt: number;
  gesamt: number;
  /** Gerade hochgeladene Datei. */
  datei?: string;
}

export interface ImportErgebnis {
  angelegt: number;
  /** Medien, die nicht übernommen wurden (fehlen im ZIP, zu groß …). */
  ohneMedien: string[];
  /** Schon früher importiert – übersprungen. */
  schonDa: number;
}

/** Einen Anhang aus dem ZIP hochladen – mit Art, Vorschau und Größen wie sonst. */
async function anhangHochladen(quelle: ImportQuelle, name: string): Promise<string> {
  const eintrag = quelle.medien.get(name) ?? findeOhneGross(quelle.medien, name);
  if (!eintrag || !quelle.zip) throw new Error(tr('fehlt im Export'));
  const roh = await zipAuspacken(quelle.zip, eintrag);
  const datei = new File([roh], name);
  let kind: AttachmentKind = kindForFile(datei);
  const mime = mimeForFile(datei);
  if (kind !== 'file' && !ALLOWED_MIME[kind]?.includes(mime)) kind = 'file';
  if (datei.size > maxUploadBytesFuer(kind)) throw new Error(tr('zu groß'));
  const typ = new File([roh], name, { type: mime });

  const bild = kind === 'image' ? await prepareImage(typ).catch(() => null) : null;
  const video = kind === 'video' ? await videoPreview(typ).catch(() => null) : null;
  const welle = kind === 'audio' ? await waveformFromBlob(typ).catch(() => undefined) : undefined;
  const anhang = await uploadBlob({
    kind,
    mime: bild?.mime ?? mime,
    fileName: name,
    blob: bild?.blob ?? typ,
    width: bild?.width ?? video?.width,
    height: bild?.height ?? video?.height,
    durationMs: video?.durationMs,
    waveform: welle,
    previewDataUrl: bild?.previewDataUrl ?? video?.previewDataUrl,
  });
  return anhang.id;
}

function findeOhneGross(medien: Map<string, ZipEintrag>, name: string): ZipEintrag | undefined {
  const klein = name.toLowerCase();
  for (const [schluessel, eintrag] of medien)
    if (schluessel.toLowerCase() === klein) return eintrag;
  return undefined;
}

/** Der ganze Import – setzt fort, wo ein früherer Anlauf aufgehört hat. */
export async function importieren(optionen: {
  conversationId: string;
  quelle: ImportQuelle;
  zuordnung: Zuordnung;
  onFortschritt?: (fortschritt: Fortschritt) => void;
  signal?: AbortSignal;
}): Promise<ImportErgebnis> {
  const { conversationId, quelle, zuordnung, onFortschritt, signal } = optionen;
  const importId = await importKennung(quelle.pruefsumme, conversationId);
  const stand = await importApi.stand(conversationId, importId);
  const ab = (stand.letzterIndex ?? -1) + 1;
  const offen = quelle.verlauf.nachrichten.filter((n) => n.index >= ab);
  const gesamt = quelle.verlauf.nachrichten.length;
  const ergebnis: ImportErgebnis = { angelegt: 0, ohneMedien: [], schonDa: ab };
  let erledigt = ab;
  onFortschritt?.({ erledigt, gesamt });

  const nachIndex = new Map(offen.map((n) => [n.index, n]));
  const pakete = paketeBilden(offen.map((n) => eintragBauen(n, zuordnung)));
  for (const paket of pakete) {
    if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    for (const eintrag of paket) {
      const anhang = nachIndex.get(eintrag.index)?.anhang;
      if (!anhang) continue;
      onFortschritt?.({ erledigt, gesamt, datei: anhang });
      try {
        eintrag.anhangId = await anhangHochladen(quelle, anhang);
      } catch (fehler) {
        if (signal?.aborted) throw fehler;
        // Die Nachricht bleibt – mit einem Hinweis statt des Anhangs.
        ergebnis.ohneMedien.push(anhang);
        const grund = fehler instanceof Error ? fehler.message : tr('nicht übernommen');
        const hinweis = `📎 ${anhang} (${grund})`;
        eintrag.text = (eintrag.text ? `${eintrag.text}\n${hinweis}` : hinweis).slice(0, TEXT_MAX);
        eintrag.art = 'medienFehlen';
      }
    }
    const antwort = await importApi.paket(conversationId, importId, paket);
    ergebnis.angelegt += antwort.angelegt;
    erledigt += paket.length;
    onFortschritt?.({ erledigt, gesamt });
  }
  return ergebnis;
}
