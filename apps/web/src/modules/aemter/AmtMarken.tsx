import type { AmtDto } from './aemterApi.js';
import { amtText } from './logik.js';
import './aemter.css';

/** Die Ämter einer Person als kleine Abzeichen neben dem Namen. */
export function AmtMarken({
  aemter,
  kurz = false,
  zeile = false,
}: {
  aemter: readonly AmtDto[] | undefined;
  /** Nur die Emojis (der Name steht für Vorlesehilfen und als Tooltip da). */
  kurz?: boolean;
  /** Als eigene Zeile unter dem Namen statt daneben. */
  zeile?: boolean;
}) {
  if (!aemter || aemter.length === 0) return null;
  return (
    <span className={`amt-marken${zeile ? ' amt-marken-zeile' : ''}`} data-testid="amt-marken">
      {aemter.map((amt) => (
        <span key={amt.id} className="amt-marke" title={amt.name}>
          {kurz ? (
            <>
              <span aria-hidden="true">{amt.emoji}</span>
              <span className="visually-hidden">{amt.name}</span>
            </>
          ) : (
            amtText(amt)
          )}
        </span>
      ))}
    </span>
  );
}
