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
import { tr } from '../../lib/sprache.js';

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
  let knopf = tr('Übersetzen');
  let moeglich = true;
  switch (plan.weg.art) {
    case 'geraet':
      hinweis = tr('Wird auf diesem Gerät übersetzt – der Text verlässt es nicht.');
      break;
    case 'paket-fehlt':
      hinweis = tr(
        'Dafür fehlt auf diesem Gerät das Sprachpaket {map} (ca. {formatBytes}). Es wird einmal geladen und bleibt dann hier.',
        {
          map: plan.weg.sprachen.map(name).join(tr(' und ')),
          formatBytes: formatBytes(plan.weg.groesse),
        },
      );
      knopf = tr('Sprachpaket laden und übersetzen');
      break;
    case 'server':
      hinweis = tr(
        'Für diese Sprachen gibt es kein Sprachpaket für das Gerät. Der Text geht dafür an euren eigenen Server, nicht an einen fremden Dienst.',
      );
      knopf = tr('Über den Server übersetzen');
      break;
    case 'gleich':
      hinweis = tr('Die Nachricht ist schon auf {name}.', { name: name(wahl.ziel) });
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
        toast(
          fehler instanceof Error ? fehler.message : tr('Übersetzen hat nicht geklappt'),
          'error',
        );
      },
    );
  }

  return (
    <div className="stack" data-testid="uebersetzen-wahl">
      <SprachAuswahl
        id="uebersetzen-von"
        label={tr('Von')}
        wert={wahl.quelle ?? ''}
        leerText={tr('Automatisch erkennen{wert}', {
          wert: plan.erkannt ? ` (${name(plan.erkannt)})` : '',
        })}
        sprachen={quellSprachen(state)}
        onWahl={(code) => setWahl({ ...wahl, quelle: code || null })}
      />
      <SprachAuswahl
        id="uebersetzen-nach"
        label={tr('Nach')}
        wert={wahl.ziel}
        sprachen={zielSprachen(state)}
        onWahl={(code) => setWahl({ ...wahl, ziel: code })}
      />
      <p className="prf-hint" role="note" data-weg={plan.weg.art}>
        {hinweis}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={!moeglich} onClick={los}>
          {knopf}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onZurueck}>
          {tr('Zurück')}
        </button>
      </div>
    </div>
  );
}

/**
 * Sprachfeld mit Suche: Bei 50+ Sprachen ist eine blanke Auswahlliste auf dem
 * Handy mühsam. Das Suchfeld filtert nach Name und Code; die gewählte Sprache
 * bleibt immer in der Liste, damit das Feld nie leer springt.
 */
function SprachAuswahl({
  id,
  label,
  wert,
  leerText,
  sprachen,
  onWahl,
}: {
  id: string;
  label: string;
  wert: string;
  leerText?: string;
  sprachen: { code: string; name: string }[];
  onWahl: (code: string) => void;
}) {
  const [suche, setSuche] = useState('');
  const s = suche.trim().toLowerCase();
  const treffer = s
    ? sprachen.filter(
        (sprache) =>
          sprache.code === wert || `${sprache.name} ${sprache.code}`.toLowerCase().includes(s),
      )
    : sprachen;
  function suchen(text: string) {
    setSuche(text);
    const t = text.trim().toLowerCase();
    if (!t) return;
    // Genau ein Treffer: gleich wählen, ein Tipp weniger.
    const passend = sprachen.filter((sprache) =>
      `${sprache.name} ${sprache.code}`.toLowerCase().includes(t),
    );
    if (passend.length === 1 && passend[0].code !== wert) onWahl(passend[0].code);
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        type="search"
        className="input"
        placeholder={tr('Sprache suchen …')}
        aria-label={
          id === 'uebersetzen-von' ? tr('Ausgangssprache suchen') : tr('Zielsprache suchen')
        }
        value={suche}
        onChange={(event) => suchen(event.target.value)}
        data-testid={`${id}-suche`}
      />
      <select
        id={id}
        className="select"
        value={wert}
        onChange={(event) => onWahl(event.target.value)}
      >
        {leerText !== undefined && <option value="">{leerText}</option>}
        {treffer.map((sprache) => (
          <option key={sprache.code} value={sprache.code}>
            {sprache.name}
          </option>
        ))}
      </select>
      {s && treffer.length === 0 && <p className="prf-hint">{tr('Keine Sprache gefunden.')}</p>}
    </div>
  );
}
