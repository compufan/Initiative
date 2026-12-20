import { useEffect, useState } from 'react';
import {
  browserSprachen,
  leseZielEinstellung,
  schreibeZielEinstellung,
  sprachName,
  sprachenLaden,
  uebersetzenMoeglich,
  useUebersetzen,
  zielSprache,
} from '../../lib/uebersetzen.js';

/**
 * In welche Sprache „Übersetzen“ im Nachrichtenmenü übersetzt.
 *
 * Nur zu sehen, wenn der Server einen eigenen Übersetzungsdienst hat. Gilt
 * für dieses Gerät (wie die Karten-App): Die Vorgabe folgt der Sprache des
 * Browsers, und die ist je Gerät verschieden.
 */
export function UebersetzenCard() {
  const an = useUebersetzen(uebersetzenMoeglich);
  const sprachen = useUebersetzen((state) => state.sprachen) ?? [];
  const [gewaehlt, setGewaehlt] = useState<string | null>(() => leseZielEinstellung());

  useEffect(() => {
    void sprachenLaden();
  }, []);

  if (!an) return null;
  const automatisch = zielSprache(null, browserSprachen(), sprachen);

  return (
    <section className="card stack" id="uebersetzen" aria-labelledby="prf-uebersetzen-title">
      <h2 className="prf-block-title" id="prf-uebersetzen-title">
        Übersetzen
      </h2>
      <p className="prf-hint">
        „Übersetzen“ im Menü einer Nachricht zeigt die Übersetzung unter dem Original. Übersetzt
        wird auf dem eigenen Server – der Text geht an keinen fremden Dienst. Gilt nur für dieses
        Gerät.
      </p>
      <div className="field">
        <label htmlFor="uebersetzen-ziel">Übersetzen in</label>
        <select
          id="uebersetzen-ziel"
          className="select"
          value={gewaehlt ?? ''}
          onChange={(event) => {
            const code = event.target.value || null;
            schreibeZielEinstellung(code);
            setGewaehlt(code);
          }}
        >
          <option value="">Automatisch ({sprachName(automatisch, sprachen)})</option>
          {sprachen.map((sprache) => (
            <option key={sprache.code} value={sprache.code}>
              {sprachName(sprache.code, sprachen)}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}
