/**
 * Felder der neueren Bausteine: Knöpfe, Rechnen, Daten abrufen, Text
 * bearbeiten, Zähler je Zeitraum, Zufallsweiche, Für jeden, Teilablauf –
 * dazu Bedingung „Zähler“, Auslöser „Knopf gedrückt“ und der Ablauf von
 * „Wert merken“. Ausgelagert, damit `Felder.tsx` überschaubar bleibt.
 */
import { LangText } from '../../components/LangText.js';
import { createContext, useContext } from 'react';
import {
  BOT_GRENZEN,
  EINHEIT_TEXT,
  RECHEN_TEXT,
  TEXT_ART_TEXT,
  ZEITRAUM_TEXT,
  type Aktion,
  type AktionArt,
  type Bedingung,
  type Bereich,
  type RechenArt,
  type TextArt,
  type Zeitraum,
} from '@initiative/shared';
import { TextMitPlatzhaltern, Zahl } from './Felder.js';
import { tr } from '../../lib/sprache.js';

/** Die Teilabläufe des Bots (für die Auswahl in „Teilablauf ausführen“). */
export const BotTeilablaeufe = createContext<{ id: string; name: string }[]>([]);

type Setze = (teil: Partial<AktionArt>) => void;

export function BereichWahl({
  wert,
  onChange,
  label = tr('Für wen'),
}: {
  wert: Bereich | undefined;
  onChange: (b: Bereich) => void;
  label?: string;
}) {
  return (
    <select
      className="select"
      aria-label={label}
      value={wert ?? 'chat'}
      onChange={(e) => onChange(e.target.value as Bereich)}
    >
      <option value="chat">{tr('für den Chat')}</option>
      <option value="person">{tr('je Person')}</option>
      <option value="lauf">{tr('nur in diesem Lauf')}</option>
    </select>
  );
}

function Eingabe({
  label,
  wert,
  onChange,
  max = 200,
  platzhalter,
}: {
  label: string;
  wert: string;
  onChange: (t: string) => void;
  max?: number;
  platzhalter?: string;
}) {
  return (
    <label className="bot-feld">
      <span>{label}</span>
      <input
        className="input"
        value={wert}
        maxLength={max}
        placeholder={platzhalter}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function ZeitraumWahl({ wert, onChange }: { wert: Zeitraum; onChange: (z: Zeitraum) => void }) {
  return (
    <select
      className="select"
      aria-label={tr('Zeitraum')}
      value={wert}
      onChange={(e) => onChange(e.target.value as Zeitraum)}
    >
      {(Object.keys(ZEITRAUM_TEXT) as Zeitraum[]).map((z) => (
        <option key={z} value={z}>
          {tr('je {wert}', {
            wert: { stunde: tr('Stunde'), tag: tr('Tag'), woche: tr('Woche'), monat: tr('Monat') }[
              z
            ],
          })}
        </option>
      ))}
    </select>
  );
}

function ZielVariable({
  variable,
  bereich,
  setze,
  pflicht,
}: {
  variable: string | null | undefined;
  bereich: Bereich | undefined;
  setze: Setze;
  pflicht?: boolean;
}) {
  return (
    <div className="row bot-zeile">
      <Eingabe
        label={pflicht ? tr('Ergebnis in Variable') : tr('Ergebnis auch in Variable (optional)')}
        wert={variable ?? ''}
        max={40}
        onChange={(t) => setze({ variable: t || null } as Partial<AktionArt>)}
      />
      <BereichWahl wert={bereich} onChange={(b) => setze({ bereich: b } as Partial<AktionArt>)} />
    </div>
  );
}

/** Felder der neuen Schritte – `null`, wenn die Art nicht hierher gehört. */
export function AktionFelderFrei({ aktion: a, setze }: { aktion: Aktion; setze: Setze }) {
  const teile = useContext(BotTeilablaeufe);
  switch (a.art) {
    case 'knoepfe':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label={tr('Text')}
            wert={a.text}
            onChange={(t) => setze({ text: t })}
          />
          <label className="stack bot-feld">
            <span>
              {tr('Knöpfe (einer je Zeile, 2 bis {knoepfe}, je höchstens {knopfText} Zeichen)', {
                knoepfe: BOT_GRENZEN.knoepfe,
                knopfText: BOT_GRENZEN.knopfText,
              })}
            </span>
            <textarea
              className="textarea"
              rows={3}
              aria-label={tr('Knöpfe')}
              value={a.knoepfe.join('\n')}
              onChange={(e) =>
                setze({
                  knoepfe: e.target.value
                    .split('\n')
                    .slice(0, BOT_GRENZEN.knoepfe)
                    .filter((x, i, l) => x.trim() || i < l.length - 1),
                })
              }
            />
          </label>
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={!!a.einmal}
              onChange={(e) => setze({ einmal: e.target.checked })}
            />
            <span>{tr('Nur einmal je Person drücken')}</span>
          </label>
          <p className="muted bot-hinweis">
            {tr(
              'Ein Druck löst „Knopf gedrückt“ aus ({knopf} = Beschriftung) und beantwortet ein offenes „Fragen und warten“ dieser Person.',
            )}
          </p>
        </div>
      );
    case 'rechnen': {
      const zwei = !['runden', 'abs'].includes(a.op);
      return (
        <div className="stack">
          <div className="row bot-zeile">
            <Eingabe
              label={tr('Wert')}
              wert={a.a}
              onChange={(t) => setze({ a: t })}
              platzhalter={tr('3, punkte oder {wert:punkte}')}
            />
            <select
              className="select"
              aria-label={tr('Rechenart')}
              value={a.op}
              onChange={(e) => setze({ op: e.target.value as RechenArt })}
            >
              {(Object.keys(RECHEN_TEXT) as RechenArt[]).map((op) => (
                <option key={op} value={op}>
                  {RECHEN_TEXT[op]}
                </option>
              ))}
            </select>
            {zwei && (
              <Eingabe
                label={tr('zweiter Wert')}
                wert={a.b ?? ''}
                onChange={(t) => setze({ b: t })}
              />
            )}
            {a.op === 'runden' && (
              <Zahl
                label={tr('Stellen')}
                wert={a.stellen ?? 0}
                min={0}
                max={6}
                onChange={(n) => setze({ stellen: n })}
              />
            )}
          </div>
          <ZielVariable variable={a.variable} bereich={a.bereich} setze={setze} />
          <p className="muted bot-hinweis">
            {tr('Komma oder Punkt gehen beide. Das Ergebnis steht in {ergebnis}.')}
          </p>
        </div>
      );
    }
    case 'abrufen':
      return (
        <div className="stack">
          <Eingabe
            label={tr('Adresse (nur vom Betreiber freigegebene Hosts)')}
            wert={a.url}
            max={500}
            onChange={(t) => setze({ url: t })}
            platzhalter="https://api.example.org/wetter?ort={args}"
          />
          <Eingabe
            label={tr('JSON-Feld (leer = Text)')}
            wert={a.pfad ?? ''}
            onChange={(t) => setze({ pfad: t || null })}
            platzhalter={tr('daten.temperatur oder liste[0].name')}
          />
          <ZielVariable variable={a.variable} bereich={a.bereich} setze={setze} pflicht />
          <p className="muted bot-hinweis">
            {tr(
              'Nur GET, höchstens 5 Sekunden und 256 KB. Platzhalter in der Adresse werden URL-kodiert; {ergebnis} ist der HTTP-Status.',
            )}
          </p>
        </div>
      );
    case 'text_bearbeiten':
      return (
        <div className="stack">
          <select
            className="select"
            aria-label={tr('Was tun')}
            value={a.op}
            onChange={(e) => setze({ op: e.target.value as TextArt })}
          >
            {(Object.keys(TEXT_ART_TEXT) as TextArt[]).map((op) => (
              <option key={op} value={op}>
                {TEXT_ART_TEXT[op]}
              </option>
            ))}
          </select>
          <TextMitPlatzhaltern
            label={a.op === 'anhaengen' ? tr('Anhängen') : tr('Text')}
            wert={a.text}
            zeilen={2}
            onChange={(t) => setze({ text: t })}
          />
          {a.op === 'ersetzen' && (
            <div className="row bot-zeile">
              <Eingabe
                label={tr('Suchen')}
                wert={a.suche ?? ''}
                onChange={(t) => setze({ suche: t })}
              />
              <Eingabe
                label={tr('Ersetzen durch')}
                wert={a.ersatz ?? ''}
                onChange={(t) => setze({ ersatz: t })}
              />
            </div>
          )}
          {(a.op === 'teilen' || a.op === 'anhaengen') && (
            <Eingabe
              label={
                a.op === 'teilen'
                  ? tr('Trenner (Standard ,)')
                  : tr('Trenner (Standard Zeilenumbruch)')
              }
              wert={a.trenner ?? ''}
              max={20}
              onChange={(t) => setze({ trenner: t || undefined })}
            />
          )}
          {a.op === 'teilstueck' && (
            <div className="row bot-zeile">
              <Zahl
                label={tr('von Zeichen')}
                wert={a.von ?? 1}
                min={1}
                max={2000}
                onChange={(n) => setze({ von: n })}
              />
              <Zahl
                label={tr('bis Zeichen')}
                wert={a.bis ?? 10}
                min={1}
                max={2000}
                onChange={(n) => setze({ bis: n })}
              />
            </div>
          )}
          <ZielVariable
            variable={a.variable}
            bereich={a.bereich}
            setze={setze}
            pflicht={a.op === 'teilen' || a.op === 'anhaengen'}
          />
        </div>
      );
    case 'zaehler':
      return (
        <div className="row bot-zeile">
          <Eingabe
            label={tr('Zähler')}
            wert={a.name}
            max={40}
            onChange={(t) => setze({ name: t })}
          />
          <ZeitraumWahl wert={a.zeitraum} onChange={(z) => setze({ zeitraum: z })} />
          <BereichWahl wert={a.bereich} onChange={(b) => setze({ bereich: b })} />
        </div>
      );
    case 'zufallsweiche':
      return (
        <div className="stack">
          {a.gewichte.map((g, i) => (
            <div key={i} className="row bot-zeile">
              <Zahl
                label={tr('Weg {i}: Gewicht', { i: i + 1 })}
                wert={g}
                min={1}
                max={100}
                onChange={(n) => setze({ gewichte: a.gewichte.map((x, j) => (j === i ? n : x)) })}
              />
              {a.gewichte.length > 2 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={tr('Weg {i} entfernen', { i: i + 1 })}
                  onClick={() => setze({ gewichte: a.gewichte.filter((_, j) => j !== i) })}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
          {a.gewichte.length < BOT_GRENZEN.weichen && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setze({ gewichte: [...a.gewichte, 50] })}
            >
              {tr('＋ Weg')}
            </button>
          )}
          <p className="muted bot-hinweis">
            {tr('Genau ein Weg läuft – zufällig nach Gewicht (z. B. 70 und 30).')}
          </p>
        </div>
      );
    case 'fuer_jeden':
      return (
        <div className="stack">
          <div className="row bot-zeile">
            <select
              className="select"
              aria-label={tr('Einträge aus')}
              value={a.quelle}
              onChange={(e) => setze({ quelle: e.target.value as typeof a.quelle })}
            >
              <option value="liste">{tr('Anmeldeliste')}</option>
              <option value="variable">{tr('Variable (Liste oder Text mit Trenner)')}</option>
              <option value="mitglieder">{tr('Mitglieder des Chats')}</option>
            </select>
            {a.quelle !== 'mitglieder' && (
              <Eingabe
                label={a.quelle === 'liste' ? tr('Liste') : tr('Variable')}
                wert={a.name ?? ''}
                max={40}
                onChange={(t) => setze({ name: t || undefined })}
              />
            )}
            {a.quelle === 'variable' && (
              <>
                <Eingabe
                  label={tr('Trenner (Standard ,)')}
                  wert={a.trenner ?? ''}
                  max={20}
                  onChange={(t) => setze({ trenner: t || undefined })}
                />
                <BereichWahl wert={a.bereich} onChange={(b) => setze({ bereich: b })} />
              </>
            )}
          </div>
          <div className="row bot-zeile">
            <label className="bot-feld">
              <span>{tr('Je Eintrag auch Teilablauf ausführen')}</span>
              <select
                className="select"
                aria-label={tr('Teilablauf je Eintrag')}
                value={a.teilablauf ?? ''}
                onChange={(e) => setze({ teilablauf: e.target.value || null })}
              >
                <option value="">{tr('– keiner (nur Kästchen am Ausgang „je Eintrag“) –')}</option>
                {teile.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <Zahl
              label={tr('höchstens Einträge')}
              wert={a.max ?? BOT_GRENZEN.durchgaenge}
              min={1}
              max={BOT_GRENZEN.durchgaenge}
              onChange={(n) => setze({ max: n })}
            />
          </div>
          <LangText className="muted bot-hinweis">
            {tr(
              '{eintrag} ist der aktuelle Eintrag, {nr} seine Nummer. Höchstens {durchgaenge} Durchgänge und 5 Nachrichten je Lauf – Ergebnisse mit „Text bearbeiten → anhängen“ sammeln und am Ausgang „fertig“ einmal senden.',
              { durchgaenge: BOT_GRENZEN.durchgaenge },
            )}
          </LangText>
        </div>
      );
    case 'teilablauf':
      return (
        <label className="bot-feld">
          <span>{tr('Teilablauf')}</span>
          <select
            className="select"
            aria-label={tr('Teilablauf')}
            value={a.teilablauf}
            onChange={(e) => setze({ teilablauf: e.target.value })}
          >
            {!teile.some((t) => t.id === a.teilablauf) && (
              <option value={a.teilablauf}>{tr('– bitte wählen –')}</option>
            )}
            {teile.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      );
    default:
      return null;
  }
}

/** „läuft ab nach …“ für „Wert merken“. */
export function AblaufFelder({ aktion: a, setze }: { aktion: Aktion; setze: Setze }) {
  if (a.art !== 'merken') return null;
  return (
    <div className="row bot-zeile">
      <label className="row bot-haken">
        <input
          type="checkbox"
          checked={!!a.ablauf}
          onChange={(e) =>
            setze({ ablauf: e.target.checked ? { dauer: 1, einheit: 'tage' } : null })
          }
        />
        <span>{tr('läuft ab nach')}</span>
      </label>
      {a.ablauf && (
        <>
          <Zahl
            label={tr('Dauer')}
            wert={a.ablauf.dauer}
            min={1}
            max={525600}
            onChange={(n) => setze({ ablauf: { ...a.ablauf!, dauer: n } })}
          />
          <select
            className="select"
            aria-label={tr('Einheit des Ablaufs')}
            value={a.ablauf.einheit}
            onChange={(e) =>
              setze({
                ablauf: { ...a.ablauf!, einheit: e.target.value as 'minuten' | 'stunden' | 'tage' },
              })
            }
          >
            {(['minuten', 'stunden', 'tage'] as const).map((k) => (
              <option key={k} value={k}>
                {EINHEIT_TEXT[k]}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

/** Bedingung „Zähler je Zeitraum“. */
export function ZaehlerBedingung({
  bedingung: b,
  onChange,
}: {
  bedingung: Extract<Bedingung, { art: 'zaehler' }>;
  onChange: (b: Bedingung) => void;
}) {
  return (
    <div className="row bot-zeile">
      <Eingabe
        label={tr('Zähler')}
        wert={b.name}
        max={40}
        onChange={(t) => onChange({ ...b, name: t })}
      />
      <ZeitraumWahl wert={b.zeitraum} onChange={(z) => onChange({ ...b, zeitraum: z })} />
      <select
        className="select"
        aria-label={tr('Vergleich')}
        value={b.op}
        onChange={(e) => onChange({ ...b, op: e.target.value as typeof b.op })}
      >
        <option value="mindestens">{tr('mindestens (≥)')}</option>
        <option value="hoechstens">{tr('höchstens (≤)')}</option>
        <option value="gleich">{tr('genau (=)')}</option>
      </select>
      <Zahl
        label={tr('mal')}
        wert={b.anzahl}
        min={0}
        max={1000000}
        onChange={(n) => onChange({ ...b, anzahl: n })}
      />
      <BereichWahl wert={b.bereich} onChange={(x) => onChange({ ...b, bereich: x })} />
    </div>
  );
}
