import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { aemterApi, type AemterDto, type AmtDto, type AmtsRecht } from './aemterApi.js';
import { aemterJePerson, rechteVon } from './logik.js';

/*
 * Ein gemeinsamer Stand je Chat: Mitgliederliste, Profil und Formulare zeigen
 * dieselben Ämter, ohne jeder für sich zu laden. `aemter.updated` lädt nach.
 */
const stand = new Map<string, AemterDto>();
const hoerer = new Map<string, Set<() => void>>();
const laufend = new Set<string>();
let ereignisse: (() => void) | null = null;
let verbunden: (() => void) | null = null;

function melden(chat: string) {
  for (const f of hoerer.get(chat) ?? []) f();
}

export async function aemterNeuLaden(chat: string): Promise<void> {
  if (laufend.has(chat)) return;
  laufend.add(chat);
  try {
    stand.set(chat, await aemterApi.laden(chat));
    melden(chat);
  } catch {
    // Kein Gruppenchat oder offline: Ohne Ämter geht alles wie bisher.
  } finally {
    laufend.delete(chat);
  }
}

/** Nach eigenem Speichern: die Antwort des Servers gleich übernehmen. */
export function aemterSetzen(daten: AemterDto) {
  stand.set(daten.conversationId, daten);
  melden(daten.conversationId);
}

function abonnieren(chat: string, f: () => void): () => void {
  let menge = hoerer.get(chat);
  if (!menge) hoerer.set(chat, (menge = new Set()));
  menge.add(f);
  ereignisse ??= realtime.on('aemter.updated', (p) => {
    if (hoerer.has(p.conversationId)) void aemterNeuLaden(p.conversationId);
  });
  verbunden ??= realtime.nachVerbindung(() => {
    for (const offen of hoerer.keys()) void aemterNeuLaden(offen);
  });
  void aemterNeuLaden(chat);
  return () => {
    menge.delete(f);
    if (menge.size === 0) hoerer.delete(chat);
  };
}

const leer: AmtDto[] = [];

/** Die Ämter eines Gruppenchats (`null` für Direktchats oder solange nichts da ist). */
export function useAemter(chat: string | null, aktiv = true) {
  const an = Boolean(chat) && aktiv;
  const daten = useSyncExternalStore(
    useCallback((f: () => void) => (an && chat ? abonnieren(chat, f) : () => {}), [an, chat]),
    () => (an && chat ? (stand.get(chat) ?? null) : null),
  );
  // Wer den Chat verlassen hat, verliert seine Ämter – auch wenn das
  // Nachladen noch unterwegs ist, zeigt die App sie nicht mehr.
  const mitglieder = useChat((s) => s.conversations.find((c) => c.id === chat)?.members);
  const aemter = useMemo(() => {
    if (!daten) return leer;
    if (!mitglieder) return daten.aemter;
    const da = new Set(mitglieder.map((m) => m.userId));
    return daten.aemter.map((amt) => ({ ...amt, inhaber: amt.inhaber.filter((id) => da.has(id)) }));
  }, [daten, mitglieder]);
  const jePerson = useMemo(() => aemterJePerson(aemter), [aemter]);
  return { daten, aemter, jePerson };
}

/** Darf ich über ein Amt in diesem Chat …? (Admins dürfen ohnehin alles.) */
export function useAmtsrecht(chat: string | null, recht: AmtsRecht): boolean {
  const myId = useMyId();
  const { aemter } = useAemter(chat);
  return useMemo(() => rechteVon(aemter, myId).has(recht), [aemter, myId, recht]);
}
