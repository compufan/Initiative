import { WHISPER_SPRACHEN } from '../../lib/spracheZuText/dekodieren.js';

/** Deutscher Name einer Whisper-Sprache (`jw` heißt sonst Javanisch nicht). */
export function sttSprachName(code: string): string {
  if (code === 'auto') return 'Automatisch erkennen';
  const echt = code === 'jw' ? 'jv' : code === 'haw' ? 'haw' : code;
  try {
    const name = new Intl.DisplayNames(['de'], { type: 'language' }).of(echt);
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
  label = 'Gesprochene Sprache',
}: {
  id: string;
  wert: string;
  onWahl: (code: string) => void;
  label?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={wert} onChange={(e) => onWahl(e.target.value)}>
        <option value="auto">Automatisch erkennen</option>
        {sttSprachListe().map((s) => (
          <option key={s.code} value={s.code}>
            {s.name}
          </option>
        ))}
      </select>
    </div>
  );
}
