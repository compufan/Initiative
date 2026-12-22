/**
 * Hängt die Ende-zu-Ende-Verschlüsselung in API und Echtzeit ein
 * (`lib/e2eHaken.ts`). Beim Start einmal geladen (`main.tsx`).
 *
 * Entschlüsseln: Jede Serverantwort und jedes Echtzeit-Ereignis wird nach
 * Nachrichten mit `metadata.e2e` durchsucht (Listen, letzte Nachricht der
 * Chatliste, Suche, Angeheftetes …). Deren `body` und die verborgenen
 * Zusatzangaben werden eingesetzt; so muss keine Ansicht wissen, ob eine
 * Nachricht verschlüsselt war. Ohne Schlüssel steht ein Hinweis da
 * (`metadata.e2eStatus = 'gesperrt'`).
 *
 * Verschlüsseln: `api.messages.send` und `api.messages.edit` gehen durch
 * [`senden`] und [`bearbeiten`]. In einem verschlüsselten Chat wandern Text
 * und Link-Vorschau in den Geheimtext; der Server bekommt `body: null`.
 */
import type { AttachmentDto } from '@initiative/shared';
import { ApiError, request } from '../api.js';
import { e2eHaken } from '../e2eHaken.js';
import { useSession } from '../../state/session.js';
import {
  entschluesselnInhalt,
  fuerSenden,
  KeineSchluessel,
  kennungQuelle,
  standLaden,
  standVergessen,
  verschluesseln,
  type E2eNutzlast,
  type Geheiminhalt,
} from './chats.js';
import {
  anhangAusAblage,
  anhangOeffnen,
  blobAdressenFreigeben,
  istVerschluesselterAnhang,
  type E2eDatei,
} from './dateien.js';
import { offeneAntwortenSchicken } from './abwesenheit.js';
import { absenderPruefen, warnen, type AbsenderErgebnis } from './absender.js';
import {
  dateiSichern,
  hintergrundDurchgang,
  kennungSetzen,
  SCHLUESSEL_FEHLT_TEXT,
  schluesselHolen,
} from './dateiTausch.js';
import { kontoschluessel } from './konto.js';
import { gueltigeKennung } from './krypto.js';
import { vergessen as sammlungenVergessen } from './sammlungen.js';
import { blindeAnfrageFuer, suchindexFuer } from './suche.js';
import { klarSucheErlaubt } from './sucheEinstellung.js';

/** Was ein Gerät ohne Schlüssel statt des Textes zeigt. */
export const GESPERRT_TEXT = '🔒 Verschlüsselte Nachricht – auf diesem Gerät fehlt der Schlüssel';

/** Zusatzangaben, die in einem verschlüsselten Chat nicht beim Server liegen. */
const GEHEIME_META = ['linkVorschau', 'e2eDateien'] as const;

interface NachrichtLike {
  id: string;
  conversationId: string;
  senderId: string | null;
  clientId?: string | null;
  createdAt?: string;
  body: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  metadata: Record<string, unknown> & { e2e?: E2eNutzlast };
  replyTo?: { id: string; body: string | null } | null;
  attachments?: AttachmentDto[];
}

const ergebnisse = new Map<string, Promise<Geheiminhalt | null>>();
/** Geprüfte Unterschriften (Stufe 6), wie `ergebnisse` nach Fassung. */
const absender = new Map<string, Promise<AbsenderErgebnis>>();
/** Kennung `i` je Nachricht – eine Bearbeitung unterschreibt mit derselben. */
const kennungen = new Map<string, string>();
/** Klartexte nach Kennung – für Antwort-Zitate, die nur die Kennung tragen. */
const klartexte = new Map<string, string | null>();
/** Verschlüsselte Nachrichten: Kennung → Chat (für das Bearbeiten). */
export const verschluesselteNachrichten = new Map<string, string>();

function istNachricht(x: unknown): x is NachrichtLike {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.conversationId === 'string' &&
    !!o.metadata &&
    typeof o.metadata === 'object'
  );
}

function sammeln(
  x: unknown,
  tiefe: number,
  raus: NachrichtLike[],
  anhaenge: AttachmentDto[] = [],
): void {
  if (tiefe > 6 || !x || typeof x !== 'object') return;
  if (Array.isArray(x)) {
    for (const y of x) sammeln(y, tiefe + 1, raus, anhaenge);
    return;
  }
  if (istNachricht(x)) raus.push(x);
  else if (istVerschluesselterAnhang(x)) anhaenge.push(x);
  for (const wert of Object.values(x as Record<string, unknown>)) {
    if (wert && typeof wert === 'object') sammeln(wert, tiefe + 1, raus, anhaenge);
  }
}

async function eineEntschluesseln(n: NachrichtLike): Promise<void> {
  const e2e = n.metadata.e2e;
  if (!e2e || typeof e2e !== 'object' || typeof e2e.c !== 'string') return;
  verschluesselteNachrichten.set(n.id, n.conversationId);
  const k = `${n.id}|${e2e.e}|${e2e.c.slice(-24)}`;
  let p = ergebnisse.get(k);
  if (!p) {
    p = entschluesselnInhalt(n.conversationId, n.senderId ?? '', e2e);
    ergebnisse.set(k, p);
    // Ohne Schlüssel nicht für immer merken – vielleicht kommt er gleich.
    void p.then((r) => {
      if (!r) setTimeout(() => ergebnisse.delete(k), 5000);
    });
  }
  kennungen.set(
    n.id,
    gueltigeKennung(e2e.i) ? e2e.i : gueltigeKennung(n.clientId) ? n.clientId : n.id,
  );
  let pruefung = absender.get(k);
  if (!pruefung) {
    pruefung = absenderPruefen(n).catch((): AbsenderErgebnis => ({ status: 'unbekannt' }));
    absender.set(k, pruefung);
  }
  const [inhalt, ab] = await Promise.all([p, pruefung]);
  if (!inhalt) {
    n.body = n.deletedAt ? null : GESPERRT_TEXT;
    n.metadata = { ...n.metadata, e2eStatus: 'gesperrt' };
    return;
  }
  n.body = inhalt.body ?? null;
  n.metadata = {
    ...n.metadata,
    ...(inhalt.meta ?? {}),
    e2eStatus: 'ok',
    e2eAbsender: ab.status,
    ...(ab.bot ? { e2eAbsenderBot: ab.bot } : {}),
  };
  // Dateien: echte Angaben zurück, Adresse über den Service Worker. Nicht
  // bei unbestätigtem Absender – dessen Dateischlüssel übernimmt das Gerät nicht.
  const dateien = warnen(ab.status) ? [] : ((inhalt.meta?.e2eDateien ?? []) as E2eDatei[]);
  if (warnen(ab.status) && n.metadata.e2eDateien) {
    n.metadata = { ...n.metadata, e2eDateien: undefined };
  }
  for (const anhang of n.attachments ?? []) {
    const datei = dateien.find((d) => d.id === anhang.id);
    if (datei) await anhangOeffnen(anhang, datei);
  }
  klartexte.set(n.id, n.body);
}

/** Durchsucht eine Antwort und entschlüsselt alles darin – an Ort und Stelle. */
export async function nachbearbeiten<T>(daten: T): Promise<T> {
  const liste: NachrichtLike[] = [];
  const anhaenge: AttachmentDto[] = [];
  sammeln(daten, 0, liste, anhaenge);
  if (liste.length === 0 && anhaenge.length === 0) return daten;
  await Promise.all(liste.map((n) => eineEntschluesseln(n).catch(() => undefined)));
  // Verschlüsselte Dateien außerhalb einer Nachricht (Sammlungen, Medien,
  // Klartext-Chats): erst die Ablage des Geräts, dann die Päckchen vom Server.
  const offen = anhaenge.filter((a) => istVerschluesselterAnhang(a));
  const ohne = (
    await Promise.all(
      offen.map(async (a) => ((await anhangAusAblage(a).catch(() => false)) ? null : a)),
    )
  ).filter((a): a is AttachmentDto => a != null && istVerschluesselterAnhang(a));
  if (ohne.length > 0) {
    const gefunden = await schluesselHolen(ohne.map((a) => a.id)).catch(
      () => new Map<string, E2eDatei>(),
    );
    for (const a of ohne) {
      const datei = gefunden.get(a.id);
      if (datei) await anhangOeffnen(a, { ...datei, id: a.id }).catch(() => undefined);
      else {
        // Noch kein Päckchen für mich – ein Gerät mit dem Schlüssel reicht es nach.
        a.fileName = SCHLUESSEL_FEHLT_TEXT;
        (a as AttachmentDto & { e2eSchluesselFehlt?: boolean }).e2eSchluesselFehlt = true;
      }
    }
  }
  for (const n of liste) {
    // Antwort-Zitat: Der Server kennt den Text nicht, das Gerät vielleicht.
    if (n.replyTo && n.replyTo.body == null && klartexte.has(n.replyTo.id)) {
      n.replyTo.body = klartexte.get(n.replyTo.id) ?? null;
    }
    const system = (n.metadata.system as { kind?: string } | undefined)?.kind;
    if (system && (system.startsWith('e2e') || system.startsWith('member'))) {
      standVergessen(n.conversationId);
    }
  }
  return daten;
}

function braucht(daten: unknown): boolean {
  // Schnell und grob: Nur wo „e2e“ vorkommt, lohnt das Warten.
  try {
    const text = JSON.stringify(daten);
    return text.includes('"e2e') || text.includes('verschluesselt.bin');
  } catch {
    return false;
  }
}

function meineId(): string {
  const id = useSession.getState().user?.id;
  if (!id) throw new Error('Nicht angemeldet');
  return id;
}

function code(fehler: unknown): string | null {
  return fehler instanceof ApiError && fehler.status === 409 ? fehler.code : null;
}

/** Den Klartext eines Sendeauftrags in Geheimtext verwandeln. */
async function einpacken(
  conversationId: string,
  body: Record<string, unknown>,
  frisch: boolean,
): Promise<Record<string, unknown> | null> {
  const bereit = await fuerSenden(conversationId, frisch);
  if (!bereit) return null;
  if (!(await kontoschluessel())) throw new KeineSchluessel();
  const metadata = { ...((body.metadata as Record<string, unknown> | undefined) ?? {}) };
  const meta: Record<string, unknown> = {};
  for (const feld of GEHEIME_META) {
    if (feld in metadata) {
      meta[feld] = metadata[feld];
      delete metadata[feld];
    }
  }
  const text = typeof body.body === 'string' && body.body.trim() ? body.body : null;
  if (text == null && Object.keys(meta).length === 0) {
    // Nichts Geheimes (Sticker, GIF …): wie gehabt.
    return { ...body, metadata };
  }
  const inhalt: Geheiminhalt = { body: text, meta };
  metadata.e2e = await verschluesseln(
    conversationId,
    meineId(),
    bereit,
    inhalt,
    typeof body.clientId === 'string' ? body.clientId : null,
  );
  const suchindex = text ? await suchindexFuer(bereit.schluessel, text) : [];
  return { ...body, body: null, metadata, suchindex };
}

async function senden<T>(
  conversationId: string,
  body: Record<string, unknown>,
  weiter: (body: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  let frisch = false;
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const verpackt = await einpacken(conversationId, body, frisch);
    try {
      const antwort = await weiter(verpackt ?? body);
      return antwort;
    } catch (fehler) {
      const c = code(fehler);
      if (c !== 'e2e_epoche' && c !== 'e2e_an' && c !== 'e2e_aus') throw fehler;
      // Der Chat hat sich geändert (neues Mitglied, ein-/ausgeschaltet).
      await standLaden(conversationId);
      frisch = true;
    }
  }
  throw new Error('Senden fehlgeschlagen – der Chat-Schlüssel hat sich mehrmals geändert');
}

async function bearbeiten<T>(
  messageId: string,
  body: string,
  mentions: string[] | undefined,
  weiter: () => Promise<T>,
): Promise<T> {
  const conversationId = verschluesselteNachrichten.get(messageId);
  if (!conversationId) return weiter();
  let frisch = false;
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const bereit = await fuerSenden(conversationId, frisch);
    if (!bereit) throw new Error('Der Chat ist nicht mehr verschlüsselt');
    const altes = [...ergebnisse.entries()].find(([k]) => k.startsWith(`${messageId}|`));
    const alteMeta = (altes ? await altes[1] : null)?.meta ?? {};
    const e2e = await verschluesseln(
      conversationId,
      meineId(),
      bereit,
      { body: body.trim() || null, meta: alteMeta },
      kennungen.get(messageId) ?? messageId,
    );
    try {
      return await request<T>('PUT', `/messages/${messageId}/e2e`, {
        body: {
          e2e,
          ...(mentions ? { mentions } : {}),
          suchindex: await suchindexFuer(bereit.schluessel, body),
        },
      });
    } catch (fehler) {
      if (code(fehler) !== 'e2e_epoche') throw fehler;
      frisch = true;
    }
  }
  throw new Error('Bearbeiten fehlgeschlagen');
}

/**
 * Dateien in einen verschlüsselten Chat weitergeben (aus Sammlungen, „Meine
 * Uploads“ …): jede Datei zuerst verschlüsseln (Objekt tauschen, falls noch
 * Klartext), dann Text und Dateischlüssel in den Geheimtext. `null`: Der
 * Chat ist nicht verschlüsselt – dann der gewöhnliche Weg.
 */
async function teilen(
  ids: string[],
  conversationId: string,
  body: string | undefined,
): Promise<unknown | null> {
  let frisch = false;
  const dateien: E2eDatei[] = [];
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const bereit = await fuerSenden(conversationId, frisch);
    if (!bereit) return null;
    if (dateien.length === 0) {
      for (const id of ids) {
        const datei = await dateiSichern(id);
        dateien.push({ ...datei, id: crypto.randomUUID() });
      }
    }
    const text = body?.trim() ? body.trim() : null;
    const e2e = await verschluesseln(conversationId, meineId(), bereit, {
      body: text,
      meta: { e2eDateien: dateien },
    });
    try {
      return await request('POST', '/media/teilen', {
        body: {
          ids,
          conversationId,
          metadata: { e2e },
          kopieIds: dateien.map((d) => d.id),
          suchindex: text ? await suchindexFuer(bereit.schluessel, text) : [],
        },
      });
    } catch (fehler) {
      if (code(fehler) !== 'e2e_epoche') throw fehler;
      await standLaden(conversationId);
      frisch = true;
    }
  }
  throw new Error('Weitergeben fehlgeschlagen – der Chat-Schlüssel hat sich mehrmals geändert');
}

/** Was ein Gerät im Hintergrund für andere erledigt (Dateien, Päckchen, Abwesenheit). */
function hintergrund(): void {
  const ich = useSession.getState().user?.id;
  if (!ich || (typeof document !== 'undefined' && document.hidden)) return;
  void hintergrundDurchgang().catch(() => undefined);
  void offeneAntwortenSchicken(ich).catch(() => undefined);
}

/**
 * Anderes Konto (oder abgemeldet, ohne dass die Seite neu lädt): Alles, was
 * dieses Modul im Speicher hält, gehört dem vorigen – entschlüsselte Texte,
 * Epochen- und Sammlungsschlüssel, Blob-Adressen. Die Datenbank des
 * Schlüsselbunds leert schon das Abmelden (`clearOfflineData`).
 */
export function speicherVergessen(): void {
  ergebnisse.clear();
  absender.clear();
  kennungen.clear();
  klartexte.clear();
  verschluesselteNachrichten.clear();
  standVergessen();
  sammlungenVergessen();
  blobAdressenFreigeben();
}

let eingebunden = false;

export function einbinden(): void {
  if (eingebunden) return;
  eingebunden = true;
  e2eHaken.antwort = (daten) => (braucht(daten) ? nachbearbeiten(daten) : Promise.resolve(daten));
  e2eHaken.ereignisBraucht = braucht;
  e2eHaken.ereignis = nachbearbeiten;
  e2eHaken.senden = senden;
  e2eHaken.bearbeiten = bearbeiten;
  e2eHaken.suche = (q, conversationId) =>
    blindeAnfrageFuer(q, useSession.getState().user?.id ?? null, conversationId).catch(() => null);
  e2eHaken.klarSucheErlaubt = klarSucheErlaubt;
  e2eHaken.teilen = teilen;
  useSession.subscribe((jetzt, vorher) => {
    if ((jetzt.user?.id ?? null) !== (vorher.user?.id ?? null)) speicherVergessen();
  });
  kennungQuelle(() => useSession.getState().user?.id ?? null);
  kennungSetzen(() => useSession.getState().user?.id ?? null);
  if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
    setTimeout(hintergrund, 3000);
    setInterval(hintergrund, 60_000);
    window.addEventListener('online', hintergrund);
    document.addEventListener('visibilitychange', hintergrund);
  }
}

einbinden();
