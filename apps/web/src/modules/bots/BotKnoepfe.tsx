/**
 * Knöpfe unter einer Bot-Nachricht („Nachricht mit Knöpfen“). Ein Tipp geht
 * an den Server (`POST /messages/{id}/bot-knopf`), der Rechte, Bremse und
 * „nur einmal je Person“ prüft. Was man gewählt hat, merkt sich dieses Gerät,
 * damit die Wahl nach dem Neuladen markiert bleibt.
 */
import { useState } from 'react';
import { toast } from '../../state/ui.js';
import { errorMessage } from '../profile/helpers.js';
import { botsApi } from './botsApi.js';
import { imSpeicher } from '../../lib/instanz.js';
import { tr } from '../../lib/sprache.js';

const merkSchluessel = (id: string) => imSpeicher(`bot-knopf:${id}`);

function gemerkt(id: string): number | null {
  try {
    const wert = localStorage.getItem(merkSchluessel(id));
    return wert === null ? null : Number(wert);
  } catch {
    return null;
  }
}

export function BotKnoepfe({
  nachricht,
  knoepfe,
  einmal,
}: {
  nachricht: string;
  knoepfe: string[];
  einmal?: boolean;
}) {
  const [gewaehlt, setGewaehlt] = useState<number | null>(() => gemerkt(nachricht));
  const [busy, setBusy] = useState(false);
  const gesperrt = busy || (einmal === true && gewaehlt !== null);

  async function druecken(i: number) {
    setBusy(true);
    try {
      await botsApi.knopf(nachricht, i);
      setGewaehlt(i);
      try {
        localStorage.setItem(merkSchluessel(nachricht), String(i));
      } catch {
        /* nur Bequemlichkeit */
      }
    } catch (error) {
      const text = errorMessage(error, tr('Knopf nicht angekommen'));
      toast(text, 'error');
      if (/schon gewählt/.test(text) && gewaehlt === null) setGewaehlt(-1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bot-knopfreihe" role="group" aria-label={tr('Antworten an den Bot')}>
      {knoepfe.map((k, i) => (
        <button
          key={i}
          type="button"
          className={`btn btn-sm bot-knopf${gewaehlt === i ? ' bot-knopf-gewaehlt' : ''}`}
          aria-pressed={gewaehlt === i}
          disabled={gesperrt}
          onClick={(e) => {
            e.stopPropagation();
            void druecken(i);
          }}
        >
          {gewaehlt === i ? '✓ ' : ''}
          {k}
        </button>
      ))}
    </div>
  );
}
