/**
 * Formularfelder der Bot-Bausteine – gemeinsam für den Assistenten
 * („Wenn … / Und … / Dann …“) und den Knoten-Editor. WARUM eine eigene
 * Datei: Beide Editoren sollen dieselben Felder zeigen, damit eine Regel in
 * beiden gleich aussieht und nur eine Stelle gepflegt wird.
 */
import { createContext, useContext, useEffect, useState } from 'react';
import {
  AUSLOESER_AUSWAHL,
  BOT_GRENZEN,
  EINHEIT_TEXT,
  PLATZHALTER,
  VERGLEICHE,
  VERGLEICH_TEXT,
  type Quelle,
  type Vergleich,
  type Aktion,
  type AktionArt,
  type Ausloeser,
  type Bedingung,
} from '@initiative/shared';
import { AblaufFelder, AktionFelderFrei, ZaehlerBedingung } from './FelderFrei.js';
import { tr } from '../../lib/sprache.js';

const TAGE_KURZ = [tr('Mo'), tr('Di'), tr('Mi'), tr('Do'), tr('Fr'), tr('Sa'), tr('So')];

/** Mitglieder des Chats – für die Empfängerauswahl von „E-Mail senden“. */
export const BotMitglieder = createContext<{ id: string; name: string }[]>([]);

/** Auswahl der Bedingungen (Assistent „Und …“ und „Verzweigen“). */
export const BEDINGUNG_AUSWAHL: { art: Bedingung['art']; label: string }[] = [
  { art: 'nachricht', label: tr('Nachricht enthält …') },
  { art: 'absender_admin', label: tr('nur wenn Admin') },
  { art: 'uhrzeit', label: tr('nur zu bestimmten Uhrzeiten') },
  { art: 'wochentag', label: tr('nur an bestimmten Tagen') },
  { art: 'variable', label: tr('nur wenn Wert gleich …') },
  { art: 'zufall', label: tr('nur mit Wahrscheinlichkeit …') },
  { art: 'vergleich', label: tr('Wert vergleichen (Text, Zahl, Antwort …)') },
  { art: 'zaehler', label: tr('Zähler je Zeitraum (≥ / ≤ n)') },
];

const QUELLEN: { wert: Quelle; label: string }[] = [
  { wert: 'text', label: tr('Nachrichtentext') },
  { wert: 'args', label: tr('Text nach dem Befehl') },
  { wert: 'arg', label: tr('Argument Nr. …') },
  { wert: 'variable', label: tr('Variable') },
  { wert: 'antwort', label: tr('Antwort aus „Warten“') },
  { wert: 'vorlage', label: tr('eigener Text mit Platzhaltern') },
];

const OHNE_WERT = new Set<Vergleich>(['leer', 'nicht_leer', 'zahl']);

export function neueBedingung(art: string): Bedingung | null {
  switch (art) {
    case 'absender_admin':
      return { art: 'absender_admin', ist: true };
    case 'uhrzeit':
      return { art: 'uhrzeit', von: '08:00', bis: '22:00', zeitzone: 'Europe/Berlin' };
    case 'wochentag':
      return { art: 'wochentag', tage: [1, 2, 3, 4, 5], zeitzone: 'Europe/Berlin' };
    case 'variable':
      return { art: 'variable', name: 'wert', gleich: tr('ja') };
    case 'zufall':
      return { art: 'zufall', prozent: 50 };
    case 'nachricht':
      return { art: 'nachricht', muster: tr('ja'), modus: 'wort' };
    case 'vergleich':
      return { art: 'vergleich', quelle: 'args', op: 'enthaelt', wert: tr('ja') };
    case 'zaehler':
      return {
        art: 'zaehler',
        name: 'nutzung',
        zeitraum: 'tag',
        op: 'mindestens',
        anzahl: 3,
        bereich: 'person',
      };
    default:
      return null;
  }
}

/* ---------- Felder --------------------------------------------------------- */

export function Zahl({
  label,
  wert,
  min,
  max,
  onChange,
}: {
  label: string;
  wert: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  /*
   * Eigener Text während des Tippens: Vorher wurde jeder Tastendruck sofort
   * begrenzt („0“ und „-“ wurden zu `min`). Bei „um“ (min −1000) liess sich so
   * weder 0 noch eine negative Zahl tippen, und bei min 5 wurde aus der ersten
   * Ziffer von „30“ sofort 5. Übernommen wird jetzt jede gültige Zahl im
   * Bereich; begrenzt wird erst beim Verlassen des Felds.
   */
  const [text, setText] = useState(String(wert));
  useEffect(() => {
    setText((alt) => (alt.trim() !== '' && Number(alt) === wert ? alt : String(wert)));
  }, [wert]);
  const begrenzt = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <label className="bot-feld bot-feld-zahl">
      <span>{label}</span>
      <input
        className="input"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={text}
        onChange={(e) => {
          const roh = e.target.value;
          setText(roh);
          const n = Number(roh);
          if (roh.trim() !== '' && Number.isFinite(n) && n >= min && n <= max && n !== wert) {
            onChange(n);
          }
        }}
        onBlur={() => {
          const n = Number(text);
          const neu = text.trim() !== '' && Number.isFinite(n) ? begrenzt(n) : wert;
          setText(String(neu));
          if (neu !== wert) onChange(neu);
        }}
      />
    </label>
  );
}

export function Uhrzeit({
  wert,
  onChange,
  label = tr('um##uhrzeit'),
}: {
  wert: string;
  onChange: (s: string) => void;
  label?: string;
}) {
  return (
    <label className="bot-feld bot-feld-zahl">
      <span>{label}</span>
      <input
        className="input"
        type="time"
        value={wert}
        onChange={(e) => onChange(e.target.value || '00:00')}
      />
    </label>
  );
}

export function Tage({ tage, onChange }: { tage: number[]; onChange: (t: number[]) => void }) {
  return (
    <div className="bot-tage" role="group" aria-label={tr('Wochentage')}>
      {TAGE_KURZ.map((t, i) => {
        const nr = i + 1;
        const an = tage.includes(nr);
        return (
          <button
            key={t}
            type="button"
            className="bot-tag"
            aria-pressed={an}
            onClick={() => onChange(an ? tage.filter((x) => x !== nr) : [...tage, nr].sort())}
          >
            {t}
          </button>
        );
      })}
    </div>
  );
}

/** Textfeld mit Platzhalter-Auswahl darunter. */
export function TextMitPlatzhaltern({
  label,
  wert,
  onChange,
  zeilen = 3,
}: {
  label: string;
  wert: string;
  onChange: (s: string) => void;
  zeilen?: number;
}) {
  return (
    <div className="stack bot-feld">
      <label className="stack">
        <span>{label}</span>
        <textarea
          className="textarea"
          rows={zeilen}
          maxLength={BOT_GRENZEN.text}
          value={wert}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <select
        className="select bot-platzhalter"
        aria-label={tr('Platzhalter in „{label}“ einfügen', { label })}
        value=""
        onChange={(e) => {
          if (e.target.value)
            onChange(`${wert}${wert && !wert.endsWith(' ') ? ' ' : ''}${e.target.value}`);
        }}
      >
        <option value="">{tr('Platzhalter einfügen …')}</option>
        {PLATZHALTER.map((p) => (
          <option key={p.name} value={p.name}>
            {p.name} – {p.erklaerung}
          </option>
        ))}
      </select>
    </div>
  );
}

export function AusloeserFelder({
  ausloeser: a,
  onChange,
}: {
  ausloeser: Ausloeser;
  onChange: (a: Ausloeser) => void;
}) {
  return (
    <div className="stack">
      <select
        className="select"
        aria-label={tr('Auslöser')}
        value={a.art}
        onChange={(e) => {
          const wahl = AUSLOESER_AUSWAHL.find((x) => x.art === e.target.value);
          if (wahl) onChange(wahl.neu());
        }}
      >
        {AUSLOESER_AUSWAHL.map((x) => (
          <option key={x.art} value={x.art}>
            {x.label}
          </option>
        ))}
      </select>
      {a.art === 'befehl' && (
        <label className="bot-feld">
          <span>{tr('Befehl')}</span>
          <span className="row bot-befehl">
            <span aria-hidden="true">/</span>
            <input
              className="input"
              value={a.befehl.replace(/^\//, '')}
              maxLength={32}
              onChange={(e) => onChange({ ...a, befehl: e.target.value.replace(/\s/g, '') })}
            />
          </span>
        </label>
      )}
      {a.art === 'nachricht' && (
        <>
          <label className="bot-feld">
            <span>{tr('Wort oder Ausdruck (* und ? als Platzhalter)')}</span>
            <input
              className="input"
              value={a.muster}
              maxLength={BOT_GRENZEN.muster}
              onChange={(e) => onChange({ ...a, muster: e.target.value })}
            />
          </label>
          <select
            className="select"
            aria-label={tr('Vergleich')}
            value={a.modus ?? 'enthaelt'}
            onChange={(e) => onChange({ ...a, modus: e.target.value as typeof a.modus })}
          >
            <option value="wort">{tr('als ganzes Wort')}</option>
            <option value="enthaelt">{tr('irgendwo enthalten')}</option>
            <option value="beginnt">{tr('am Anfang')}</option>
            <option value="genau">{tr('genau die ganze Nachricht')}</option>
          </select>
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={a.grossKlein ?? false}
              onChange={(e) => onChange({ ...a, grossKlein: e.target.checked })}
            />
            {tr('Groß-/Kleinschreibung beachten')}
          </label>
        </>
      )}
      {a.art === 'zeitplan' && (
        <>
          <select
            className="select"
            aria-label={tr('Wie oft')}
            value={a.rhythmus}
            onChange={(e) => onChange({ ...a, rhythmus: e.target.value as typeof a.rhythmus })}
          >
            <option value="taeglich">{tr('täglich')}</option>
            <option value="woechentlich">{tr('wöchentlich')}</option>
            <option value="monatlich">{tr('monatlich')}</option>
            <option value="einmalig">{tr('einmalig')}</option>
          </select>
          {a.rhythmus === 'woechentlich' && (
            <Tage tage={a.wochentage ?? []} onChange={(t) => onChange({ ...a, wochentage: t })} />
          )}
          {a.rhythmus === 'monatlich' && (
            <Zahl
              label={tr('am Tag')}
              wert={a.tagImMonat ?? 1}
              min={1}
              max={31}
              onChange={(n) => onChange({ ...a, tagImMonat: n })}
            />
          )}
          {a.rhythmus === 'einmalig' && (
            <label className="bot-feld bot-feld-zahl">
              <span>{tr('am')}</span>
              <input
                className="input"
                type="date"
                value={a.datum ?? ''}
                onChange={(e) => onChange({ ...a, datum: e.target.value })}
              />
            </label>
          )}
          <Uhrzeit wert={a.uhrzeit} onChange={(u) => onChange({ ...a, uhrzeit: u })} />
        </>
      )}
      {(a.art === 'monatsende' || a.art === 'geburtstag') && (
        <Uhrzeit wert={a.uhrzeit} onChange={(u) => onChange({ ...a, uhrzeit: u })} />
      )}
      {a.art === 'geburtstag' && (
        <p className="muted bot-hinweis">
          {tr('Nur wer seinen Geburtstag im Profil eingetragen hat.')}
        </p>
      )}
      {a.art === 'termin_naht' && (
        <Zahl
          label={tr('Minuten vorher')}
          wert={a.minuten ?? 60}
          min={5}
          max={10080}
          onChange={(n) => onChange({ ...a, minuten: n })}
        />
      )}
      {a.art === 'knopf' && (
        <label className="bot-feld">
          <span>{tr('Beschriftung des Knopfs (leer = jeder Knopf)')}</span>
          <input
            className="input"
            value={a.knopf ?? ''}
            maxLength={BOT_GRENZEN.knopfText}
            onChange={(e) => onChange({ ...a, knopf: e.target.value })}
          />
        </label>
      )}
      {a.art === 'spam' && (
        <div className="row bot-zeile">
          <Zahl
            label={tr('Nachrichten')}
            wert={a.anzahl}
            min={2}
            max={100}
            onChange={(n) => onChange({ ...a, anzahl: n })}
          />
          <Zahl
            label={tr('in Sekunden')}
            wert={a.sekunden}
            min={5}
            max={600}
            onChange={(n) => onChange({ ...a, sekunden: n })}
          />
        </div>
      )}
    </div>
  );
}

export function BedingungFelder({
  bedingung: b,
  onChange,
}: {
  bedingung: Bedingung;
  onChange: (b: Bedingung) => void;
}) {
  switch (b.art) {
    case 'zaehler':
      return <ZaehlerBedingung bedingung={b} onChange={onChange} />;
    case 'absender_admin':
      return (
        <select
          className="select"
          aria-label={tr('Admin')}
          value={b.ist === false ? tr('nein') : tr('ja')}
          onChange={(e) => onChange({ ...b, ist: e.target.value === 'ja' })}
        >
          <option value={tr('ja')}>{tr('die Person ist Admin')}</option>
          <option value={tr('nein')}>{tr('die Person ist kein Admin')}</option>
        </select>
      );
    case 'uhrzeit':
      return (
        <div className="row bot-zeile">
          <Uhrzeit label={tr('von')} wert={b.von} onChange={(v) => onChange({ ...b, von: v })} />
          <Uhrzeit label={tr('bis')} wert={b.bis} onChange={(v) => onChange({ ...b, bis: v })} />
        </div>
      );
    case 'wochentag':
      return <Tage tage={b.tage} onChange={(t) => onChange({ ...b, tage: t })} />;
    case 'variable':
      return (
        <div className="row bot-zeile">
          <input
            className="input"
            aria-label={tr('Variable')}
            value={b.name}
            onChange={(e) => onChange({ ...b, name: e.target.value })}
          />
          <span>=</span>
          <input
            className="input"
            aria-label={tr('Wert')}
            value={b.gleich}
            onChange={(e) => onChange({ ...b, gleich: e.target.value })}
          />
        </div>
      );
    case 'zufall':
      return (
        <Zahl
          label={tr('Wahrscheinlichkeit %')}
          wert={b.prozent}
          min={0}
          max={100}
          onChange={(n) => onChange({ ...b, prozent: n })}
        />
      );
    case 'nachricht':
      return (
        <div className="stack">
          <label className="bot-feld">
            <span>{tr('Wort oder Ausdruck (* und ? als Platzhalter)')}</span>
            <input
              className="input"
              aria-label={tr('Muster der Bedingung')}
              value={b.muster}
              maxLength={BOT_GRENZEN.muster}
              onChange={(e) => onChange({ ...b, muster: e.target.value })}
            />
          </label>
          <select
            className="select"
            aria-label={tr('Vergleich der Bedingung')}
            value={b.modus ?? 'enthaelt'}
            onChange={(e) => onChange({ ...b, modus: e.target.value as typeof b.modus })}
          >
            <option value="wort">{tr('als ganzes Wort')}</option>
            <option value="enthaelt">{tr('irgendwo enthalten')}</option>
            <option value="beginnt">{tr('am Anfang')}</option>
            <option value="genau">{tr('genau die ganze Nachricht')}</option>
          </select>
        </div>
      );
    case 'vergleich':
      return <VergleichFelder bedingung={b} onChange={onChange} />;
  }
}

function VergleichFelder({
  bedingung: b,
  onChange,
}: {
  bedingung: Extract<Bedingung, { art: 'vergleich' }>;
  onChange: (b: Bedingung) => void;
}) {
  const setze = (teil: Partial<typeof b>) => onChange({ ...b, ...teil });
  const mitName = b.quelle !== 'text' && b.quelle !== 'args';
  return (
    <div className="stack">
      <div className="row bot-zeile">
        <select
          className="select"
          aria-label={tr('Was vergleichen')}
          value={b.quelle}
          onChange={(e) => {
            const quelle = e.target.value as Quelle;
            setze({ quelle, name: quelle === 'arg' ? '1' : quelle === 'vorlage' ? '{name}' : '' });
          }}
        >
          {QUELLEN.map((q) => (
            <option key={q.wert} value={q.wert}>
              {q.label}
            </option>
          ))}
        </select>
        {mitName && (
          <input
            className="input"
            aria-label={
              b.quelle === 'arg'
                ? tr('Nummer des Arguments')
                : b.quelle === 'vorlage'
                  ? tr('Vorlage')
                  : tr('Name der Variable')
            }
            value={b.name ?? ''}
            maxLength={200}
            onChange={(e) => setze({ name: e.target.value })}
          />
        )}
      </div>
      {b.quelle === 'variable' && (
        <select
          className="select"
          aria-label={tr('Bereich der Variable')}
          value={b.bereich ?? 'chat'}
          onChange={(e) => setze({ bereich: e.target.value as 'chat' | 'person' | 'lauf' })}
        >
          <option value="chat">{tr('für den ganzen Chat')}</option>
          <option value="person">{tr('je Person')}</option>
          <option value="lauf">{tr('nur in diesem Lauf')}</option>
        </select>
      )}
      <select
        className="select"
        aria-label={tr('Vergleich')}
        value={b.op}
        onChange={(e) => setze({ op: e.target.value as Vergleich })}
      >
        {VERGLEICHE.map((op) => (
          <option key={op} value={op}>
            {VERGLEICH_TEXT[op]}
          </option>
        ))}
      </select>
      {!OHNE_WERT.has(b.op) && (
        <div className="row bot-zeile">
          <input
            className="input"
            aria-label={b.op === 'zwischen' ? tr('von') : tr('Vergleichswert')}
            placeholder={b.op === 'muster' ? tr('z. B. pizza*') : tr('Wert')}
            value={b.wert ?? ''}
            maxLength={200}
            onChange={(e) => setze({ wert: e.target.value })}
          />
          {b.op === 'zwischen' && (
            <input
              className="input"
              aria-label={tr('bis')}
              value={b.bis ?? ''}
              maxLength={200}
              onChange={(e) => setze({ bis: e.target.value })}
            />
          )}
        </div>
      )}
      <label className="row bot-haken">
        <input
          type="checkbox"
          checked={!!b.grossKlein}
          onChange={(e) => setze({ grossKlein: e.target.checked || undefined })}
        />
        <span>{tr('Gross-/Kleinschreibung beachten')}</span>
      </label>
    </div>
  );
}

/** Art der Bedingung wählen und ihre Felder (für „Verzweigen“ und Knoten). */
export function BedingungWahl({
  bedingung,
  onChange,
}: {
  bedingung: Bedingung;
  onChange: (b: Bedingung) => void;
}) {
  return (
    <div className="stack">
      <select
        className="select"
        aria-label={tr('Art der Bedingung')}
        value={bedingung.art}
        onChange={(e) => {
          const neu = neueBedingung(e.target.value);
          if (neu) onChange(neu);
        }}
      >
        {BEDINGUNG_AUSWAHL.map((x) => (
          <option key={x.art} value={x.art}>
            {x.label}
          </option>
        ))}
      </select>
      <BedingungFelder bedingung={bedingung} onChange={onChange} />
    </div>
  );
}

export function AktionFelder({
  aktion: a,
  onChange,
}: {
  aktion: Aktion;
  onChange: (a: Aktion) => void;
}) {
  const setze = (teil: Partial<AktionArt>) => onChange({ ...a, ...teil } as Aktion);
  switch (a.art) {
    case 'senden':
    case 'antworten':
    case 'erinnern':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label={tr('Text')}
            wert={a.text}
            onChange={(t) => setze({ text: t })}
          />
          {a.art === 'erinnern' && (
            <Zahl
              label={tr('nach Minuten')}
              wert={a.inMinuten}
              min={1}
              max={525600}
              onChange={(n) => setze({ inMinuten: n })}
            />
          )}
        </div>
      );
    case 'verzoegern':
      return (
        <div className="row bot-zeile">
          <Zahl
            label={tr('Dauer')}
            wert={a.dauer}
            min={1}
            max={2592000}
            onChange={(n) => setze({ dauer: n })}
          />
          <select
            className="select"
            aria-label={tr('Einheit')}
            value={a.einheit}
            onChange={(e) => setze({ einheit: e.target.value as typeof a.einheit })}
          >
            {Object.entries(EINHEIT_TEXT).map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </select>
        </div>
      );
    case 'reagieren':
      return (
        <label className="bot-feld bot-feld-zahl">
          <span>{tr('Emoji')}</span>
          <input
            className="input"
            value={a.emoji}
            maxLength={16}
            onChange={(e) => setze({ emoji: e.target.value })}
          />
        </label>
      );
    case 'umfrage':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label={tr('Frage')}
            wert={a.frage}
            zeilen={2}
            onChange={(t) => setze({ frage: t })}
          />
          <label className="stack bot-feld">
            <span>{tr('Antworten (eine je Zeile)')}</span>
            <textarea
              className="textarea"
              rows={3}
              value={a.optionen.join('\n')}
              onChange={(e) =>
                setze({ optionen: e.target.value.split('\n').slice(0, BOT_GRENZEN.optionen) })
              }
            />
          </label>
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={a.mehrfach ?? false}
              onChange={(e) => setze({ mehrfach: e.target.checked })}
            />
            {tr('Mehrere Antworten erlaubt')}
          </label>
          <Zahl
            label={tr('endet nach Stunden')}
            wert={a.endetNachStunden ?? 24}
            min={1}
            max={720}
            onChange={(n) => setze({ endetNachStunden: n })}
          />
        </div>
      );
    case 'termin':
      return (
        <div className="stack">
          <label className="bot-feld">
            <span>{tr('Titel')}</span>
            <input
              className="input"
              value={a.titel}
              maxLength={200}
              onChange={(e) => setze({ titel: e.target.value })}
            />
          </label>
          <div className="row bot-zeile">
            <Zahl
              label={tr('in Tagen')}
              wert={a.inTagen ?? 0}
              min={0}
              max={365}
              onChange={(n) => setze({ inTagen: n })}
            />
            <Uhrzeit wert={a.uhrzeit} onChange={(u) => setze({ uhrzeit: u })} />
          </div>
        </div>
      );
    case 'markieren':
      return (
        <label className="bot-feld">
          <span>{tr('Grund (optional)')}</span>
          <input
            className="input"
            value={a.grund ?? ''}
            maxLength={200}
            onChange={(e) => setze({ grund: e.target.value || null })}
          />
        </label>
      );
    case 'langsamer_modus':
      return (
        <div className="row bot-zeile">
          <Zahl
            label={tr('Sekunden Abstand')}
            wert={a.sekunden}
            min={5}
            max={3600}
            onChange={(n) => setze({ sekunden: n })}
          />
          <Zahl
            label={tr('für Minuten')}
            wert={a.minuten}
            min={1}
            max={1440}
            onChange={(n) => setze({ minuten: n })}
          />
        </div>
      );
    case 'warten':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label={tr('Frage')}
            wert={a.frage}
            zeilen={2}
            onChange={(t) => setze({ frage: t })}
          />
          <div className="row bot-zeile">
            <label className="bot-feld">
              <span>{tr('Antwort merken als')}</span>
              <input
                className="input"
                value={a.variable}
                maxLength={40}
                onChange={(e) => setze({ variable: e.target.value })}
              />
            </label>
            <Zahl
              label={tr('Sekunden Zeit')}
              wert={a.sekunden ?? 600}
              min={10}
              max={86400}
              onChange={(n) => setze({ sekunden: n })}
            />
          </div>
          <p className="muted bot-hinweis">
            {tr('Später als {wert:{variable}} verwendbar.', { variable: a.variable || 'name' })}
          </p>
        </div>
      );
    case 'merken':
    case 'zaehlen':
      return (
        <div className="row bot-zeile">
          <label className="bot-feld">
            <span>{tr('Variable')}</span>
            <input
              className="input"
              value={a.name}
              maxLength={40}
              onChange={(e) => setze({ name: e.target.value })}
            />
          </label>
          {a.art === 'merken' ? (
            <label className="bot-feld">
              <span>{tr('Wert')}</span>
              <input
                className="input"
                value={a.wert}
                maxLength={500}
                onChange={(e) => setze({ wert: e.target.value })}
              />
            </label>
          ) : (
            <Zahl
              label={tr('um')}
              wert={a.um ?? 1}
              min={-1000}
              max={1000}
              onChange={(n) => setze({ um: n })}
            />
          )}
          <select
            className="select"
            aria-label={tr('Für wen')}
            value={a.bereich ?? 'chat'}
            onChange={(e) => setze({ bereich: e.target.value as 'chat' | 'person' | 'lauf' })}
          >
            <option value="chat">{tr('für den Chat')}</option>
            <option value="person">{tr('je Person')}</option>
            <option value="lauf">{tr('nur in diesem Lauf')}</option>
          </select>
          <AblaufFelder aktion={a} setze={setze} />
        </div>
      );
    case 'liste':
      return (
        <div className="row bot-zeile">
          <label className="bot-feld">
            <span>{tr('Liste')}</span>
            <input
              className="input"
              value={a.name}
              maxLength={40}
              onChange={(e) => setze({ name: e.target.value })}
            />
          </label>
          <select
            className="select"
            aria-label={tr('Was tun')}
            value={a.tun}
            onChange={(e) => setze({ tun: e.target.value as typeof a.tun })}
          >
            <option value="eintragen">{tr('Person eintragen')}</option>
            <option value="austragen">{tr('Person austragen')}</option>
            <option value="zeigen">{tr('Liste zeigen')}</option>
            <option value="leeren">{tr('Liste leeren')}</option>
          </select>
        </div>
      );
    case 'wuerfeln':
    case 'zufall':
    case 'ausgaben':
      return (
        <div className="stack">
          {a.art === 'wuerfeln' && (
            <Zahl
              label={tr('Seiten')}
              wert={a.seiten ?? 6}
              min={2}
              max={1000}
              onChange={(n) => setze({ seiten: n })}
            />
          )}
          {a.art === 'zufall' && (
            <label className="stack bot-feld">
              <span>{tr('Möglichkeiten (eine je Zeile; leer = ein Mitglied)')}</span>
              <textarea
                className="textarea"
                rows={3}
                value={(a.optionen ?? []).join('\n')}
                onChange={(e) =>
                  setze({
                    optionen: e.target.value
                      .split('\n')
                      .filter((x, i, l) => x.trim() || i < l.length - 1),
                  })
                }
              />
            </label>
          )}
          <TextMitPlatzhaltern
            label={a.art === 'ausgaben' ? tr('Text (leer = Standard)') : tr('Text mit {ergebnis}')}
            wert={a.text ?? ''}
            zeilen={2}
            onChange={(t) => setze({ text: t || null })}
          />
        </div>
      );
    case 'http':
      return (
        <div className="stack">
          <label className="bot-feld">
            <span>{tr('Adresse (nur vom Betreiber freigegebene Ziele)')}</span>
            <input
              className="input"
              type="url"
              value={a.url}
              maxLength={500}
              onChange={(e) => setze({ url: e.target.value })}
            />
          </label>
          <TextMitPlatzhaltern
            label={tr('Text')}
            wert={a.text ?? ''}
            zeilen={2}
            onChange={(t) => setze({ text: t || null })}
          />
        </div>
      );
    case 'email':
      return <EmailFelder aktion={a} setze={setze} />;
    case 'verzweigen':
      return (
        <BedingungWahl
          bedingung={a.bedingung}
          onChange={(b) => setze({ bedingung: b } as Partial<AktionArt>)}
        />
      );
    case 'ausblenden':
      return null;
    default:
      return <AktionFelderFrei aktion={a} setze={setze} />;
  }
}

/** „E-Mail senden“: nur an Mitglieder – nie eine freie Adresse. */
function EmailFelder({
  aktion: a,
  setze,
}: {
  aktion: Extract<AktionArt, { art: 'email' }>;
  setze: (teil: Partial<AktionArt>) => void;
}) {
  const mitglieder = useContext(BotMitglieder);
  const gewaehlt = a.mitglieder ?? [];
  return (
    <div className="stack">
      <label className="bot-feld">
        <span>{tr('Betreff')}</span>
        <input
          className="input"
          value={a.betreff}
          maxLength={BOT_GRENZEN.betreff}
          onChange={(e) => setze({ betreff: e.target.value })}
        />
      </label>
      <TextMitPlatzhaltern
        label={tr('Text der E-Mail')}
        wert={a.text}
        onChange={(t) => setze({ text: t })}
      />
      <label className="bot-feld">
        <span>{tr('An')}</span>
        <select
          className="select"
          value={a.an ?? 'ausloeser'}
          onChange={(e) => setze({ an: e.target.value as typeof a.an })}
        >
          <option value="ausloeser">{tr('die Person, die ausgelöst hat')}</option>
          <option value="alle">{tr('alle Mitglieder des Chats')}</option>
          <option value="mitglieder">{tr('ausgewählte Mitglieder')}</option>
        </select>
      </label>
      {a.an === 'mitglieder' && (
        <fieldset className="bot-block" aria-label={tr('Empfänger')}>
          {mitglieder.map((m) => (
            <label key={m.id} className="row bot-haken">
              <input
                type="checkbox"
                checked={gewaehlt.includes(m.id)}
                onChange={(e) =>
                  setze({
                    mitglieder: e.target.checked
                      ? [...gewaehlt, m.id].slice(0, BOT_GRENZEN.mailMitglieder)
                      : gewaehlt.filter((x) => x !== m.id),
                  })
                }
              />
              <span>{m.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <p className="muted bot-hinweis">
        {tr(
          'Geht nur an Mitglieder mit bestätigter E-Mail-Adresse, die „E-Mails von Bots“ nicht abgeschaltet haben – höchstens 10 Mails je Bot und Tag, 3 je Person.',
        )}
      </p>
    </div>
  );
}
