import { useState } from 'react';
import { formatBytes } from '@initiative/shared';
import type { ChatMessage } from '../../state/chat.js';
import {
  nachrichtUebersetzen,
  quellSprachen,
  schreibeZielEinstellung,
  sprachName,
  startWahl,
  uebersetzenPlanen,
  useUebersetzen,
  zielSprachen,
  type UebersetzenWahl,
} from '../../lib/uebersetzen.js';
import { toast } from '../../state/ui.js';

/**
 * „Übersetzen“ im Nachrichtenblatt: von welcher Sprache in welche.
 *
 * Steht IM Blatt der Nachricht statt in einem eigenen – ein Blatt im Blatt
 * schloss beim ersten Tipp das äussere. Unter den beiden Feldern steht,
 * welcher Weg es wird (`uebersetzenPlanen`): auf dem Gerät, erst ein
 * Sprachpaket laden (der Knopf ist dann die Bestätigung), oder der eigene
 * Server – dann sagt es das, denn dafür verlässt der Text das Gerät.
 */
export function UebersetzenWahlBlatt({
  message,
  onFertig,
  onZurueck,
}: {
  message: ChatMessage;
  onFertig: () => void;
  onZurueck: () => void;
}) {
  const state = useUebersetzen();
  const [wahl, setWahl] = useState<UebersetzenWahl>(() => startWahl(state));
  const body = message.body ?? '';
  const plan = uebersetzenPlanen(body, wahl, state);
  const sprachen = state.sprachen ?? [];
  const name = (code: string) => sprachName(code, sprachen);

  let hinweis: string;
  let knopf = 'Übersetzen';
  let moeglich = true;
  switch (plan.weg.art) {
    case 'geraet':
      hinweis = 'Wird auf diesem Gerät übersetzt – der Text verlässt es nicht.';
      break;
    case 'paket-fehlt':
      hinweis = `Dafür fehlt auf diesem Gerät das Sprachpaket ${plan.weg.sprachen
        .map(name)
        .join(
          ' und ',
        )} (ca. ${formatBytes(plan.weg.groesse)}). Es wird einmal geladen und bleibt dann hier.`;
      knopf = 'Sprachpaket laden und übersetzen';
      break;
    case 'server':
      hinweis =
        'Für diese Sprachen gibt es kein Sprachpaket für das Gerät. Der Text geht dafür an euren eigenen Server, nicht an einen fremden Dienst.';
      knopf = 'Über den Server übersetzen';
      break;
    case 'gleich':
      hinweis = `Die Nachricht ist schon auf ${name(wahl.ziel)}.`;
      moeglich = false;
      break;
    case 'keiner':
      hinweis = plan.weg.grund;
      moeglich = false;
      break;
  }

  function los() {
    schreibeZielEinstellung(wahl.ziel);
    onFertig();
    nachrichtUebersetzen(message.id, body, wahl, plan.weg.art === 'paket-fehlt').catch(
      (fehler: unknown) => {
        toast(fehler instanceof Error ? fehler.message : 'Übersetzen hat nicht geklappt', 'error');
      },
    );
  }

  return (
    <div className="stack" data-testid="uebersetzen-wahl">
      <div className="field">
        <label htmlFor="uebersetzen-von">Von</label>
        <select
          id="uebersetzen-von"
          className="select"
          value={wahl.quelle ?? ''}
          onChange={(event) => setWahl({ ...wahl, quelle: event.target.value || null })}
        >
          <option value="">
            Automatisch erkennen{plan.erkannt ? ` (${name(plan.erkannt)})` : ''}
          </option>
          {quellSprachen(state).map((sprache) => (
            <option key={sprache.code} value={sprache.code}>
              {sprache.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="uebersetzen-nach">Nach</label>
        <select
          id="uebersetzen-nach"
          className="select"
          value={wahl.ziel}
          onChange={(event) => setWahl({ ...wahl, ziel: event.target.value })}
        >
          {zielSprachen(state).map((sprache) => (
            <option key={sprache.code} value={sprache.code}>
              {sprache.name}
            </option>
          ))}
        </select>
      </div>
      <p className="prf-hint" role="note" data-weg={plan.weg.art}>
        {hinweis}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={!moeglich} onClick={los}>
          {knopf}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onZurueck}>
          Zurück
        </button>
      </div>
    </div>
  );
}
