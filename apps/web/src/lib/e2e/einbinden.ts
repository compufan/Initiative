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
import { schalterLesen } from '../geheimIndex/schalter.js';
import { E2eAusFehler, e2eHaken, type SendeOptionen } from '../e2eHaken.js';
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
import { tr } from '../sprache.js';

/** Was ein Gerät ohne Schlüssel statt des Textes zeigt. */
export const GESPERRT_TEXT = tr(
  '🔒 Verschlüsselte Nachricht – auf diesem Gerät fehlt der Schlüssel',
);

/**
 * Zusatzangaben, die in einem verschlüsselten Chat nicht beim Server liegen:
 * Link-Vorschau, Dateien, Kontaktkarte (samt Profil, wie der Absender es
 * sieht), Sticker, GIF (welches – laden muss es jedes Gerät trotzdem bei
 * GIPHY). Vom Standort nur der Punkt – ob er live ist und wie lange, bleibt
 * beim Server (er setzt das Ende, siehe `standortTeilen`).
 */
const GEHEIME_META = [
  'linkVorschau',
  'e2eDateien',
  'kontakt',
  'kontaktProfil',
  'stickerId',
  'sticker',
  'gif',
] as const;

/** Den Standort teilen: Punkt in den Geheimtext, `live` bleibt beim Server. */
function standortTeilen(metadata: Record<string, unknown>, meta: Record<string, unknown>): void {
  const standort = metadata.standort;
  if (!standort || typeof standort !== 'object') return;
  const { live, ...punkt } = standort as Record<string, unknown>;
  meta.standort = punkt;
  if (live) metadata.standort = { live };
  else delete metadata.standort;
}

/** Nach dem Entschlüsseln: Punkt aus dem Geheimtext, `live` vom Server. */
function standortZusammen(server: unknown, geheim: unknown): Record<string, unknown> | undefined {
  if (!geheim || typeof geheim !== 'object') return undefined;
  const { live: _nichtVomAbsender, ...punkt } = geheim as Record<string, unknown>;
  const live = (server as { live?: unknown } | undefined)?.live;
  return { ...punkt, ...(live ? { live } : {}) };
}

interface NachrichtLike {
  id: string;
  conversationId: string;
  type?: string;
  sticker?: unknown;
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
  const standort = standortZusammen(n.metadata.standort, inhalt.meta?.standort);
  const profil = kontaktProfil(inhalt.meta);
  n.metadata = {
    ...n.metadata,
    ...(inhalt.meta ?? {}),
    ...(standort ? { standort } : {}),
    ...(profil !== undefined ? { kontaktProfil: profil } : {}),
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
  // Sticker: Das Bild reist als verschlüsselte Datei mit, die Angaben dazu
  // (Paket, Emoji) im Geheimtext – der Server weiß nicht, welcher es war.
  const sticker = inhalt.meta?.sticker as Record<string, unknown> | undefined;
  const bild = (n.attachments ?? []).find(
    (a) => (a as AttachmentDto & { e2eVerschluesselt?: boolean }).e2eVerschluesselt,
  );
  if (n.type === 'sticker' && sticker && typeof sticker === 'object' && bild) {
    n.sticker = { ...sticker, url: bild.url, tonUrl: null, tonDauerMs: null };
  }
  klartexte.set(n.id, n.body);
}

/**
 * Die Kontaktkarte aus dem Geheimtext: so, wie der Absender die Person sah,
 * aber immer mit der Kennung der Karte (eine andere Kennung unter einem
 * fremden Namen ginge sonst durch). Ohne Profilbild – das bekäme der
 * Empfänger am Server vorbei.
 */
function kontaktProfil(meta: Record<string, unknown> | undefined): unknown {
  const kontakt = meta?.kontakt as { userId?: unknown } | undefined;
  if (!kontakt || typeof kontakt.userId !== 'string') return undefined;
  const p = (meta?.kontaktProfil ?? {}) as Record<string, unknown>;
  if (typeof p.displayName !== 'string') return null;
  return {
    id: kontakt.userId,
    displayName: p.displayName,
    username: typeof p.username === 'string' ? p.username : '',
    avatarUrl: null,
    accent: typeof p.accent === 'string' ? p.accent : null,
  };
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
  if (!id) throw new Error(tr('Nicht angemeldet'));
  return id;
}

function code(fehler: unknown): string | null {
  return fehler instanceof ApiError && fehler.status === 409 ? fehler.code : null;
}

/** Trägt der Sendeauftrag etwas, das in einem verschlüsselten Chat geheim bliebe? */
function hatGeheimes(body: Record<string, unknown>): boolean {
  const metadata = (body.metadata as Record<string, unknown> | undefined) ?? {};
  return (
    (typeof body.body === 'string' && body.body.trim() !== '') ||
    (Array.isArray(body.attachmentIds) && body.attachmentIds.length > 0) ||
    'standort' in metadata ||
    GEHEIME_META.some((feld) => feld in metadata)
  );
}

/**
 * Text und Dateinamen für den blinden Suchindex – damit die Dateisuche
 * (`/dateien/suche`, blind) verschlüsselte Chat-Dateien auch über ihren
 * Namen findet. Der Server sieht wie beim Text nur HMAC-Token.
 */
function mitDateinamen(text: string | null, dateien: unknown): string | null {
  const namen = Array.isArray(dateien)
    ? (dateien as E2eDatei[]).map((d) => d.name ?? '').filter(Boolean)
    : [];
  const teile = [text ?? '', ...namen].filter((t) => t.trim() !== '');
  return teile.length > 0 ? teile.join(' ') : null;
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
  standortTeilen(metadata, meta);
  const text = typeof body.body === 'string' && body.body.trim() ? body.body : null;
  if (text == null && Object.keys(meta).length === 0) {
    // Nichts Geheimes (etwa eine Umfrage – die sieht der Server): wie gehabt.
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
  const suchtext = mitDateinamen(text, meta.e2eDateien);
  const suchindex = suchtext ? await suchindexFuer(bereit.schluessel, suchtext) : [];
  return { ...body, body: null, metadata, suchindex };
}

/**
 * Senden, verschlüsselt, wenn der Chat es ist.
 *
 * Nie still im Klartext: War die Nachricht für einen verschlüsselten Chat
 * geschrieben (`nurVerschluesselt`) oder schon einmal verschlüsselt
 * unterwegs, und der Chat ist inzwischen nicht mehr verschlüsselt (`409
 * e2e_aus`), kommt [`E2eAusFehler`] – vorher ging sie hier ohne Rückfrage
 * im Klartext hinaus.
 */
export async function senden<T>(
  conversationId: string,
  body: Record<string, unknown>,
  weiter: (body: Record<string, unknown>) => Promise<T>,
  optionen?: SendeOptionen,
): Promise<T> {
  let frisch = false;
  const geheim = hatGeheimes(body);
  let fuerVerschluesselt = optionen?.nurVerschluesselt === true && geheim;
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const verpackt = await einpacken(conversationId, body, frisch);
    if (!verpackt && fuerVerschluesselt) throw new E2eAusFehler();
    // Einmal verschlüsselt unterwegs: ab jetzt nur noch verschlüsselt.
    if (verpackt && geheim) fuerVerschluesselt = true;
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
  throw new Error(tr('Senden fehlgeschlagen – der Chat-Schlüssel hat sich mehrmals geändert'));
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
    if (!bereit) throw new Error(tr('Der Chat ist nicht mehr verschlüsselt'));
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
  throw new Error(tr('Bearbeiten fehlgeschlagen'));
}

/**
 * Live-Standort in einem verschlüsselten Chat nachführen: Der neue Punkt
 * kommt als neuer Geheimtext der ganzen Nachricht (gleiche Kennung, wie beim
 * Bearbeiten). Ist der Chat nicht mehr verschlüsselt, endet die Freigabe –
 * der Punkt geht nie im Klartext hinaus.
 */
async function standortNachfuehren<T>(
  messageId: string,
  punkt: { lat: number; lon: number; genauigkeit?: number },
  weiter: () => Promise<T>,
): Promise<T> {
  const conversationId = verschluesselteNachrichten.get(messageId);
  if (!conversationId) return weiter();
  let frisch = false;
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const bereit = await fuerSenden(conversationId, frisch);
    if (!bereit) throw new E2eAusFehler();
    const altes = [...ergebnisse.entries()].find(([k]) => k.startsWith(`${messageId}|`));
    const alteMeta = (altes ? await altes[1] : null)?.meta ?? {};
    // Die Adresse gehörte zum ersten Punkt (wie beim Server ohne Verschlüsselung).
    const standort = {
      lat: punkt.lat,
      lon: punkt.lon,
      ...(punkt.genauigkeit != null ? { genauigkeit: punkt.genauigkeit } : {}),
    };
    const e2e = await verschluesseln(
      conversationId,
      meineId(),
      bereit,
      { body: null, meta: { ...alteMeta, standort } },
      kennungen.get(messageId) ?? messageId,
    );
    try {
      return await request<T>('PUT', `/messages/${messageId}/standort`, { body: { e2e } });
    } catch (fehler) {
      const c = code(fehler);
      if (c === 'e2e_aus') throw new E2eAusFehler();
      if (c !== 'e2e_epoche') throw fehler;
      await standLaden(conversationId);
      frisch = true;
    }
  }
  throw new Error(
    tr('Standort nicht aktualisiert – der Chat-Schlüssel hat sich mehrmals geändert'),
  );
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
          suchindex: await suchindexFuer(bereit.schluessel, mitDateinamen(text, dateien) ?? ''),
        },
      });
    } catch (fehler) {
      if (code(fehler) !== 'e2e_epoche') throw fehler;
      await standLaden(conversationId);
      frisch = true;
    }
  }
  throw new Error(tr('Weitergeben fehlgeschlagen – der Chat-Schlüssel hat sich mehrmals geändert'));
}

/** Wem schon gesagt wurde, dass seine Dateischlüssel warten (je Sitzung einmal). */
const gewarnt = new Set<string>();

/**
 * Dateischlüssel zurückgehalten, weil sich der Schlüssel eines Kontakts
 * geändert hat: dieselbe Warnung wie im Chat („Neuer Schlüssel“), einmal.
 */
async function schluesselWechselMelden(ids: string[]): Promise<void> {
  const neu = ids.filter((id) => !gewarnt.has(id));
  if (neu.length === 0) return;
  for (const id of neu) gewarnt.add(id);
  const [{ useChat }, { toast }] = await Promise.all([
    import('../../state/chat.js'),
    import('../../state/ui.js'),
  ]);
  const namen = neu.map((id) => {
    for (const c of useChat.getState().conversations) {
      const m = c.members.find((x) => x.userId === id);
      if (m) return m.nickname || m.user.displayName;
    }
    return tr('jemandem');
  });
  toast(
    tr(
      '⚠️ Neuer Schlüssel bei {namen} – Dateischlüssel gehen erst nach dem Prüfen der Sicherheitsnummer hinaus (Chat-Info → Verschlüsselung)',
      { namen: namen.join(', ') },
    ),
    'error',
  );
}

/** Was ein Gerät im Hintergrund für andere erledigt (Dateien, Päckchen, Abwesenheit). */
function hintergrund(): void {
  const ich = useSession.getState().user?.id;
  if (!ich || (typeof document !== 'undefined' && document.hidden)) return;
  void hintergrundDurchgang()
    .then((zurueck) => schluesselWechselMelden(zurueck))
    .catch(() => undefined);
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
  gewarnt.clear();
  kennungen.clear();
  klartexte.clear();
  verschluesselteNachrichten.clear();
  standVergessen();
  sammlungenVergessen();
  blobAdressenFreigeben();
}

/** Verschlüsselte Dateien erfassen – nur, wo es jemand eingeschaltet hat. */
function erfassenStarten(): void {
  const ich = useSession.getState().user?.id;
  if (!ich || import.meta.env.MODE === 'test' || !schalterLesen(ich).an) return;
  void import('../geheimIndex/lauf.js').then((m) => m.starten()).catch(() => undefined);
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
  e2eHaken.standort = standortNachfuehren;
  e2eHaken.suche = (q, conversationId, inhalt) =>
    blindeAnfrageFuer(q, useSession.getState().user?.id ?? null, conversationId, inhalt).catch(
      () => null,
    );
  e2eHaken.klarSucheErlaubt = klarSucheErlaubt;
  e2eHaken.teilen = teilen;
  useSession.subscribe((jetzt, vorher) => {
    if ((jetzt.user?.id ?? null) === (vorher.user?.id ?? null)) return;
    speicherVergessen();
    erfassenStarten();
  });
  kennungQuelle(() => useSession.getState().user?.id ?? null);
  kennungSetzen(() => useSession.getState().user?.id ?? null);
  if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
    setTimeout(hintergrund, 3000);
    // Erst, wenn die App steht: Das Erfassen hat Zeit.
    setTimeout(erfassenStarten, 8000);
    setInterval(hintergrund, 60_000);
    window.addEventListener('online', hintergrund);
    document.addEventListener('visibilitychange', hintergrund);
  }
}

einbinden();
