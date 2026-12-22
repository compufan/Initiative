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

const NAME = 'initiative-e2e';
const STORE = 'kv';

let offen: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!offen) {
    offen = new Promise((resolve, reject) => {
      const anfrage = indexedDB.open(NAME, 1);
      anfrage.onupgradeneeded = () => anfrage.result.createObjectStore(STORE);
      anfrage.onsuccess = () => {
        const d = anfrage.result;
        d.onversionchange = () => {
          d.close();
          offen = null;
        };
        resolve(d);
      };
      anfrage.onerror = () => {
        offen = null;
        reject(anfrage.error);
      };
    });
  }
  return offen;
}

async function schritt<T>(modus: IDBTransactionMode, arbeit: (s: IDBObjectStore) => IDBRequest<T>) {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction(STORE, modus);
    const r = arbeit(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(r.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function lesen<T>(schluessel: string): Promise<T | undefined> {
  return schritt('readonly', (s) => s.get(schluessel) as IDBRequest<T | undefined>);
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
  offen = null;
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
        throw new Error('Geräteschlüssel ließ sich nicht ablegen');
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
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const paket = await lesen<Uint8Array>(schluessel);
  if (!paket) return undefined;
  const g = await lesen<CryptoKey>('geraet');
  if (!g) return undefined;
  try {
    return await aesEntschluesseln(g, paket, schluessel);
  } catch {
    return undefined;
  }
}
