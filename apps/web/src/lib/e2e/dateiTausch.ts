/**
 * Einzelne Dateien Ende-zu-Ende verschlüsseln – außerhalb verschlüsselter
 * Chats (Stufe 3, Rest).
 *
 * Eine Datei soll verschlüsselt werden, wenn sie in eine verschlüsselte
 * Sammlung oder einen verschlüsselten Chat kommt oder ihr Besitzer sie
 * einzeln einschaltet. Dann:
 *
 *  1. Dieses Gerät lädt den Klartext (es darf ihn sehen), würfelt einen
 *     Dateischlüssel und verschlüsselt die Datei EINMAL (stückweise, wie im
 *     Chat).
 *  2. Es lädt das Ergebnis als undurchsichtige Datei hoch.
 *  3. Der Server tauscht das Objekt für die ganze Familie (alle Chats,
 *     Sammlungen, Termine) in einer Transaktion und wirft den Klartext weg.
 *     Dazu legt das Gerät die Schlüssel ab: je verschlüsselter Sammlung eines
 *     (mit deren Epochenschlüssel, samt blindem Index des Dateinamens) und je
 *     Person mit Zugriff eines (mit deren Kontoschlüssel, unterschrieben).
 *
 * Wer später Zugriff bekommt, bekommt sein Päckchen von einem Gerät mit dem
 * Schlüssel (`hintergrundDurchgang`). Bis dahin zeigt die App
 * „🔐 Schlüssel wird noch übertragen“.
 *
 * Der Server sieht nie einen Klartext-Schlüssel.
 */
import { suchToken, type AttachmentDto } from '@initiative/shared';
import { request } from '../api.js';
import { uploadBlob } from '../upload.js';
import type { Bearbeitungsherkunft } from '../stueckUpload.js';
import {
  e2eApi,
  type DateiAufgaben,
  type DateiSchluesselDto,
  type DirektPaeckchen,
  type KontoDto,
  type SammlungsPaeckchen,
} from './api.js';
import { E2E_DATEINAME, type E2eDatei } from './dateien.js';
import { kontaktPruefen, kontoschluessel } from './konto.js';
import {
  auspacken,
  b64,
  blindTokens,
  dateischluesselErzeugen,
  dateiVerschluesseln,
  pruefen,
  signieren,
  textEntschluesseln,
  textVerschluesseln,
  unb64,
  verpacken,
} from './krypto.js';
import { fuerAblage, schluesselFuer } from './sammlungen.js';
import { geheimAblegen, geheimLesen } from './schluesselbund.js';
import { abonnieren, istTresor, tresorInhalt, tresorInhaltMerken } from './tresorSpeicher.js';
import { tr } from '../sprache.js';

/** Was ein Gerät zeigt, solange ihm der Schlüssel einer Datei fehlt. */
export const SCHLUESSEL_FEHLT_TEXT = tr('🔐 Schlüssel wird noch übertragen');

export type DateiInhalt = Omit<E2eDatei, 'id'>;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Zusatzdaten eines Sammlungspäckchens – an Sammlung, Epoche und Datei gebunden. */
export function sammlungDateiAad(collectionId: string, epoche: number, wurzelId: string): string {
  return `initiative-e2e/sammlung-datei|${collectionId}|${epoche}|${wurzelId}`;
}

/** Der Text, den der Verteiler eines Dateischlüssels unterschreibt. */
export function dateiVerteilText(wurzelId: string, userId: string, verpackt: string): string {
  return `initiative-e2e/datei|${wurzelId}|${userId}|${verpackt}`;
}

let kennung: () => string | null = () => null;
export function kennungSetzen(f: () => string | null): void {
  kennung = f;
}

async function direktPaeckchen(
  wurzelId: string,
  empfaenger: KontoDto[],
  inhalt: DateiInhalt,
): Promise<DirektPaeckchen[]> {
  const konto = await kontoschluessel();
  if (!konto) throw new Error(tr('Richte zuerst die Verschlüsselung ein'));
  const roh = enc.encode(JSON.stringify(inhalt));
  const liste: DirektPaeckchen[] = [];
  for (const m of empfaenger) {
    const verpackt = await verpacken(m.ecdhPublic, roh, 'datei');
    liste.push({
      userId: m.userId,
      verpackt,
      signatur: await signieren(
        konto.ecdsa.privateKey,
        dateiVerteilText(wurzelId, m.userId, verpackt),
      ),
    });
  }
  return liste;
}

/** Name, Titel und Text einer Notiz – für den blinden Index. */
function suchtext(inhalt: DateiInhalt): string {
  return [inhalt.name, inhalt.titel, inhalt.notiz].filter(Boolean).join(' ');
}

async function sammlungsPaeckchen(
  wurzelId: string,
  sammlungen: { collectionId: string }[],
  inhalt: DateiInhalt,
): Promise<SammlungsPaeckchen[]> {
  const liste: SammlungsPaeckchen[] = [];
  for (const s of sammlungen) {
    const bereit = await fuerAblage(s.collectionId);
    if (!bereit) continue;
    // Der Tresor wird nie durchsucht: keine blinden Token (Migration 0116).
    const tresor = istTresor(s.collectionId);
    liste.push({
      collectionId: s.collectionId,
      epoche: bereit.epoche,
      verpackt: await textVerschluesseln(
        bereit.schluessel.datei,
        inhalt,
        sammlungDateiAad(s.collectionId, bereit.epoche, wurzelId),
      ),
      suchindex: tresor
        ? []
        : suchtext(inhalt)
          ? await blindTokens(bereit.schluessel.suche, suchToken(suchtext(inhalt)).slice(0, 300))
          : [],
    });
  }
  return liste;
}

/** Schlüssel einer Datei auf dem Gerät ablegen (für den Service Worker). */
async function merken(id: string, inhalt: DateiInhalt): Promise<E2eDatei> {
  const datei: E2eDatei = { id, ...inhalt };
  await geheimAblegen(`datei:${id}`, unb64(inhalt.k)).catch(() => undefined);
  await geheimAblegen(`dateimeta:${id}`, enc.encode(JSON.stringify(datei))).catch(() => undefined);
  return datei;
}

/** Eine Tresordatei: Schlüssel nur im Speicher, nie in der Ablage. */
function imSpeicher(id: string, inhalt: DateiInhalt): E2eDatei {
  const datei = { id, ...inhalt };
  tresorInhaltMerken(id, datei);
  return datei;
}

async function oeffnen(s: DateiSchluesselDto): Promise<DateiInhalt | null> {
  const ich = kennung();
  const konto = await kontoschluessel();
  if (s.direkt && konto && ich && s.direkt.vonEcdsaPublic) {
    const echt = await pruefen(
      s.direkt.vonEcdsaPublic,
      dateiVerteilText(s.wurzelId, ich, s.direkt.verpackt),
      s.direkt.signatur,
    );
    if (echt) {
      try {
        const roh = await auspacken(konto.ecdh.privateKey, s.direkt.verpackt, 'datei');
        return JSON.parse(dec.decode(roh)) as DateiInhalt;
      } catch {
        /* dann über eine Sammlung */
      }
    } else {
      console.warn('E2E: Unterschrift eines Dateischlüssels passt nicht', s.wurzelId);
    }
  }
  for (const p of s.sammlungen) {
    const schluessel = await schluesselFuer(p.collectionId, p.epoche).catch(() => null);
    if (!schluessel) continue;
    try {
      return await textEntschluesseln<DateiInhalt>(
        schluessel.datei,
        p.verpackt,
        sammlungDateiAad(p.collectionId, p.epoche, s.wurzelId),
      );
    } catch {
      /* nächste */
    }
  }
  return null;
}

const vergeblich = new Map<string, number>();
// Sperren und Öffnen des Tresors ändern, was sich öffnen lässt.
abonnieren(() => vergeblich.clear());

/**
 * Die Schlüssel verschlüsselter Dateien vom Server holen und öffnen – für
 * Anhänge außerhalb einer verschlüsselten Nachricht (Sammlungen, „Meine
 * Uploads“, Chat-Sammlungen, Klartext-Chats). Gibt je gefundener Kennung die
 * Angaben zurück; gemerkt wird auch, wofür es (noch) keinen Schlüssel gab.
 */
export async function schluesselHolen(ids: string[]): Promise<Map<string, E2eDatei>> {
  const raus = new Map<string, E2eDatei>();
  const jetzt = Date.now();
  // Tresordateien, die dieses Gerät gerade abgelegt oder geöffnet hat.
  const alle = [...new Set(ids)];
  for (const id of alle) {
    const da = tresorInhalt<E2eDatei>(id);
    if (da) raus.set(id, da);
  }
  const offen = alle.filter((id) => !raus.has(id) && (vergeblich.get(id) ?? 0) < jetzt);
  for (let i = 0; i < offen.length; i += 100) {
    const teil = offen.slice(i, i + 100);
    const liste = await e2eApi.dateiSchluessel(teil).catch(() => [] as DateiSchluesselDto[]);
    for (const s of liste) {
      const inhalt = await oeffnen(s).catch(() => null);
      if (inhalt && s.sammlungen.some((p) => istTresor(p.collectionId))) {
        raus.set(s.attachmentId, imSpeicher(s.attachmentId, inhalt));
      } else if (inhalt) raus.set(s.attachmentId, await merken(s.attachmentId, inhalt));
    }
    for (const id of teil) if (!raus.has(id)) vergeblich.set(id, jetzt + 30_000);
  }
  return raus;
}

/** Den Schlüssel EINER Datei: lokal, sonst vom Server. */
export async function schluesselEiner(id: string): Promise<E2eDatei | null> {
  const lokal = await geheimLesen(`dateimeta:${id}`).catch(() => undefined);
  if (lokal) return JSON.parse(dec.decode(lokal)) as E2eDatei;
  vergeblich.delete(id);
  return (await schluesselHolen([id])).get(id) ?? null;
}

/**
 * Eine Datei (ihre ganze Familie) verschlüsseln und das Objekt tauschen.
 * Schon verschlüsselt: nur den Schlüssel holen. Gibt die Angaben samt
 * Schlüssel zurück (für den Geheimtext einer Nachricht).
 */
export async function dateiSichern(attachmentId: string): Promise<E2eDatei> {
  const info = await e2eApi.datei(attachmentId);
  if (info.zustand === 'verschluesselt') {
    const da = await schluesselEiner(attachmentId);
    if (!da) throw new Error(SCHLUESSEL_FEHLT_TEXT);
    return da;
  }
  if (!info.darfVerschluesseln) {
    throw new Error(info.grund ?? tr('Diese Datei kannst du nicht verschlüsseln'));
  }
  const a = info.anhang;
  // `no-store`: Der Klartext soll nicht im Browser-Cache unter der Adresse
  // liegen bleiben, unter der gleich der Geheimtext steht.
  const antwort = await fetch(a.url, { credentials: 'include', cache: 'no-store' });
  if (!antwort.ok) throw new Error(tr('Die Datei ließ sich nicht laden'));
  const klar = await antwort.blob();
  const neu = await dateischluesselErzeugen();
  const geheim = await dateiVerschluesseln(neu.schluessel, klar);
  const inhalt: DateiInhalt = {
    k: b64(neu.roh),
    kind: a.kind,
    mime: a.mime,
    name: a.fileName,
    size: klar.size,
    width: a.width ?? null,
    height: a.height ?? null,
    durationMs: a.durationMs ?? null,
    waveform: a.waveform ?? null,
    previewDataUrl: a.previewDataUrl ?? null,
  };
  const hoch = await uploadBlob({
    kind: 'file',
    mime: 'application/octet-stream',
    fileName: E2E_DATEINAME,
    blob: geheim,
  });
  try {
    await e2eApi.dateiTauschen(attachmentId, {
      neu: hoch.id,
      schluessel: await direktPaeckchen(info.wurzelId, info.empfaenger, inhalt),
      sammlungen: await sammlungsPaeckchen(info.wurzelId, info.sammlungen, inhalt),
    });
  } catch (fehler) {
    // Die Hilfsdatei wieder weg – sonst läge sie herrenlos herum.
    await request('DELETE', `/media/${hoch.id}`).catch(() => undefined);
    throw fehler;
  }
  return merken(attachmentId, inhalt);
}

/**
 * Hochladen direkt in eine verschlüsselte Sammlung: Der Klartext verlässt das
 * Gerät nie. `null`, wenn die Sammlung nicht verschlüsselt ist (dann normal).
 */
export async function inSammlungHochladen(
  collectionId: string,
  datei: {
    kind: AttachmentDto['kind'];
    mime: string;
    fileName: string;
    blob: Blob;
    width?: number;
    height?: number;
    durationMs?: number;
    waveform?: number[];
    previewDataUrl?: string;
    /** Notiz: Titel und Text – nur im verschlüsselten Päckchen. */
    titel?: string | null;
    notiz?: string | null;
  },
  titel: string | null,
  /** Eine bearbeitete Fassung: woher sie stammt (Migration 0113). */
  bearbeitung?: Bearbeitungsherkunft,
  /** Neue Fassung für diesen Eintrag (Notiz bearbeiten) statt eines neuen. */
  ersetzt?: string,
): Promise<AttachmentDto | null> {
  const bereit = await fuerAblage(collectionId);
  if (!bereit) return null;
  const ich = kennung();
  const konto = await kontoschluessel();
  if (!ich || !konto) throw new Error(tr('Richte zuerst die Verschlüsselung ein'));
  const neu = await dateischluesselErzeugen();
  const inhalt: DateiInhalt = {
    k: b64(neu.roh),
    kind: datei.kind,
    mime: datei.mime,
    name: datei.fileName,
    size: datei.blob.size,
    width: datei.width ?? null,
    height: datei.height ?? null,
    durationMs: datei.durationMs ?? null,
    waveform: datei.waveform ?? null,
    previewDataUrl: datei.previewDataUrl ?? null,
    ...(datei.titel ? { titel: datei.titel } : {}),
    ...(datei.notiz ? { notiz: datei.notiz } : {}),
  };
  const hoch = await uploadBlob(
    {
      kind: 'file',
      mime: 'application/octet-stream',
      fileName: E2E_DATEINAME,
      blob: await dateiVerschluesseln(neu.schluessel, datei.blob),
    },
    { bearbeitung },
  );
  const { api } = await import('../api.js');
  const tresor = istTresor(collectionId);
  // Vor dem Ablegen merken: Die Liste lädt neu, bevor das Päckchen da ist.
  if (tresor) imSpeicher(hoch.id, inhalt);
  // Erst ablegen, dann anmelden: Das Päckchen gilt der Sammlung, in der sie liegt.
  // Titel bleibt leer – er läge sonst im Klartext beim Server.
  void titel;
  if (ersetzt) {
    await api.collections.itemErsetzen(collectionId, ersetzt, { attachmentId: hoch.id });
  } else {
    await api.collections.addItem(collectionId, { attachmentId: hoch.id });
  }
  // Der Tresor: kein Kontopäckchen (es ginge am Schloss vorbei), nur das
  // Päckchen der Sammlung, und der Schlüssel bleibt im Speicher.
  const eigenes = tresor ? [] : await e2eApi.schluessel([ich]);
  await e2eApi.dateiAnmelden(hoch.id, {
    schluessel: tresor ? [] : await direktPaeckchen(hoch.id, eigenes, inhalt),
    sammlungen: await sammlungsPaeckchen(hoch.id, [{ collectionId }], inhalt),
  });
  if (!tresor) await merken(hoch.id, inhalt);
  return hoch;
}

/**
 * Eine eigene Datei verschlüsselt hochladen, ohne sie irgendwo abzulegen –
 * für die bearbeitete Fassung einer verschlüsselten Datei (Migration 0113):
 * Was verschlüsselt war, bleibt es. Der Schlüssel geht nur ans eigene Konto;
 * wer die Fassung später bekommt (Chat, Sammlung), bekommt ihn wie jede
 * andere verschlüsselte Datei nachgereicht.
 */
export async function eigenVerschluesseltHochladen(
  datei: {
    kind: AttachmentDto['kind'];
    mime: string;
    fileName: string;
    blob: Blob;
    width?: number;
    height?: number;
    durationMs?: number;
    previewDataUrl?: string;
  },
  bearbeitung?: Bearbeitungsherkunft,
): Promise<AttachmentDto> {
  const ich = kennung();
  const konto = await kontoschluessel();
  if (!ich || !konto) throw new Error(tr('Richte zuerst die Verschlüsselung ein'));
  const neu = await dateischluesselErzeugen();
  const inhalt: DateiInhalt = {
    k: b64(neu.roh),
    kind: datei.kind,
    mime: datei.mime,
    name: datei.fileName,
    size: datei.blob.size,
    width: datei.width ?? null,
    height: datei.height ?? null,
    durationMs: datei.durationMs ?? null,
    waveform: null,
    previewDataUrl: datei.previewDataUrl ?? null,
  };
  const hoch = await uploadBlob(
    {
      kind: 'file',
      mime: 'application/octet-stream',
      fileName: E2E_DATEINAME,
      blob: await dateiVerschluesseln(neu.schluessel, datei.blob),
    },
    { bearbeitung },
  );
  const eigenes = await e2eApi.schluessel([ich]);
  await e2eApi.dateiAnmelden(hoch.id, {
    schluessel: await direktPaeckchen(hoch.id, eigenes, inhalt),
    sammlungen: [],
  });
  await merken(hoch.id, inhalt);
  return hoch;
}

/** Päckchen für verschlüsselte Dateien nachlegen, die ohne in einer Sammlung liegen. */
export async function sammlungPflegen(collectionId: string): Promise<void> {
  const { standLaden } = await import('./sammlungen.js');
  const stand = await standLaden(collectionId);
  if (!stand.an || stand.ohnePaeckchen.length === 0) return;
  const liste: SammlungsPaeckchen[] = [];
  for (const o of stand.ohnePaeckchen.slice(0, 50)) {
    const datei = await schluesselEiner(o.attachmentId).catch(() => null);
    if (!datei) continue;
    const { id, ...inhalt } = datei;
    void id;
    const [p] = await sammlungsPaeckchen(o.wurzelId, [{ collectionId }], inhalt);
    if (p) liste.push({ ...p, wurzelId: o.wurzelId });
  }
  if (liste.length > 0) await e2eApi.sammlungDateien(collectionId, liste);
}

let laeuft = false;

/**
 * Die Schlüssel der Empfänger fehlender Päckchen – nur, wenn sie zum
 * gemerkten Fingerabdruck passen (dasselbe Merken wie Sicherheitsnummer und
 * „Neuer Schlüssel“). Der Schlüssel aus der Aufgabenliste allein genügt
 * nicht: Ein Server könnte dort seinen eigenen nennen und bekäme jeden
 * Dateischlüssel. `zurueck`: wessen Schlüssel sich geändert hat.
 */
async function geprueftEmpfaenger(
  fehlend: DateiAufgaben['fehlend'],
): Promise<{ konten: Map<string, KontoDto>; zurueck: string[] }> {
  const ids = [...new Set(fehlend.map((f) => f.userId))];
  const konten = new Map<string, KontoDto>();
  const zurueck: string[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const liste = await e2eApi.schluessel(ids.slice(i, i + 100)).catch(() => [] as KontoDto[]);
    for (const k of liste) {
      const stand = await kontaktPruefen(k).catch(() => null);
      if (!stand) continue;
      if (stand.gewechselt) zurueck.push(k.userId);
      else konten.set(k.userId, k);
    }
  }
  return { konten, zurueck };
}

/**
 * Was dieses Gerät im Hintergrund erledigt, solange es online ist:
 * ausstehende Dateien verschlüsseln, fehlende Päckchen verpacken.
 *
 * Gibt zurück, für wen Päckchen zurückgehalten wurden, weil sich dessen
 * Schlüssel geändert hat – bis die Sicherheitsnummer geprüft ist.
 */
export async function hintergrundDurchgang(): Promise<string[]> {
  if (laeuft) return [];
  laeuft = true;
  try {
    if (!(await kontoschluessel())) return [];
    const aufgaben = await e2eApi.dateiAufgaben();
    for (const a of aufgaben.ausstehend) {
      await dateiSichern(a.attachmentId).catch((fehler) => {
        console.warn('E2E: Datei nicht verschlüsselt', a.attachmentId, fehler);
      });
    }
    const konto = await kontoschluessel();
    if (!konto) return [];
    const nachgereicht: (DirektPaeckchen & { wurzelId: string })[] = [];
    const { konten, zurueck } =
      aufgaben.fehlend.length > 0
        ? await geprueftEmpfaenger(aufgaben.fehlend)
        : { konten: new Map<string, KontoDto>(), zurueck: [] };
    for (const f of aufgaben.fehlend) {
      const empfaenger = konten.get(f.userId);
      // Nennt die Aufgabe einen anderen Schlüssel als den geprüften: nichts verpacken.
      if (!empfaenger || empfaenger.ecdhPublic !== f.ecdhPublic) continue;
      const datei = await schluesselEiner(f.attachmentId).catch(() => null);
      if (!datei) continue;
      const { id, ...inhalt } = datei;
      void id;
      const verpackt = await verpacken(
        empfaenger.ecdhPublic,
        enc.encode(JSON.stringify(inhalt)),
        'datei',
      );
      nachgereicht.push({
        wurzelId: f.wurzelId,
        userId: f.userId,
        verpackt,
        signatur: await signieren(
          konto.ecdsa.privateKey,
          dateiVerteilText(f.wurzelId, f.userId, verpackt),
        ),
      });
    }
    if (nachgereicht.length > 0) await e2eApi.dateiSchluesselNachreichen(nachgereicht);
    return zurueck;
  } finally {
    laeuft = false;
  }
}
