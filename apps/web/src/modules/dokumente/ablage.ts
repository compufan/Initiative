import { openDB, type IDBPDatabase } from 'idb';
import { imSpeicher } from '../../lib/instanz.js';

/**
 * Der lokale Stand eines Dokuments – damit es offline aufgeht und Änderungen
 * ohne Netz einen Neustart überstehen. Eigene kleine Datenbank (nicht die des
 * Chats), beim Abmelden gelöscht (`lib/db.ts`, `clearOfflineData`).
 */
const NAME = imSpeicher('initiative-dokumente');

let offen: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  offen ??= openDB(NAME, 1, {
    upgrade(datenbank) {
      datenbank.createObjectStore('stand');
    },
  });
  return offen;
}

export async function lokalLaden(id: string): Promise<Uint8Array | null> {
  try {
    const wert = (await (await db()).get('stand', id)) as Uint8Array | undefined;
    return wert ?? null;
  } catch {
    return null;
  }
}

export async function lokalSpeichern(id: string, stand: Uint8Array): Promise<void> {
  try {
    await (await db()).put('stand', stand, id);
  } catch {
    // Kein Speicher (privates Fenster, voll): dann eben nur online.
  }
}

export async function lokalVergessen(id: string): Promise<void> {
  try {
    await (await db()).delete('stand', id);
  } catch {
    // egal
  }
}

/** Beim Abmelden: alle Dokumente dieses Geräts weg. */
export async function alleLokalVergessen(): Promise<void> {
  try {
    if (offen) (await offen).close();
    offen = null;
    indexedDB.deleteDatabase(NAME);
  } catch {
    // egal
  }
}
