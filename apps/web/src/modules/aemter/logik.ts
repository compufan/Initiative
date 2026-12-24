/** Reine Hilfen rund um Ämter – ohne React, damit sie testbar bleiben. */
import type { AmtDto, AmtsRecht } from './aemterApi.js';
import { tr } from '../../lib/sprache.js';

/** Höchstwerte wie im Server (`services::aemter`). */
export const NAME_MAX = 40;
export const EMOJI_MAX = 16;

/** Die Ämter einer Person – in fester Reihenfolge (Vorlagen zuerst, dann nach Name). */
export function aemterVon(aemter: readonly AmtDto[], person: string): AmtDto[] {
  return aemter
    .filter((amt) => amt.inhaber.includes(person))
    .sort(
      (a, b) =>
        Number(a.vorlage === null) - Number(b.vorlage === null) ||
        a.name.localeCompare(b.name, 'de'),
    );
}

/** Person → ihre Ämter, für Listen mit vielen Mitgliedern auf einmal. */
export function aemterJePerson(aemter: readonly AmtDto[]): Map<string, AmtDto[]> {
  const karte = new Map<string, AmtDto[]>();
  for (const amt of aemter) {
    for (const person of amt.inhaber) {
      const liste = karte.get(person);
      if (liste) liste.push(amt);
      else karte.set(person, [amt]);
    }
  }
  for (const [person, liste] of karte) karte.set(person, aemterVon(liste, person));
  return karte;
}

/** Was jemand über seine Ämter darf – die Vereinigung der Bündel. */
export function rechteVon(aemter: readonly AmtDto[], person: string): Set<AmtsRecht> {
  const rechte = new Set<AmtsRecht>();
  for (const amt of aemter) {
    if (amt.inhaber.includes(person)) for (const recht of amt.rechte) rechte.add(recht);
  }
  return rechte;
}

/** „💰 Kassenwart“ – so steht das Amt als Abzeichen und in Auswahllisten. */
export function amtText(amt: Pick<AmtDto, 'emoji' | 'name'>): string {
  return `${amt.emoji} ${amt.name}`;
}

/**
 * Prüft die Eingabe eines eigenen Amts wie der Server – für eine Meldung,
 * bevor gesendet wird. `null` heisst: passt.
 */
export function eingabeFehler(name: string, emoji: string): string | null {
  const n = name.trim();
  if (!n) return tr('Das Amt braucht einen Namen');
  if ([...n].length > NAME_MAX)
    return tr('Der Name hat höchstens {NAME_MAX} Zeichen', { NAME_MAX });
  const e = emoji.trim();
  if (!e || [...e].length > EMOJI_MAX || /[\p{L}\p{N}\s]/u.test(e)) {
    return tr('Wähle ein Emoji als Zeichen des Amts');
  }
  return null;
}

/** Wer ein Amt gerade hat, nur unter den Mitgliedern (Verlassen nimmt es mit). */
export function inhaberImChat(amt: AmtDto, mitglieder: ReadonlySet<string>): string[] {
  return amt.inhaber.filter((id) => mitglieder.has(id));
}

/*
 * „An ein Amt statt an Personen“: In einer Auswahl stehen Personen mit ihrer
 * Kennung und Ämter als `amt:<Kennung>` – so passt beides in ein <select>.
 */
export const AMT_PRAEFIX = 'amt:';

export function zielWert(
  person: string | null | undefined,
  amt: string | null | undefined,
): string {
  return amt ? `${AMT_PRAEFIX}${amt}` : (person ?? '');
}

export function zielAus(wert: string): { person: string | null; amt: string | null } {
  if (wert.startsWith(AMT_PRAEFIX)) return { person: null, amt: wert.slice(AMT_PRAEFIX.length) };
  return { person: wert || null, amt: null };
}
