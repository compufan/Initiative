import { AMT_PRAEFIX, amtText } from './logik.js';
import { useAemter } from './useAemter.js';

/**
 * Die Ämter eines Chats als Gruppe in einem <select> – „an ein Amt statt an
 * Personen“: Es gilt, wer das Amt gerade hat. Ohne Ämter erscheint nichts.
 */
export function AmtOptionen({ chat }: { chat: string }) {
  const { aemter } = useAemter(chat);
  if (aemter.length === 0) return null;
  return (
    <optgroup label="Ein Amt – wer es gerade hat">
      {aemter.map((amt) => (
        <option key={amt.id} value={`${AMT_PRAEFIX}${amt.id}`}>
          {amtText(amt)}
          {amt.inhaber.length === 0 ? ' (noch niemand)' : ''}
        </option>
      ))}
    </optgroup>
  );
}

/** „✍️ Schriftführer“ für eine Amtskennung – oder `null`, solange unbekannt. */
export function useAmtName(chat: string, amt: string | null): string | null {
  const { aemter } = useAemter(amt ? chat : null);
  const gefunden = amt ? aemter.find((a) => a.id === amt) : undefined;
  return gefunden ? amtText(gefunden) : null;
}
