import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { andereInstanzenLeeren, imSpeicher } from './instanz.js';
import type { ConversationDto, MessageDto } from '@initiative/shared';
import { geheimDbLoeschen } from './geheimIndex/schalter.js';

/**
 * Offline layer.
 *
 * Chats and the most recent messages are cached so the app opens instantly (and
 * readable) without a network, while unsent messages wait in an outbox that is
 * flushed as soon as the connection is back – including media captured offline.
 */

export interface OutboxAttachment {
  kind: 'image' | 'video' | 'audio' | 'file' | 'sticker';
  mime: string;
  fileName: string;
  blob: Blob;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  previewDataUrl?: string;
  /**
   * Die Sitzung beim Hochladen in Stücken – damit nach einem Netzabriss oder
   * Neustart dort weitergemacht wird, wo der Server steht.
   */
  stueckSitzung?: string;
  /**
   * Gesetzt, wenn der Blob NICHT in IndexedDB liegt (siehe `OUTBOX_BLOB_MAX`).
   * Merkt sich, woran die Datei beim erneuten Auswählen zu erkennen ist.
   */
  grosseDatei?: { groesse: number; geaendert?: number };
  /** Nach einem Neustart: Die grosse Datei ist weg und muss neu gewählt werden. */
  blobFehlt?: boolean;
  /** Schon fertig hochgeladen (grosse Anhänge) – nicht noch einmal senden. */
  hochgeladenId?: string;
  /** Häkchen beim Hochladen: von der normalen bzw. der Kontextsuche ausnehmen. */
  sucheAus?: boolean;
  kontextAus?: boolean;
}

/**
 * Ab dieser Grösse wandert eine Datei NICHT in die Outbox-Datenbank.
 *
 * # Warum
 *
 * Ein Blob in IndexedDB ist eine Kopie: Chrome und Safari schreiben ihn in
 * ihre eigene Ablage. Bei einem Video von zwei Gigabyte hiesse das, vor dem
 * ersten gesendeten Byte zwei Gigabyte auf dem Telefon zu kopieren – und auf
 * einem fast vollen iPhone scheitert das Speichern einfach, und mit ihm die
 * Nachricht. OPFS wäre dieselbe Kopie unter anderem Namen.
 *
 * # Was stattdessen
 *
 * Die Datei bleibt nur im Arbeitsspeicher dieses Tabs (als Verweis auf die
 * Datei im Gerät – ein `File` aus der Auswahl ist kein Inhalt, sondern ein
 * Zeiger). Gemerkt werden Name, Grösse und die Sitzung beim Server. Geht die
 * App zu, fehlt danach der Zeiger; die Blase bittet dann darum, die Datei
 * noch einmal auszuwählen, prüft die Grösse und macht beim Server dort
 * weiter, wo er stand – ohne ein schon empfangenes Stück erneut zu senden.
 *
 * Unterhalb der Grenze bleibt alles wie bisher: Ein Foto oder ein kurzes
 * Video übersteht den Neustart vollständig.
 */
export const OUTBOX_BLOB_MAX = 200 * 1024 * 1024;

/** Die grossen Dateien, die nur im Speicher dieses Tabs liegen. */
const fluechtig = new Map<string, Blob>();

function fluechtigSchluessel(clientId: string, index: number): string {
  return `${clientId}:${index}`;
}

/** Eine neu ausgewählte Datei für einen liegengebliebenen Upload hinterlegen. */
export function dateiHinterlegen(clientId: string, index: number, datei: Blob): void {
  fluechtig.set(fluechtigSchluessel(clientId, index), datei);
}

export function fluechtigVergessen(clientId: string): void {
  for (const schluessel of [...fluechtig.keys()]) {
    if (schluessel.startsWith(`${clientId}:`)) fluechtig.delete(schluessel);
  }
}

/** Für die Datenbank: grosse Blobs durch einen leeren ersetzen und merken. */
export function zumSpeichern(entry: OutboxEntry): OutboxEntry {
  return {
    ...entry,
    pendingAttachments: entry.pendingAttachments.map((anhang, index) => {
      if (anhang.blob.size <= OUTBOX_BLOB_MAX && !anhang.grosseDatei) return anhang;
      if (anhang.blob.size > 0) dateiHinterlegen(entry.clientId, index, anhang.blob);
      const groesse = anhang.grosseDatei?.groesse ?? anhang.blob.size;
      const geaendert =
        anhang.grosseDatei?.geaendert ??
        (anhang.blob instanceof File ? anhang.blob.lastModified : undefined);
      const { blobFehlt: _weg, ...rest } = anhang;
      return { ...rest, blob: new Blob([]), grosseDatei: { groesse, geaendert } };
    }),
  };
}

/** Aus der Datenbank: grosse Blobs aus dem Speicher dieses Tabs zurückholen. */
export function ausDemSpeicher(entry: OutboxEntry): OutboxEntry {
  return {
    ...entry,
    pendingAttachments: entry.pendingAttachments.map((anhang, index) => {
      if (!anhang.grosseDatei) return anhang;
      const datei = fluechtig.get(fluechtigSchluessel(entry.clientId, index));
      return datei ? { ...anhang, blob: datei, blobFehlt: false } : { ...anhang, blobFehlt: true };
    }),
  };
}

export interface OutboxEntry {
  clientId: string;
  conversationId: string;
  type: MessageDto['type'];
  body: string | null;
  replyToId: string | null;
  metadata: MessageDto['metadata'];
  attachmentIds: string[];
  pendingAttachments: OutboxAttachment[];
  createdAt: number;
  attempts: number;
  lastError: string | null;
  /** „Ohne Ton senden“ – reist bis zum Server mit. */
  silent?: boolean;
  /** Antwort im Strang dieser Wurzel (`auchImChat`: zusätzlich im Verlauf). */
  strangId?: string;
  auchImChat?: boolean;
  /** Geschrieben, als der Chat verschlüsselt war: nie still im Klartext senden. */
  e2eGeschrieben?: boolean;
  /**
   * Die Verschlüsselung wurde inzwischen ausgeschaltet – die Nachricht wartet
   * auf „Unverschlüsselt senden“ oder „Verwerfen“; kein Durchgang sendet sie.
   */
  e2eAus?: boolean;
}

/**
 * Ein liegengebliebener Entwurf aus dem Fotoeditor.
 *
 * Was hier NICHT drinsteht, ist das Bild. Ein Foto von zwölf Megapunkten
 * wäre ein Vielfaches von allem anderen in dieser Datenbank, und es liegt ja
 * schon irgendwo – als Anhang auf dem Server oder als Datei im Gerät. Der
 * Entwurf ist die ANWEISUNG dazu, in genau der Form, in der sie auch
 * verschickt wird (`docNachRoh` in `rezept.ts`).
 *
 * Der Schlüssel ist deshalb eine Kennung des BILDES und nicht des Editors:
 * Wer dasselbe Foto wieder aufmacht, soll seinen Entwurf wiederfinden, egal
 * über welchen Weg er hereinkommt.
 */
export interface Bildentwurf {
  /** Kennung des Bildes – siehe `bildKennung` in `entwurf.ts`. */
  id: string;
  /** Das Dokument als reines JSON. */
  doc: unknown;
  /** Die Masse, zu denen es gehört. Passen sie nicht, gilt der Entwurf nicht. */
  breite: number;
  hoehe: number;
  /** Wann zuletzt geschrieben, in Millisekunden. */
  stand: number;
  name: string | null;
}

interface InitiativeDB extends DBSchema {
  conversations: { key: string; value: ConversationDto };
  entwuerfe: { key: string; value: Bildentwurf };
  messages: {
    key: string;
    value: MessageDto;
    indexes: { 'by-conversation': string };
  };
  outbox: { key: string; value: OutboxEntry; indexes: { 'by-conversation': string } };
  meta: { key: string; value: unknown };
}

let dbPromise: Promise<IDBPDatabase<InitiativeDB>> | null = null;

function getDb(): Promise<IDBPDatabase<InitiativeDB>> {
  if (!dbPromise) {
    /*
     * Fassung 2 bringt `entwuerfe`.
     *
     * `upgrade` läuft bei JEDER Erhöhung und legt nur an, was fehlt – die
     * vorhandenen Abfragen bleiben unangetastet. Wer die Zahl vergisst und
     * nur den Aufruf hinzufügt, bekommt einen Speicher, den es in schon
     * geöffneten Datenbanken nie geben wird.
     */
    // Je Instanz eine eigene Datenbank (`lib/instanz.ts`); ohne wie bisher.
    dbPromise = openDB<InitiativeDB>(imSpeicher('initiative'), 2, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('conversations')) {
          db.createObjectStore('conversations', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('messages')) {
          const store = db.createObjectStore('messages', { keyPath: 'id' });
          store.createIndex('by-conversation', 'conversationId');
        }
        if (!db.objectStoreNames.contains('outbox')) {
          const store = db.createObjectStore('outbox', { keyPath: 'clientId' });
          store.createIndex('by-conversation', 'conversationId');
        }
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('entwuerfe')) {
          db.createObjectStore('entwuerfe', { keyPath: 'id' });
        }
      },
    }).catch((error) => {
      // Safari private mode and locked-down browsers: degrade to online-only.
      console.warn('IndexedDB unavailable, running without offline cache', error);
      throw error;
    });
  }
  return dbPromise;
}

async function safe<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await operation();
  } catch {
    return fallback;
  }
}

export async function cacheConversations(conversations: ConversationDto[]): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    const tx = db.transaction('conversations', 'readwrite');
    await Promise.all(conversations.map((conversation) => tx.store.put(conversation)));
    await tx.done;
  }, undefined);
}

export async function readCachedConversations(): Promise<ConversationDto[]> {
  return safe(async () => {
    const db = await getDb();
    const items = await db.getAll('conversations');
    return items.sort(
      (a, b) =>
        new Date(b.lastMessage?.createdAt ?? b.updatedAt).getTime() -
        new Date(a.lastMessage?.createdAt ?? a.updatedAt).getTime(),
    );
  }, []);
}

export async function removeCachedConversation(id: string): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    // Chat und seine Nachrichten in EINER Transaktion: Vorher ging der Chat
    // für sich, und ein Abbruch danach liess seine Nachrichten verwaist im
    // Speicher – unsichtbar, aber auf dem Gerät.
    const tx = db.transaction(['conversations', 'messages'], 'readwrite');
    const nachrichten = tx.objectStore('messages');
    const keys = await nachrichten.index('by-conversation').getAllKeys(id);
    await Promise.all([
      tx.objectStore('conversations').delete(id),
      ...keys.map((key) => nachrichten.delete(key)),
    ]);
    await tx.done;
  }, undefined);
}

const MESSAGE_CACHE_PER_CHAT = 200;

export async function cacheMessages(messages: MessageDto[]): Promise<void> {
  if (messages.length === 0) return;
  await safe(async () => {
    const db = await getDb();
    const tx = db.transaction('messages', 'readwrite');
    await Promise.all(messages.map((message) => tx.store.put(message)));
    await tx.done;
  }, undefined);
}

export async function readCachedMessages(conversationId: string): Promise<MessageDto[]> {
  return safe(async () => {
    const db = await getDb();
    const items = await db.getAllFromIndex('messages', 'by-conversation', conversationId);
    return items.sort((a, b) => a.id.localeCompare(b.id)).slice(-MESSAGE_CACHE_PER_CHAT);
  }, []);
}

export async function dropCachedMessage(id: string): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    await db.delete('messages', id);
  }, undefined);
}

export async function trimMessageCache(conversationId: string): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    const keys = await db.getAllKeysFromIndex('messages', 'by-conversation', conversationId);
    if (keys.length <= MESSAGE_CACHE_PER_CHAT) return;
    const stale = keys.sort().slice(0, keys.length - MESSAGE_CACHE_PER_CHAT);
    const tx = db.transaction('messages', 'readwrite');
    await Promise.all(stale.map((key) => tx.store.delete(key)));
    await tx.done;
  }, undefined);
}

/**
 * Outbox-Einträge, die die Datenbank nicht nehmen wollte – nur im Speicher
 * dieses Tabs.
 *
 * Scheiterte das Ablegen (Speicher voll, privater Modus ohne IndexedDB), wurde
 * der Fehler geschluckt, und `readOutbox` kannte die Nachricht nie: Sie stand
 * für immer auf „wird gesendet“, ohne je gesendet zu werden. Jetzt geht sie
 * wenigstens raus, solange der Tab offen ist.
 */
const nurImSpeicher = new Map<string, OutboxEntry>();

export async function enqueueOutbox(entry: OutboxEntry): Promise<void> {
  const abgelegt = await safe(async () => {
    const db = await getDb();
    await db.put('outbox', zumSpeichern(entry));
    return true;
  }, false);
  if (abgelegt) nurImSpeicher.delete(entry.clientId);
  else nurImSpeicher.set(entry.clientId, entry);
}

export async function readOutbox(conversationId?: string): Promise<OutboxEntry[]> {
  const ausDb = await safe(async () => {
    const db = await getDb();
    const items = conversationId
      ? await db.getAllFromIndex('outbox', 'by-conversation', conversationId)
      : await db.getAll('outbox');
    return items.map(ausDemSpeicher);
  }, [] as OutboxEntry[]);
  if (nurImSpeicher.size === 0) return ausDb.sort((a, b) => a.createdAt - b.createdAt);
  const alle = new Map(ausDb.map((item) => [item.clientId, item]));
  for (const item of nurImSpeicher.values()) {
    if (!conversationId || item.conversationId === conversationId) alle.set(item.clientId, item);
  }
  return [...alle.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export async function updateOutbox(entry: OutboxEntry): Promise<void> {
  await enqueueOutbox(entry);
}

/**
 * Eine gesendete Nachricht abschliessen: aus der Outbox nehmen UND in den
 * Verlauf legen – in EINER IndexedDB-Transaktion über beide Speicher.
 *
 * # Warum zusammen
 *
 * Vorher waren es zwei Schritte (`removeOutbox`, dann `cacheMessages`). Ging
 * die App dazwischen zu, war die Nachricht entweder lokal fort (nur noch beim
 * Server – bis zum nächsten Abgleich fehlte sie offline), oder sie stand
 * doppelt da: einmal gesendet im Verlauf, einmal „wird gesendet“ aus der
 * Outbox. Jetzt gibt es nur „noch in der Outbox“ oder „im Verlauf“.
 *
 * Und eine Wiederholung ist harmlos: Der Server liefert für denselben
 * `clientId` dieselbe Nachricht zurück, `put` überschreibt sie.
 */
export async function outboxErledigt(clientId: string, message: MessageDto): Promise<void> {
  fluechtigVergessen(clientId);
  nurImSpeicher.delete(clientId);
  await safe(async () => {
    const db = await getDb();
    const tx = db.transaction(['outbox', 'messages'], 'readwrite');
    await Promise.all([
      tx.objectStore('outbox').delete(clientId),
      tx.objectStore('messages').put(message),
    ]);
    await tx.done;
  }, undefined);
}

export async function removeOutbox(clientId: string): Promise<void> {
  fluechtigVergessen(clientId);
  nurImSpeicher.delete(clientId);
  await safe(async () => {
    const db = await getDb();
    await db.delete('outbox', clientId);
  }, undefined);
}

export async function readMeta<T>(key: string): Promise<T | null> {
  return safe(async () => {
    const db = await getDb();
    return ((await db.get('meta', key)) as T) ?? null;
  }, null);
}

export async function writeMeta(key: string, value: unknown): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    await db.put('meta', value, key);
  }, undefined);
}

/** Alle Schlüssel in `meta` mit diesem Anfang (Lesevorrat, Warteschlange). */
export async function metaSchluessel(anfang: string): Promise<string[]> {
  return safe(async () => {
    const db = await getDb();
    const bereich = IDBKeyRange.bound(anfang, `${anfang}\uffff`);
    return (await db.getAllKeys('meta', bereich)).map(String);
  }, []);
}

/** Löscht mehrere `meta`-Einträge in EINER Transaktion. */
export async function metaLoeschen(schluessel: string[]): Promise<void> {
  if (schluessel.length === 0) return;
  await safe(async () => {
    const db = await getDb();
    const tx = db.transaction('meta', 'readwrite');
    await Promise.all(schluessel.map((s) => tx.store.delete(s)));
    await tx.done;
  }, undefined);
}

/**
 * Liest, ändert und schreibt einen `meta`-Eintrag in EINER Transaktion.
 *
 * Für die Warteschlange: Zwei Tabs, die gleichzeitig einreihen, verlören
 * sonst eine der beiden Änderungen (beide lesen den alten Stand, der zweite
 * überschreibt den ersten). IndexedDB reiht `readwrite`-Transaktionen auf
 * demselben Speicher hintereinander.
 */
export async function metaAendern<T>(
  key: string,
  aendern: (alt: T | null) => T | null,
): Promise<T | null> {
  return safe(async () => {
    const db = await getDb();
    const tx = db.transaction('meta', 'readwrite');
    const alt = ((await tx.store.get(key)) as T | undefined) ?? null;
    const neu = aendern(alt);
    if (neu === null) await tx.store.delete(key);
    else await tx.store.put(neu, key);
    await tx.done;
    return neu;
  }, null);
}

/** Called on logout so no chat data survives for the next account. */
export async function clearOfflineData(): Promise<void> {
  nurImSpeicher.clear();
  fluechtig.clear();
  // Die Schlüssel der Ende-zu-Ende-Verschlüsselung liegen ebenfalls für sich.
  void import('./e2e/konto.js').then((m) => m.schluesselVergessen());
  // Die Stücke der Inhaltssuche in verschlüsselten Dateien.
  geheimDbLoeschen();
  // Gemeinsame Dokumente liegen in einer eigenen kleinen Datenbank.
  void import('../modules/dokumente/ablage.js').then((m) => m.alleLokalVergessen());
  // Mit Instanzen: deren Ablagen auf diesem Gerät auch (eine Anmeldung für alle).
  void andereInstanzenLeeren();
  await safe(async () => {
    const db = await getDb();
    // Eine Transaktion über alle Speicher: Scheitert eines, bleibt nicht die
    // Hälfte des alten Kontos für das nächste liegen.
    const tx = db.transaction(
      ['conversations', 'messages', 'outbox', 'meta', 'entwuerfe'],
      'readwrite',
    );
    await Promise.all([
      tx.objectStore('conversations').clear(),
      tx.objectStore('messages').clear(),
      tx.objectStore('outbox').clear(),
      tx.objectStore('meta').clear(),
      // Auch die Entwürfe: Sie tragen zwar kein Bild, aber sie verraten, was
      // jemand an einem Bild gemacht hat – wo ein Balken lag, was
      // weggeschnitten wurde.
      tx.objectStore('entwuerfe').clear(),
    ]);
    await tx.done;
  }, undefined);
}

/* ---------- Entwürfe aus dem Fotoeditor ---------- */

/**
 * Wieviele Entwürfe höchstens liegenbleiben, und wie lange.
 *
 * Beides, weil beides allein danebengeht: Eine reine Anzahl hielte einen
 * Entwurf von vor zwei Jahren, ein reines Alter liesse hundert Entwürfe eines
 * geschäftigen Tages nebeneinander stehen. Ein Entwurf mit Netzmaske ist
 * einige Dutzend Kilobyte gross.
 */
const ENTWUERFE_MAX = 20;
const ENTWURF_TAGE = 30;

export async function entwurfLesen(id: string): Promise<Bildentwurf | null> {
  return safe(async () => {
    const db = await getDb();
    return (await db.get('entwuerfe', id)) ?? null;
  }, null);
}

export async function entwurfSchreiben(entwurf: Bildentwurf): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    await db.put('entwuerfe', entwurf);
    // Aufräumen im selben Zug: Ein eigener Zeitgeber dafür wäre ein Dienst,
    // der läuft, wenn niemand ihn braucht.
    const alle = await db.getAll('entwuerfe');
    const grenze = Date.now() - ENTWURF_TAGE * 24 * 60 * 60 * 1000;
    const weg = alle
      .filter((e) => e.stand < grenze)
      .concat(
        alle
          .filter((e) => e.stand >= grenze)
          .sort((a, b) => b.stand - a.stand)
          .slice(ENTWUERFE_MAX),
      );
    await Promise.all(weg.map((e) => db.delete('entwuerfe', e.id)));
  }, undefined);
}

export async function entwurfLoeschen(id: string): Promise<void> {
  await safe(async () => {
    const db = await getDb();
    await db.delete('entwuerfe', id);
  }, undefined);
}
