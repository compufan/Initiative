import {
  useUi,
  type MarkePraesenz,
  type Schriftgroesse,
  type ThemePreference,
} from '../../state/ui.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage, patchMe } from './helpers.js';
import { Toggle } from './Toggle.js';
import { tr } from '../../lib/sprache.js';

const THEMES: { value: ThemePreference; label: string; icon: string }[] = [
  { value: 'system', label: tr('System'), icon: '🌗' },
  { value: 'light', label: tr('Hell'), icon: '☀️' },
  { value: 'dark', label: tr('Dunkel'), icon: '🌙' },
];

/**
 * Wie kräftig das Zeichen der Gruppe im Hintergrund steht.
 *
 * Drei Stufen statt eines Schalters, weil hier zwei Dinge gegeneinander
 * stehen: Es ist das Zeichen der Gruppe und soll zu sehen sein – und darüber
 * liegen Chatblasen, Listen und Formulare, die gelesen werden müssen. Wer
 * beides will, braucht einen Regler, keinen Hebel.
 */
const MARKEN: { value: MarkePraesenz; label: string; icon: string }[] = [
  { value: 'aus', label: tr('Aus'), icon: '▢' },
  { value: 'dezent', label: tr('Dezent'), icon: '◍' },
  { value: 'deutlich', label: tr('Deutlich'), icon: '◉' },
];

/** „A“ in drei Grössen: Die Wahl zeigt, was sie tut. */
const SCHRIFTEN: { value: Schriftgroesse; label: string; groesse: string }[] = [
  { value: 'standard', label: tr('Standard'), groesse: '0.85rem' },
  { value: 'gross', label: tr('Groß'), groesse: '1.05rem' },
  { value: 'sehr-gross', label: tr('Sehr groß'), groesse: '1.25rem' },
];

/** Light, dark or whatever the phone says – applied instantly, saved quietly. */
export function AppearanceCard() {
  const theme = useUi((state) => state.theme);
  const setTheme = useUi((state) => state.setTheme);
  const marke = useUi((state) => state.marke);
  const setMarke = useUi((state) => state.setMarke);
  const schrift = useUi((state) => state.schrift);
  const setSchrift = useUi((state) => state.setSchrift);
  const botHinweis = useSession((state) => state.user?.settings?.botHinweis !== false);

  /** Nur die eigene Anzeige: Was andere sehen, stellen sie selbst ein. */
  function botHinweisSetzen(an: boolean) {
    patchMe({ settings: { botHinweis: an } })
      .then(() =>
        toast(
          an ? tr('Bot-Nachrichten werden gekennzeichnet') : tr('Bot-Kennzeichnung aus'),
          'success',
        ),
      )
      .catch((error: unknown) =>
        toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error'),
      );
  }

  function choose(next: ThemePreference) {
    setTheme(next);
    // The look is already applied locally; storing it on the account only makes
    // the next device start out the same way, so a failure stays silent.
    void patchMe({ settings: { theme: next } }).catch(() => {});
  }

  /**
   * Dasselbe für das Zeichen der Gruppe.
   *
   * Es wurde vorher NUR lokal gemerkt – auf dem zweiten Gerät fing es wieder
   * bei „dezent" an, während das Farbschema direkt daneben mitwanderte. Zwei
   * Schalter nebeneinander, von denen einer dem Konto folgt und der andere
   * nicht, sind kein Entwurf.
   */
  function waehleMarke(next: MarkePraesenz) {
    setMarke(next);
    void patchMe({ settings: { marke: next } }).catch(() => {});
  }

  return (
    <section className="card stack" aria-labelledby="prf-appearance-title">
      <h2 className="prf-block-title" id="prf-appearance-title">
        {tr('Darstellung')}
      </h2>
      <p className="prf-hint">
        {tr('„System“ übernimmt die Einstellung deines Handys und wechselt abends automatisch.')}
      </p>
      <div className="prf-segment" role="group" aria-label={tr('Farbschema')}>
        {THEMES.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`prf-segment-btn${theme === option.value ? ' is-active' : ''}`}
            aria-pressed={theme === option.value}
            onClick={() => choose(option.value)}
          >
            <span className="prf-segment-icon" aria-hidden="true">
              {option.icon}
            </span>
            {option.label}
          </button>
        ))}
      </div>
      <h3 className="prf-block-title" id="prf-schrift-title">
        {tr('Schriftgröße')}
      </h3>
      <p className="prf-hint" id="prf-schrift-hinweis">
        {tr('Zusätzlich zur Schriftgröße deines Handys. Gilt nur auf diesem Gerät.')}
      </p>
      <div
        className="prf-segment"
        role="group"
        aria-labelledby="prf-schrift-title"
        aria-describedby="prf-schrift-hinweis"
      >
        {SCHRIFTEN.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`prf-segment-btn${schrift === option.value ? ' is-active' : ''}`}
            aria-pressed={schrift === option.value}
            onClick={() => setSchrift(option.value)}
          >
            <span
              className="prf-segment-icon"
              aria-hidden="true"
              style={{ fontSize: option.groesse, fontWeight: 700 }}
            >
              {tr('A')}
            </span>
            {option.label}
          </button>
        ))}
      </div>
      <h3 className="prf-block-title" id="prf-marke-title">
        {tr('Zeichen der Gruppe')}
      </h3>
      <p className="prf-hint">
        {tr(
          'Das Logo steht blass hinter der ganzen App. „Dezent“ ist so gewählt, dass nie ein Text darum kämpfen muss.',
        )}
      </p>
      <div className="prf-segment" role="group" aria-labelledby="prf-marke-title">
        {MARKEN.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`prf-segment-btn${marke === option.value ? ' is-active' : ''}`}
            aria-pressed={marke === option.value}
            onClick={() => waehleMarke(option.value)}
          >
            <span className="prf-segment-icon" aria-hidden="true">
              {option.icon}
            </span>
            {option.label}
          </button>
        ))}
      </div>
      <Toggle
        label={tr('Bot-Nachrichten kennzeichnen')}
        description={tr(
          'Zeigt „🤖 Bot: Name“ an Nachrichten und Mitteilungen von Bots. Gilt nur für deine Anzeige.',
        )}
        checked={botHinweis}
        onChange={botHinweisSetzen}
      />
    </section>
  );
}
