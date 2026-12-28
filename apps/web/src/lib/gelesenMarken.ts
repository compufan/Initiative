/**
 * Bis wohin ist ein Chat auf diesem Gerät gelesen? – für den Service Worker.
 *
 * Ein Push ist unterwegs, sobald der Server ihn abgeschickt hat: Google und
 * Apple stellen mehrere verspätet und in beliebiger Reihenfolge zu. Wer nach
 * der ersten Mitteilung den Chat las, bekam die übrigen trotzdem noch. Der
 * Server kann sie nicht zurückholen; das Gerät weiss aber, was gelesen ist.
 *
 * Die App schreibt die Marke (`chat.ts`), der Service Worker liest sie vor dem
 * Zeigen. Kennungen sind UUIDv7: lexikalisch = zeitlich. Chat-Kennungen sind
 * über alle Instanzen eindeutig, eine Ablage reicht. Alles hier darf
 * scheitern – dann gilt „ungelesen“, eine Mitteilung zu viel ist besser als
 * eine verlorene.
 */
const NAME = 'initiative-gelesen';
const STORE = 'marken';

/** Womit das Gerät ohne Anmeldung nach dem Lesestand fragen darf. */
export interface PushNachweis {
  person: string;
  nachweis: string;
  /** Welches Gerät fragt. */
  abo?: string;
}

/** Eine Nachricht hinter einer Mitteilung: Chat, Kennung, Nachweis. */
export type OffeneNachricht = [chat: string, nachricht: string, pruefen?: PushNachweis];

/** Der `tag` der Sammelmitteilung, siehe `push/inhalt.rs` (`ZUSAMMEN_TAG`). */
export const ZUSAMMEN_TAG = 'neu-zusammen';

function mitAblage<T>(
  modus: IDBTransactionMode,
  arbeit: (store: IDBObjectStore, fertig: (wert: T) => void) => void,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(undefined);
      return;
    }
    const anfrage = indexedDB.open(NAME, 1);
    anfrage.onupgradeneeded = () => anfrage.result.createObjectStore(STORE);
    anfrage.onerror = () => resolve(undefined);
    anfrage.onsuccess = () => {
      const db = anfrage.result;
      let ergebnis: T | undefined;
      const ende = (wert: T | undefined) => {
        db.close();
        resolve(wert);
      };
      try {
        const tx = db.transaction(STORE, modus);
        arbeit(tx.objectStore(STORE), (wert) => {
          ergebnis = wert;
        });
        tx.oncomplete = () => ende(ergebnis);
        tx.onabort = () => ende(undefined);
      } catch {
        ende(undefined);
      }
    };
  });
}

/** Rückt die Marke vor, nie zurück – Lesen und Schreiben in einer Transaktion. */
export async function gelesenMerken(chat: string, nachricht: string): Promise<void> {
  await mitAblage<void>('readwrite', (store) => {
    const alt = store.get(chat);
    alt.onsuccess = () => {
      if (typeof alt.result !== 'string' || alt.result < nachricht) store.put(nachricht, chat);
    };
  });
}

/** Von `nachrichten` die noch ungelesenen. */
export async function nochUngelesen(nachrichten: OffeneNachricht[]): Promise<OffeneNachricht[]> {
  if (nachrichten.length === 0) return [];
  const marken = new Map<string, unknown>();
  await mitAblage<void>('readonly', (store) => {
    for (const chat of new Set(nachrichten.map(([c]) => c))) {
      const anfrage = store.get(chat);
      anfrage.onsuccess = () => marken.set(chat, anfrage.result);
    }
  });
  return nachrichten.filter(([chat, nachricht]) => {
    const marke = marken.get(chat);
    return typeof marke !== 'string' || marke < nachricht;
  });
}

/** Weggewischt: Bis hierher will die Person von diesem Chat nichts mehr sehen. */
const WEG = 'weg:';
export const weggewischtMerken = (chat: string, nachricht: string): Promise<void> =>
  gelesenMerken(WEG + chat, nachricht);
export const istWeggewischt = async (chat: string, nachricht: string): Promise<boolean> =>
  (await nochUngelesen([[WEG + chat, nachricht]])).length === 0;

/** Beim Abmelden: Die Marken gehören dem Konto. */
export async function gelesenVergessen(): Promise<void> {
  await mitAblage<void>('readwrite', (store) => {
    store.clear();
  });
}

/** Nimmt Mitteilungen vom Gerät, die mit dem Lesen von `chat` erledigt sind. */
export async function gelesenesSchliessen(
  registration: ServiceWorkerRegistration,
  chat: string,
): Promise<void> {
  for (const m of await registration.getNotifications({ tag: `conversation:${chat}` })) m.close();
  // Die Sammelmitteilung verschwindet, sobald nichts Ungelesenes mehr dahintersteht.
  for (const m of await registration.getNotifications({ tag: ZUSAMMEN_TAG })) {
    const daten = m.data as { offen?: OffeneNachricht[]; weitere?: number } | null;
    if (!daten?.offen || daten.weitere) continue;
    if ((await nochUngelesen(daten.offen)).length === 0) m.close();
  }
}
