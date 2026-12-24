/**
 * Der Schlüsselbund dieses Geräts (IndexedDB `initiative-e2e`).
 *
 *  * `geraet` – ein AES-GCM-Schlüssel, NICHT exportierbar: Der Browser gibt
 *    ihn nie als Bytes heraus, auch nicht an eigenen Code. Alles andere hier
 *    liegt mit ihm verschlüsselt.
 *  * `konto` – das Kontogeheimnis (private Schlüssel), verschlüsselt.
 *  * `epoche:<chat>:<n>` – Chat-Schlüssel, verschlüsselt. Der Service Worker
 *    liest sie, um eine Mitteilung ohne Netz zu entschlüsseln.
 *  * `kontakt:<id>` – zuletzt gesehener Fingerabdruck je Kontakt (Warnung bei
 *    Wechsel) und ob er verifiziert wurde.
 *
 * Abmelden löscht die ganze Datenbank.
 *
 * Bewusst ohne `idb`: Der Service Worker bindet diese Datei auch ein, und
 * die paar Zugriffe brauchen keine Bibliothek.
 */
import { aesEntschluesseln, aesVerschluesseln } from './krypto.js';
import { imSpeicher } from '../instanz.js';
import { tr } from '../sprache.js';

/**
 * Der Name des Bundes einer Instanz (`lib/instanz.ts`): Jede hat ihre eigenen
 * Schlüssel. Der Service Worker kennt keine gewählte Instanz – er nimmt die
 * aus der Push-Nachricht oder der Adresse.
 */
export function bundFuer(instanz: string | null | undefined): string {
  return imSpeicher('initiative-e2e', instanz ?? null);
}

const NAME = imSpeicher('initiative-e2e');
const STORE = 'kv';

const offen = new Map<string, Promise<IDBDatabase>>();

function db(name = NAME): Promise<IDBDatabase> {
  let laeuft = offen.get(name);
  if (!laeuft) {
    laeuft = new Promise((resolve, reject) => {
      const anfrage = indexedDB.open(name, 1);
      anfrage.onupgradeneeded = () => anfrage.result.createObjectStore(STORE);
      anfrage.onsuccess = () => {
        const d = anfrage.result;
        d.onversionchange = () => {
          d.close();
          offen.delete(name);
        };
        resolve(d);
      };
      anfrage.onerror = () => {
        offen.delete(name);
        reject(anfrage.error);
      };
    });
    offen.set(name, laeuft);
  }
  return laeuft;
}

async function schritt<T>(
  modus: IDBTransactionMode,
  arbeit: (s: IDBObjectStore) => IDBRequest<T>,
  name = NAME,
) {
  const d = await db(name);
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction(STORE, modus);
    const r = arbeit(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(r.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function lesen<T>(schluessel: string, name = NAME): Promise<T | undefined> {
  return schritt('readonly', (s) => s.get(schluessel) as IDBRequest<T | undefined>, name);
}

export async function schreiben(schluessel: string, wert: unknown): Promise<void> {
  await schritt('readwrite', (s) => s.put(wert, schluessel));
}

export async function entfernen(schluessel: string): Promise<void> {
  await schritt('readwrite', (s) => s.delete(schluessel));
}

/** Alles weg – beim Abmelden. */
export async function allesLoeschen(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const d = await db();
    d.close();
  } catch {
    /* nie geöffnet */
  }
  offen.delete(NAME);
  geraetLaeuft = null;
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase(NAME);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

let geraetLaeuft: Promise<CryptoKey> | null = null;

/**
 * Der Geräteschlüssel – beim ersten Mal erzeugt, nie exportierbar.
 *
 * Gleichzeitige erste Aufrufe teilen sich EINE Erzeugung: Sonst schrieben
 * zwei je einen eigenen Schlüssel, der zweite überschriebe den ersten, und
 * was mit dem ersten abgelegt wurde, ließe sich nie wieder öffnen. `add`
 * statt `put`: Hat ein anderer Tab (oder der Service Worker) schon einen
 * angelegt, gilt seiner.
 */
function geraet(): Promise<CryptoKey> {
  if (!geraetLaeuft) {
    geraetLaeuft = (async () => {
      const da = await lesen<CryptoKey>('geraet');
      if (da) return da;
      const neu = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      try {
        await schritt('readwrite', (s) => s.add(neu, 'geraet'));
        return neu;
      } catch {
        const anderer = await lesen<CryptoKey>('geraet');
        if (anderer) return anderer;
        throw new Error(tr('Geräteschlüssel ließ sich nicht ablegen'));
      }
    })();
    // Nur gleichzeitige Aufrufe teilen sich das Ergebnis; danach wird wieder
    // gelesen (ein anderer Tab kann sich abgemeldet und alles gelöscht haben).
    const laeuft = geraetLaeuft;
    void laeuft
      .catch(() => undefined)
      .finally(() => {
        if (geraetLaeuft === laeuft) geraetLaeuft = null;
      });
  }
  return geraetLaeuft;
}

/** Etwas verschlüsselt mit dem Geräteschlüssel ablegen. */
export async function geheimAblegen(schluessel: string, bytes: Uint8Array): Promise<void> {
  await schreiben(schluessel, await aesVerschluesseln(await geraet(), bytes, schluessel));
}

/** … und wieder lesen. `undefined`, wenn nichts da ist oder es nicht passt. */
export async function geheimLesen(
  schluessel: string,
  bund = NAME,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const paket = await lesen<Uint8Array>(schluessel, bund);
  if (!paket) return undefined;
  const g = await lesen<CryptoKey>('geraet', bund);
  if (!g) return undefined;
  try {
    return await aesEntschluesseln(g, paket, schluessel);
  } catch {
    return undefined;
  }
}
