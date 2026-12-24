/**
 * Dateien in verschlüsselten Chats.
 *
 * Senden: Jede Datei bekommt einen eigenen Schlüssel und geht nur
 * verschlüsselt zum Server – als undurchsichtige Datei (`file`,
 * `application/octet-stream`, ohne Vorschau). Was sie wirklich ist (Art,
 * Typ, Name, Maße, Dauer, Wellenform, das Vorschaubild) und ihr Schlüssel
 * stehen im Geheimtext der Nachricht (`meta.e2eDateien`). Der Server hält
 * genau EIN Objekt – verschlüsselt; Auslagern auf die Storage Box bewegt
 * nur undurchsichtige Bytes.
 *
 * Anzeigen: Nach dem Entschlüsseln der Nachricht bekommt jeder Anhang seine
 * echten Angaben zurück und die Adresse `/e2e-medien/<id>?q=…&t=…`. Der
 * Service Worker holt dort den Geheimtext (über seinen Medienspeicher) und
 * gibt die entschlüsselte Datei heraus – Bilder, Videos, Downloads und die
 * Galerie funktionieren damit ohne eigene Wege. Ohne Service Worker
 * (erster Aufruf) macht das Gerät aus Bildern direkt Blob-Adressen.
 */
import type { AttachmentDto } from '@initiative/shared';
import type { OutboxAttachment, OutboxEntry } from '../db.js';
import { standImSpeicher, standLaden } from './chats.js';
import {
  b64,
  dateiEntschluesseln,
  dateischluessel,
  dateischluesselErzeugen,
  dateiVerschluesseln,
  unb64,
} from './krypto.js';
import { e2eAnzeigbar } from './pushOeffnen.js';
import { geheimAblegen, geheimLesen } from './schluesselbund.js';
import { beimSperrenAufraeumen, istImTresor, tresorDateien } from './tresorSpeicher.js';
import { tr } from '../sprache.js';

/** Was im Geheimtext je Datei steht. */
export interface E2eDatei {
  id: string;
  /** Dateischlüssel, base64url. */
  k: string;
  kind: AttachmentDto['kind'];
  mime: string;
  name: string | null;
  size: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  waveform?: number[] | null;
  previewDataUrl?: string | null;
  /** Notizen (Migration 0116): Titel und Text – nur hier, nie beim Server. */
  titel?: string | null;
  notiz?: string | null;
}

type MitE2e = OutboxAttachment & { e2e?: Omit<E2eDatei, 'id'> };

export const E2E_DATEINAME = 'verschluesselt.bin';

async function chatVerschluesselt(conversationId: string): Promise<boolean> {
  const stand = standImSpeicher(conversationId) ?? (await standLaden(conversationId));
  return stand.an;
}

/**
 * Vor dem Hochladen: in einem verschlüsselten Chat jede noch nicht
 * hochgeladene Datei verschlüsseln. `true`, wenn der Chat verschlüsselt ist.
 * Der Schlüssel bleibt am Outbox-Eintrag, damit ein Neuversuch dieselben
 * Bytes erzeugt (und ein großer Upload fortgesetzt werden kann).
 */
export async function anhaengeVorbereiten(entry: OutboxEntry): Promise<boolean> {
  if (entry.pendingAttachments.length === 0) return false;
  if (!(await chatVerschluesselt(entry.conversationId))) return false;
  for (const roh of entry.pendingAttachments) {
    const a = roh as MitE2e;
    if (a.blobFehlt) continue;
    let schluessel: CryptoKey;
    if (a.e2e) {
      if (a.mime === 'application/octet-stream' && a.fileName === E2E_DATEINAME) continue;
      schluessel = await dateischluessel(unb64(a.e2e.k));
    } else {
      const neu = await dateischluesselErzeugen();
      schluessel = neu.schluessel;
      a.e2e = {
        k: b64(neu.roh),
        kind: a.kind,
        mime: a.mime,
        name: a.fileName,
        size: a.blob.size,
        width: a.width ?? null,
        height: a.height ?? null,
        durationMs: a.durationMs ?? null,
        waveform: a.waveform ?? null,
        previewDataUrl: a.previewDataUrl ?? null,
      };
    }
    if (a.hochgeladenId) continue;
    a.blob = await dateiVerschluesseln(schluessel, a.blob);
    a.kind = 'file';
    a.mime = 'application/octet-stream';
    a.fileName = E2E_DATEINAME;
    a.width = undefined;
    a.height = undefined;
    a.durationMs = undefined;
    a.waveform = undefined;
    a.previewDataUrl = undefined;
  }
  return true;
}

/**
 * „Unverschlüsselt senden“, nachdem die Verschlüsselung ausgeschaltet wurde:
 * schon verschlüsselte Anhänge wieder in ihre ursprüngliche Form (und noch
 * einmal hochladen – was oben liegt, kann ohne Schlüssel niemand lesen),
 * Angaben, die es nur verschlüsselt gibt, in ihre Klartext-Form.
 */
export async function alsKlartext(entry: OutboxEntry): Promise<void> {
  const metadata = { ...(entry.metadata as Record<string, unknown>) };
  const sticker = metadata.sticker as { id?: unknown } | undefined;
  if (sticker && typeof sticker.id === 'string') {
    // Ein Sticker reist sonst als Kennung, das Bild hat der Server schon.
    metadata.stickerId = sticker.id;
    entry.pendingAttachments = [];
  }
  delete metadata.sticker;
  delete metadata.kontaktProfil;
  entry.metadata = metadata as OutboxEntry['metadata'];
  for (const roh of entry.pendingAttachments) {
    const a = roh as MitE2e;
    if (!a.e2e) continue;
    const verschluesselt = a.mime === 'application/octet-stream' && a.fileName === E2E_DATEINAME;
    if (verschluesselt && !a.blobFehlt) {
      a.blob = await dateiEntschluesseln(await dateischluessel(unb64(a.e2e.k)), a.blob, a.e2e.mime);
    }
    a.kind = a.e2e.kind as OutboxAttachment['kind'];
    a.mime = a.e2e.mime;
    a.fileName = a.e2e.name ?? tr('Datei');
    a.width = a.e2e.width ?? undefined;
    a.height = a.e2e.height ?? undefined;
    a.durationMs = a.e2e.durationMs ?? undefined;
    a.waveform = a.e2e.waveform ?? undefined;
    a.previewDataUrl = a.e2e.previewDataUrl ?? undefined;
    a.hochgeladenId = undefined;
    a.stueckSitzung = undefined;
    delete a.e2e;
  }
}

/** Nach dem Hochladen: die Angaben für den Geheimtext der Nachricht. */
export function e2eDateienFuer(entry: OutboxEntry): E2eDatei[] {
  const liste: E2eDatei[] = [];
  for (const roh of entry.pendingAttachments) {
    const a = roh as MitE2e;
    if (a.e2e && a.hochgeladenId) liste.push({ id: a.hochgeladenId, ...a.e2e });
  }
  return liste;
}

/** Wie die Nachricht heißt, wenn sie Dateien trägt (für Vorschau und Filter). */
export function e2eAdresse(datei: E2eDatei, quelle: string): string {
  const q = new URLSearchParams({ q: quelle, t: datei.mime });
  return `/e2e-medien/${datei.id}?${q.toString()}`;
}

/**
 * Blob-Adressen je Datei: Dieselbe Datei kommt mit jeder Antwort wieder
 * (Listen, Echtzeit). Ohne Merken entstünde jedes Mal eine neue Adresse und
 * das entschlüsselte Bild bliebe für die Sitzung im Speicher liegen.
 */
const blobAdressen = new Map<string, string>();

function blobAdresse(datei: E2eDatei, klar: Blob): string {
  const k = `${datei.id}|${datei.k}`;
  const da = blobAdressen.get(k);
  if (da) return da;
  const url = URL.createObjectURL(klar);
  blobAdressen.set(k, url);
  return url;
}

/** Tresor gesperrt: seine Blob-Adressen freigeben – der Rest bleibt. */
beimSperrenAufraeumen(() => {
  const ids = tresorDateien();
  for (const [k, url] of blobAdressen) {
    if (ids.has(k.split('|')[0])) {
      URL.revokeObjectURL(url);
      blobAdressen.delete(k);
    }
  }
});

/** Abmelden: alle Blob-Adressen freigeben. */
export function blobAdressenFreigeben(): void {
  for (const url of blobAdressen.values()) URL.revokeObjectURL(url);
  blobAdressen.clear();
}

/**
 * Einen Anhang nach dem Entschlüsseln zurückverwandeln: echte Angaben,
 * Adresse über den Service Worker, Schlüssel in den Schlüsselbund.
 */
export async function anhangOeffnen(anhang: AttachmentDto, datei: E2eDatei): Promise<void> {
  const quelle = anhang.url.startsWith('/e2e-medien/')
    ? (new URLSearchParams(anhang.url.split('?')[1]).get('q') ?? anhang.url)
    : anhang.url;
  // Tresordateien: nie in die Ablage, nie zum Service Worker (tresorSpeicher.ts).
  const tresor = istImTresor(datei.id);
  if (!tresor) {
    await geheimAblegen(`datei:${datei.id}`, unb64(datei.k)).catch(() => undefined);
    await geheimAblegen(
      `dateimeta:${datei.id}`,
      new TextEncoder().encode(JSON.stringify(datei)),
    ).catch(() => undefined);
  }
  anhang.kind = datei.kind;
  anhang.mime = datei.mime;
  anhang.fileName = datei.name;
  anhang.size = datei.size;
  anhang.width = datei.width ?? null;
  anhang.height = datei.height ?? null;
  anhang.durationMs = datei.durationMs ?? null;
  anhang.waveform = datei.waveform ?? null;
  anhang.previewDataUrl = datei.previewDataUrl ?? null;
  (anhang as AttachmentDto & { e2eVerschluesselt?: boolean }).e2eVerschluesselt = true;
  if (datei.titel || datei.notiz) {
    const mit = anhang as AttachmentDto & { e2eTitel?: string | null; e2eNotiz?: string | null };
    mit.e2eTitel = datei.titel ?? null;
    mit.e2eNotiz = datei.notiz ?? null;
  }
  // Ohne Service Worker – oder die API liegt auf einem anderen Ursprung (dort
  // greift er nicht, siehe sw.ts `isMediaRequest`): auf der Seite entschlüsseln.
  const fremd =
    typeof location !== 'undefined' && new URL(quelle, location.origin).origin !== location.origin;
  const ohneSw =
    fremd || (typeof navigator !== 'undefined' && !navigator.serviceWorker?.controller);
  if ((ohneSw || tresor) && (tresor || (datei.kind === 'image' && datei.size < 20 * 1024 * 1024))) {
    const schon = blobAdressen.get(`${datei.id}|${datei.k}`);
    if (schon) {
      anhang.url = schon;
      return;
    }
    // Zweiter Versuch am Cache vorbei: Wurde die Datei erst nachträglich
    // verschlüsselt, kann unter derselben Adresse noch der Klartext liegen.
    for (const cache of ['default', 'reload'] as const) {
      try {
        const antwort = await fetch(quelle, { credentials: 'include', cache });
        // Eine `blob:`-Adresse gehört zum Ursprung der App: Ein Typ außerhalb
        // der Positivliste (SVG, HTML – vom Absender gewählt) würde beim
        // Öffnen in einem eigenen Tab als Dokument mit Skript laufen.
        const klar = await dateiEntschluesseln(
          await dateischluessel(unb64(datei.k)),
          await antwort.blob(),
          e2eAnzeigbar(datei.mime) ? datei.mime : 'application/octet-stream',
        );
        anhang.url = blobAdresse(datei, klar);
        return;
      } catch {
        /* noch einmal, dann über den Service Worker */
      }
    }
  }
  anhang.url = e2eAdresse(datei, quelle);
}

/** Ein verschlüsselter Anhang außerhalb seiner Nachricht (Sammlungen, Medienübersicht). */
export function istVerschluesselterAnhang(x: unknown): x is AttachmentDto {
  if (!x || typeof x !== 'object') return false;
  const a = x as Partial<AttachmentDto>;
  return (
    typeof a.id === 'string' &&
    typeof a.url === 'string' &&
    a.mime === 'application/octet-stream' &&
    a.fileName === E2E_DATEINAME
  );
}

/** Kennt dieses Gerät den Anhang schon (aus seiner Nachricht)? Dann öffnen. */
export async function anhangAusAblage(anhang: AttachmentDto): Promise<boolean> {
  const roh = await geheimLesen(`dateimeta:${anhang.id}`).catch(() => undefined);
  if (!roh) return false;
  try {
    await anhangOeffnen(anhang, JSON.parse(new TextDecoder().decode(roh)) as E2eDatei);
    return true;
  } catch {
    return false;
  }
}
