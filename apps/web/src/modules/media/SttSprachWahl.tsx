import { WHISPER_SPRACHEN } from '../../lib/spracheZuText/dekodieren.js';
import { gebiet, tr } from '../../lib/sprache.js';

/** Deutscher Name einer Whisper-Sprache (`jw` heißt sonst Javanisch nicht). */
export function sttSprachName(code: string): string {
  if (code === 'auto') return tr('Automatisch erkennen');
  const echt = code === 'jw' ? 'jv' : code === 'haw' ? 'haw' : code;
  try {
    const name = new Intl.DisplayNames([gebiet()], { type: 'language' }).of(echt);
    if (name && name !== echt) return name;
  } catch {
    /* alter Browser */
  }
  return code;
}

const OBEN = ['de', 'en', 'tr', 'ar', 'uk', 'ru', 'pl', 'fr', 'es', 'it'];

/** Die Sprachen für die Auswahl: die häufigen zuerst, dann alle nach Namen. */
export function sttSprachListe(): { code: string; name: string }[] {
  const rest = WHISPER_SPRACHEN.filter((c) => !OBEN.includes(c))
    .map((code) => ({ code, name: sttSprachName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return [...OBEN.map((code) => ({ code, name: sttSprachName(code) })), ...rest];
}

export function SttSprachWahl({
  id,
  wert,
  onWahl,
  label = tr('Gesprochene Sprache'),
  vorgabe,
  autoFocus,
  beschreibung,
}: {
  id: string;
  wert: string;
  onWahl: (code: string) => void;
  label?: string;
  /**
   * Beschriftung für den Wert `''` – „wie sonst auch“ (Vorgabe bzw. die für
   * den Absender gemerkte Sprache, mit Erkennen). Ohne gibt es den Eintrag nicht.
   */
  vorgabe?: string;
  autoFocus?: boolean;
  /** ID eines Hinweises unter dem Feld (`aria-describedby`). */
  beschreibung?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="select"
        value={wert}
        autoFocus={autoFocus}
        aria-describedby={beschreibung}
        onChange={(e) => onWahl(e.target.value)}
      >
        {vorgabe !== undefined && <option value="">{vorgabe}</option>}
        <option value="auto">{tr('Automatisch erkennen')}</option>
        {sttSprachListe().map((s) => (
          <option key={s.code} value={s.code}>
            {s.name}
          </option>
        ))}
      </select>
    </div>
  );
}
