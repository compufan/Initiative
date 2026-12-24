import { useEffect, useId, useState } from 'react';
import {
  BILDER_IN_SAMMLUNGEN,
  DEFAULT_PRIVACY,
  type BilderInSammlungen,
  SICHTBARKEITEN,
  type PrivacySettings,
  type Sichtbarkeit,
  type UserDto,
} from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { verwaltung } from '../../lib/verwaltungApi.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';
import { errorMessage, patchMe } from './helpers.js';
import { gifEinstellungenLaden, gifsGewuenscht, useGifs } from '../gifs/giphy.js';
import { tr } from '../../lib/sprache.js';

const SICHT_TEXT: Record<Sichtbarkeit, string> = {
  alle: tr('Alle'),
  kontakte: tr('Kontakte'),
  niemand: tr('Niemand'),
};

const SAMMEL_TEXT: Record<BilderInSammlungen, { titel: string; hinweis: string }> = {
  nurIch: {
    titel: tr('Nur ich'),
    hinweis: tr(
      'Nur du legst deine Bilder und Videos in Sammlungen. Wer eine solche Sammlung sieht – auch wenn sie später weiteren Personen oder Chats geöffnet wird –, sieht sie. Was andere schon abgelegt haben, bleibt für die, die es dort bereits sehen konnten.',
    ),
  },
  ohneErweitern: {
    titel: tr('Andere, ohne den Kreis zu erweitern'),
    hinweis: tr(
      'Andere dürfen deine Bilder ablegen, wenn jede Person in der Sammlung sie ohnehin schon sehen darf. Wer die Sammlung später bekommt, sieht diese Einträge erst, wenn du sie freigibst („Für alle in dieser Sammlung freigeben“).',
    ),
  },
  frei: {
    titel: tr('Frei für alle'),
    hinweis: tr(
      'Wer deine Bilder sehen darf, darf sie in jede Sammlung legen – und jeder mit Zugriff auf die Sammlung sieht sie dann, auch später Hinzugekommene. Gilt auch für Einträge, die andere früher abgelegt haben. Postet jemand dein Bild in einen Chat, sehen es alle in diesem Chat.',
    ),
  },
};

/** Die Privatsphäre mit Voreinstellungen für Konten, die nie etwas gewählt haben. */
export function privatsphaere(settings: { privacy?: Partial<PrivacySettings> } | undefined) {
  return { ...DEFAULT_PRIVACY, ...(settings?.privacy ?? {}) };
}

export function SichtWahl({
  label,
  hinweis,
  wert,
  busy,
  onChange,
}: {
  label: string;
  hinweis: string;
  wert: Sichtbarkeit;
  busy: boolean;
  onChange: (wert: Sichtbarkeit) => void;
}) {
  const id = useId();
  return (
    <div className="stack" style={{ gap: 'var(--space-2)' }}>
      <span id={id} className="prf-toggle-label">
        {label}
      </span>
      <div className="msg-chip-row" role="radiogroup" aria-labelledby={id}>
        {SICHTBARKEITEN.map((stufe) => (
          <button
            key={stufe}
            type="button"
            role="radio"
            aria-checked={wert === stufe}
            className={`btn btn-sm ${wert === stufe ? 'btn-primary' : ''}`}
            disabled={busy}
            onClick={() => onChange(stufe)}
          >
            {SICHT_TEXT[stufe]}
          </button>
        ))}
      </div>
      <span className="prf-toggle-desc">{hinweis}</span>
    </div>
  );
}

/**
 * Privatsphäre: wer „zuletzt online“, „online“, Lesebestätigungen und die
 * Tipp-Anzeige sieht – und wen man blockiert hat.
 *
 * Gefiltert wird im Server (`services::privatsphaere`), nicht hier: Was
 * jemand nicht sehen soll, bekommt sein Gerät gar nicht erst.
 */
export function PrivatsphaereCard() {
  const user = useSession((state) => state.user);
  // Den Schalter gibt es nur, wenn der Server GIPHY eingerichtet hat.
  const gifsAmServer = useGifs((state) => state.einstellungen?.an === true);
  useEffect(() => {
    void gifEinstellungenLaden();
  }, []);
  const p = privatsphaere(user?.settings);
  const [busy, setBusy] = useState(false);
  const [gesperrt, setGesperrt] = useState<UserDto[] | null>(null);

  useEffect(() => {
    let weg = false;
    verwaltung.sperren
      .liste()
      .then(({ items }) => {
        if (!weg) setGesperrt(items);
      })
      .catch(() => {
        if (!weg) setGesperrt([]);
      });
    return () => {
      weg = true;
    };
  }, []);

  async function speichern(teil: Partial<PrivacySettings>) {
    setBusy(true);
    try {
      await patchMe({ settings: { privacy: teil } });
      toast(tr('Privatsphäre gespeichert'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function linkVorschauenSetzen(an: boolean) {
    setBusy(true);
    try {
      await patchMe({ settings: { linkVorschauen: an } });
      toast(an ? tr('Link-Vorschauen an') : tr('Link-Vorschauen aus'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function gifsSetzen(an: boolean) {
    setBusy(true);
    try {
      await patchMe({ settings: { modules: { gifs: { anzeigen: an } } } });
      toast(an ? tr('GIF-Suche an') : tr('GIF-Suche aus'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function freigeben(person: UserDto) {
    setBusy(true);
    try {
      await verwaltung.sperren.freigeben(person.id);
      setGesperrt((alt) => (alt ?? []).filter((eintrag) => eintrag.id !== person.id));
      toast(tr('{displayName} freigegeben', { displayName: person.displayName }), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Freigeben fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" id="privatsphaere" aria-labelledby="prv-titel">
      <h2 id="prv-titel" className="card-title">
        {tr('Privatsphäre')}
      </h2>
      <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
        {tr('„Kontakte“ sind alle, mit denen du mindestens einen Chat teilst.')}
      </p>
      <SichtWahl
        label={tr('Zuletzt online')}
        hinweis={tr('Wer sieht, wann du zuletzt in der App warst.')}
        wert={p.lastSeen}
        busy={busy}
        onChange={(wert) => void speichern({ lastSeen: wert })}
      />
      <SichtWahl
        label={tr('Online-Status')}
        hinweis={tr('Wer den grünen Punkt sieht, während du die App offen hast.')}
        wert={p.online}
        busy={busy}
        onChange={(wert) => void speichern({ online: wert })}
      />
      <Toggle
        label={tr('Lesebestätigungen')}
        description={tr(
          'Gilt in Direktchats und gegenseitig: Wer sie ausschaltet, sieht auch die der anderen nicht. In Gruppen bleiben sie sichtbar.',
        )}
        checked={p.readReceipts}
        busy={busy}
        onChange={(an) => void speichern({ readReceipts: an })}
      />
      <SammelWahl
        wert={p.bilderInSammlungen ?? 'nurIch'}
        busy={busy}
        onChange={(wert) => void speichern({ bilderInSammlungen: wert })}
      />
      <Toggle
        label={tr('Link-Vorschauen erzeugen')}
        description={tr(
          'Aus: Für deine Links holt niemand Titel oder Bild. An: Unser Server (nicht dein Gerät) ruft die Seite ab, sobald du einen Link schreibst – die Seite sieht nur den Server, die Empfänger laden nichts von ihr.',
        )}
        checked={user?.settings?.linkVorschauen === true}
        busy={busy}
        onChange={(an) => void linkVorschauenSetzen(an)}
      />
      {gifsAmServer && (
        <Toggle
          label={tr('GIF-Suche anzeigen')}
          description={tr(
            'GIFs kommen von GIPHY (USA). An: Dein Gerät fragt GIPHY direkt nach Suchbegriffen und lädt GIFs im Chat von dort – GIPHY sieht dabei deine IP-Adresse. Aus: keine GIF-Auswahl, und empfangene GIFs lädt die App erst, wenn du darauf tippst.',
          )}
          checked={gifsGewuenscht(user)}
          busy={busy}
          onChange={(an) => void gifsSetzen(an)}
        />
      )}
      <Toggle
        label={tr('Tipp-Anzeige')}
        description={tr(
          'Ob andere „schreibt …“ von dir sehen. Gegenseitig: aus heisst, du siehst es auch bei anderen nicht.',
        )}
        checked={p.typing}
        busy={busy}
        onChange={(an) => void speichern({ typing: an })}
      />
      <h3 className="msg-info-label" style={{ margin: 'var(--space-2) 0 0' }}>
        {tr('Blockiert')}
      </h3>
      {gesperrt === null && <span className="muted">{tr('Wird geladen …')}</span>}
      {gesperrt?.length === 0 && (
        <span className="muted" style={{ fontSize: '0.85rem' }}>
          {tr('Niemand. Blockieren kannst du in der Chat-Info einer Person.')}
        </span>
      )}
      {gesperrt && gesperrt.length > 0 && (
        <ul className="list" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {gesperrt.map((person) => (
            <li key={person.id} className="list-row">
              <Avatar name={person.displayName} id={person.id} url={person.avatarUrl} size={36} />
              <span className="truncate" style={{ flex: 1 }}>
                {person.displayName}
                <span className="faint" style={{ display: 'block', fontSize: '0.75rem' }}>
                  @{person.username}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                aria-label={tr('{displayName} freigeben', { displayName: person.displayName })}
                onClick={() => void freigeben(person)}
              >
                {tr('Freigeben')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** „Meine Bilder in Sammlungen“: wer meine Bilder ablegen darf (Server: `zugriff::SammelModus`). */
function SammelWahl({
  wert,
  busy,
  onChange,
}: {
  wert: BilderInSammlungen;
  busy: boolean;
  onChange: (wert: BilderInSammlungen) => void;
}) {
  const id = useId();
  return (
    <div className="stack" style={{ gap: 'var(--space-2)' }}>
      <span id={id} className="prf-toggle-label">
        {tr('Meine Bilder in Sammlungen')}
      </span>
      <div className="msg-chip-row" role="radiogroup" aria-labelledby={id}>
        {BILDER_IN_SAMMLUNGEN.map((stufe) => (
          <button
            key={stufe}
            type="button"
            role="radio"
            aria-checked={wert === stufe}
            className={`btn btn-sm ${wert === stufe ? 'btn-primary' : ''}`}
            disabled={busy}
            onClick={() => onChange(stufe)}
          >
            {SAMMEL_TEXT[stufe].titel}
          </button>
        ))}
      </div>
      <span className="prf-toggle-desc">{SAMMEL_TEXT[wert].hinweis}</span>
    </div>
  );
}
