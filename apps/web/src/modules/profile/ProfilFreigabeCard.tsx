import { useId, useState } from 'react';
import { LIMITS, type PrivacySettings } from '@initiative/shared';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { privatsphaere, SichtWahl } from './PrivatsphaereCard.js';
import { errorMessage, patchMe } from './helpers.js';

/**
 * Spitzname im Profil und wer welche Profilangabe sieht.
 *
 * Gefiltert wird im Server (`services::privatsphaere::maskieren`): Wer etwas
 * nicht sehen soll, bekommt es gar nicht erst. Wer mich blockiert hat bzw.
 * von mir blockiert wurde, sieht nur Name und – ohne Sperre von meiner Seite –
 * das Bild.
 */
export function ProfilFreigabeCard() {
  const user = useSession((state) => state.user);
  const p = privatsphaere(user?.settings);
  const [spitzname, setSpitzname] = useState(user?.spitzname ?? '');
  const [busy, setBusy] = useState(false);
  const feld = useId();

  async function speichern(patch: Record<string, unknown>, erfolg: string) {
    setBusy(true);
    try {
      await patchMe(patch);
      toast(erfolg, 'success');
    } catch (error) {
      toast(errorMessage(error, 'Speichern fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const sicht = (teil: Partial<PrivacySettings>) =>
    void speichern({ settings: { privacy: teil } }, 'Gespeichert');

  return (
    <section className="card stack" aria-labelledby="prf-freigabe-titel">
      <h2 className="prf-block-title" id="prf-freigabe-titel">
        Was andere in deinem Profil sehen
      </h2>
      <p className="prf-hint">
        Tippt jemand auf dein Profilbild, sieht er Name, Bild und das, was du hier freigibst.
        „Kontakte“ sind alle, mit denen du mindestens einen Chat teilst.
      </p>
      <form
        className="row"
        style={{ gap: 'var(--space-2)', alignItems: 'flex-end' }}
        onSubmit={(event) => {
          event.preventDefault();
          const wert = spitzname.trim();
          void speichern(
            { spitzname: wert || null },
            wert ? 'Spitzname gespeichert' : 'Spitzname entfernt',
          );
        }}
      >
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor={feld}>Spitzname</label>
          <input
            id={feld}
            className="input"
            value={spitzname}
            maxLength={LIMITS.kurznameMax}
            placeholder="z. B. Sanni"
            disabled={busy}
            onChange={(event) => setSpitzname(event.target.value)}
          />
        </div>
        <button type="submit" className="btn" disabled={busy}>
          Speichern
        </button>
      </form>
      <SichtWahl
        label="Über mich"
        hinweis="Wer deinen Text „Über mich“ sieht."
        wert={p.bio ?? 'alle'}
        busy={busy}
        onChange={(wert) => sicht({ bio: wert })}
      />
      <SichtWahl
        label="Spitzname"
        hinweis="Wer deinen Spitznamen aus dem Profil sieht."
        wert={p.spitzname ?? 'alle'}
        busy={busy}
        onChange={(wert) => sicht({ spitzname: wert })}
      />
      <SichtWahl
        label="Geburtstag"
        hinweis="Wer Tag und Monat deines Geburtstags im Profil sieht."
        wert={p.geburtstag ?? 'kontakte'}
        busy={busy}
        onChange={(wert) => sicht({ geburtstag: wert })}
      />
    </section>
  );
}
