import { uuidv7 } from '@initiative/shared';
import { ApiError, request } from './api.js';
import { metaAendern, readMeta } from './db.js';
import { imSpeicher } from './instanz.js';
import { aktuellesKonto } from './lesevorrat.js';
import { useVerbindung } from './verbindung.js';
import { tr } from './sprache.js';

/**
 * Warteschlange für einfache Änderungen, die offline entstehen.
 *
 * Für Aktionen mit „Setzen“-Bedeutung – abhaken, zusagen, abstimmen, als
 * gelesen markieren, Einstellungen –, bei denen ein zweites Nachspielen
 * nichts ändert. Nachrichten haben ihre eigene Outbox (`state/chat.ts`),
 * Reaktionen, Bearbeiten und Löschen ihre eigene Liste (`state/aktionen.ts`).
 *
 * **Atomar.** Jede Änderung der Liste ist EINE IndexedDB-Transaktion
 * (`metaAendern`): Einreihen ersetzt die frühere Absicht für dasselbe Ding im
 * selben Zug, Entfernen nimmt genau den Eintrag mit dieser Kennung – und erst,
 * wenn der Server geantwortet hat. Bricht die App dazwischen ab, liegt der
 * Eintrag noch da und wird noch einmal gesendet; der Server macht daraus
 * keine zweite Wirkung (bedingte Änderung in einer Transaktion, siehe
 * `aufgaben::erledigt_setzen`, `users::update_me`).
 *
 * **Reihenfolge.** Je `schluessel` steht höchstens ein Eintrag – die letzte
 * Absicht. Solange einer wartet, gehen neue Änderungen am selben Ding nicht
 * direkt hinaus, sondern hinterher, damit nichts überholt.
 *
 * **Konflikte: der Server gewinnt.** Lehnt er ab (4xx), fällt der Eintrag
 * weg, die Anzeige wird zurückgerollt (`abgelehnt` hochzählen → Listen laden
 * neu, `art`-Behandler) und ein Hinweis sagt es.
 */
export interface Auftrag {
  /** Kennung des Eintrags, geht als `x-client-id` mit. */
  id: string;
  /** Wem der Eintrag gehört – nach einem Kontowechsel wird er nie gesendet. */
  konto: string;
  /** Je Ding und Sache: die letzte Absicht gilt. */
  schluessel: string;
  /** Für Rückmeldungen (`beiNachspielen`). */
  art: string;
  methode: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  pfad: string;
  body?: unknown;
  kopfzeilen?: Record<string, string>;
  /** Für den Hinweis bei Ablehnung; `null` heisst: still verwerfen. */
  bezeichnung: string | null;
  /** `tief`: Rumpf mit dem wartenden zusammenführen (Einstellungen). */
  zusammenfuehren?: 'ersetzen' | 'tief';
  angelegt: number;
}

export type NeuerAuftrag = Omit<Auftrag, 'id' | 'konto' | 'angelegt'>;

const SCHLUESSEL = 'warteschlange';

/* ---------- Reine Listenlogik (getestet) ---------- */

function istObjekt(wert: unknown): wert is Record<string, unknown> {
  return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}

/**
 * Zusammenführen wie der Server bei `PATCH /users/me`: `neu` gewinnt, Objekte
 * werden bis in `tiefe` Ebenen gemischt (Rumpf → `settings` → `notifications`
 * …), darunter ersetzt – ein Wert wie `pressenFigur` bleibt ein Ganzes.
 */
export function tiefMischen(alt: unknown, neu: unknown, tiefe = 3): unknown {
  if (tiefe <= 0 || !istObjekt(alt) || !istObjekt(neu)) return neu;
  const ergebnis: Record<string, unknown> = { ...alt };
  for (const [k, v] of Object.entries(neu)) ergebnis[k] = tiefMischen(alt[k], v, tiefe - 1);
  return ergebnis;
}

/**
 * Reiht ein: Ein wartender Eintrag mit demselben Schlüssel wird ersetzt (bei
 * `tief` gemischt) und rückt ans Ende – er ist jetzt die jüngste Absicht.
 */
export function einreihen(liste: readonly Auftrag[], auftrag: Auftrag): Auftrag[] {
  const alt = liste.find((a) => a.schluessel === auftrag.schluessel && a.konto === auftrag.konto);
  const neu =
    alt && auftrag.zusammenfuehren === 'tief'
      ? { ...auftrag, body: tiefMischen(alt.body, auftrag.body) }
      : auftrag;
  return [...liste.filter((a) => a !== alt), neu];
}

/** Entfernt genau diesen Eintrag – eine inzwischen neuere Absicht bleibt. */
export function entfernen(liste: readonly Auftrag[], id: string): Auftrag[] {
  return liste.filter((a) => a.id !== id);
}

/** Was ein Fehler für den Eintrag heisst. */
export function fehlerFolge(fehler: unknown): 'warten' | 'verwerfen' {
  if (!(fehler instanceof ApiError)) return 'warten';
  if (fehler.isOffline || fehler.status >= 500) return 'warten';
  // Abgemeldet (die Erneuerung läuft) oder gebremst: später noch einmal.
  if (fehler.status === 401 || fehler.status === 408 || fehler.status === 429) return 'warten';
  return 'verwerfen';
}

/* ---------- Ablage ---------- */

async function lesen(): Promise<Auftrag[]> {
  return (await readMeta<Auftrag[]>(SCHLUESSEL)) ?? [];
}

async function aendern(f: (liste: Auftrag[]) => Auftrag[]): Promise<Auftrag[]> {
  const neu = await metaAendern<Auftrag[]>(SCHLUESSEL, (alt) => {
    const liste = f(alt ?? []);
    return liste.length > 0 ? liste : null;
  });
  zaehlen(neu ?? []);
  return neu ?? [];
}

function zaehlen(liste: readonly Auftrag[]): void {
  const k = aktuellesKonto();
  const wartend = liste.filter((a) => a.konto === k).length;
  if (useVerbindung.getState().wartend !== wartend) useVerbindung.setState({ wartend });
}

/* ---------- Rückmeldungen ---------- */

interface Behandler {
  /** Der Server hat übernommen – mit seiner Antwort. */
  ok?: (auftrag: Auftrag, antwort: unknown) => void;
  /** Der Server hat abgelehnt – die Anzeige zurückrollen. */
  abgelehnt?: (auftrag: Auftrag, fehler: ApiError) => void;
}

const behandler = new Map<string, Behandler>();

export function beiNachspielen(art: string, b: Behandler): void {
  behandler.set(art, b);
}

let hinweis: (text: string, art: 'info' | 'error') => void = () => {};
/** Der Toast kommt von aussen (`state/ui.ts`), damit hier kein Zustand hängt. */
export function hinweisSetzen(f: typeof hinweis): void {
  hinweis = f;
}

/* ---------- Senden ---------- */

function senden<T>(a: Pick<Auftrag, 'id' | 'methode' | 'pfad' | 'body' | 'kopfzeilen'>) {
  return request<T>(a.methode, a.pfad, {
    body: a.body,
    kopfzeilen: { ...a.kopfzeilen, 'x-client-id': a.id },
  });
}

/**
 * Sofort senden – oder, ohne Verbindung, einreihen und `optimistisch`
 * zurückgeben. Wartet für dasselbe Ding schon etwas, wird hinten angestellt.
 */
export async function sofortOderSpaeter<T>(neu: NeuerAuftrag, optimistisch: T): Promise<T> {
  const konto = aktuellesKonto();
  const auftrag: Auftrag = { ...neu, id: uuidv7(), konto: konto ?? '', angelegt: Date.now() };
  if (konto && (await lesen()).some((a) => a.konto === konto && a.schluessel === neu.schluessel)) {
    await aendern((liste) => einreihen(liste, auftrag));
    void abarbeiten();
    return optimistisch;
  }
  try {
    return await senden<T>(auftrag);
  } catch (fehler) {
    if (!konto || !(fehler instanceof ApiError && fehler.isOffline)) throw fehler;
    await aendern((liste) => einreihen(liste, auftrag));
    if (neu.bezeichnung)
      hinweis(tr('Keine Verbindung – wird gesendet, sobald sie wieder da ist'), 'info');
    return optimistisch;
  }
}

/** Nur einreihen – für Aufrufer, die selbst schon gesendet haben. */
export async function spaeterSenden(neu: NeuerAuftrag): Promise<void> {
  const konto = aktuellesKonto();
  if (!konto) return;
  await aendern((liste) => einreihen(liste, { ...neu, id: uuidv7(), konto, angelegt: Date.now() }));
}

let laeuft: Promise<void> | null = null;

/** Spielt die wartenden Einträge der Reihe nach ab. */
export function abarbeiten(): Promise<void> {
  if (!laeuft) {
    const lauf = async () => {
      for (;;) {
        const konto = aktuellesKonto();
        if (!konto) return;
        const naechster = (await lesen()).find((a) => a.konto === konto);
        if (!naechster) {
          zaehlen([]);
          return;
        }
        let antwort: unknown;
        try {
          antwort = await senden(naechster);
        } catch (fehler) {
          if (fehlerFolge(fehler) === 'warten') return;
          await aendern((liste) => entfernen(liste, naechster.id));
          const apiFehler = fehler as ApiError;
          behandler.get(naechster.art)?.abgelehnt?.(naechster, apiFehler);
          useVerbindung.setState((s) => ({ abgelehnt: s.abgelehnt + 1 }));
          if (naechster.bezeichnung) {
            hinweis(
              tr('Nicht übernommen: {bezeichnung} – {message}. Es gilt der Stand des Servers.', {
                bezeichnung: naechster.bezeichnung,
                message: apiFehler.message,
              }),
              'error',
            );
          }
          continue;
        }
        // Erst nach der Antwort entfernen – und nur genau diesen Eintrag.
        await aendern((liste) => entfernen(liste, naechster.id));
        behandler.get(naechster.art)?.ok?.(naechster, antwort);
      }
    };
    // Mehrere Tabs: nacheinander, nicht gleichzeitig (Web Locks, wo es sie gibt).
    const sperre = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const gesperrt: Promise<unknown> = sperre
      ? sperre.request(imSpeicher('initiative-warteschlange'), lauf)
      : lauf();
    laeuft = gesperrt
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        laeuft = null;
      });
    return laeuft;
  }
  return laeuft;
}

/** Beim Start, bei `online`, bei Rückkehr in den Vordergrund, nach Wiederverbinden. */
export function warteschlangeVerdrahten(
  wiederVerbunden: (f: () => void) => () => void,
): () => void {
  const los = () => void abarbeiten();
  const sichtbar = () => {
    if (document.visibilityState === 'visible') los();
  };
  window.addEventListener('online', los);
  document.addEventListener('visibilitychange', sichtbar);
  const aus = wiederVerbunden(los);
  void lesen().then(zaehlen);
  los();
  return () => {
    window.removeEventListener('online', los);
    document.removeEventListener('visibilitychange', sichtbar);
    aus();
  };
}
