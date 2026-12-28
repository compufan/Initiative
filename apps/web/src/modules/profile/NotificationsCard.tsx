import { useEffect, useState } from 'react';
import type { UserSettings } from '@initiative/shared';
import { api } from '../../lib/api.js';
import {
  aboVorhanden,
  disablePush,
  enablePush,
  pushMeldung,
  pushStatus,
  type PushStatus,
} from '../../lib/push.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { useAppName } from '../instanzen/stand.js';
import { Toggle } from './Toggle.js';
import { errorMessage, mitteilungsInhalt, notificationSettings, patchMe } from './helpers.js';
import { tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';
import { MitteilungsProtokoll } from './MitteilungsProtokoll.js';

type Pending = 'push' | 'sound' | 'inhalt' | 'test' | null;

const INHALT_STUFEN = [
  { wert: 'voll', label: tr('Name und Text'), beispiel: tr('„Anna: Treffen um 8?“') },
  { wert: 'name', label: tr('Nur der Name'), beispiel: tr('„Anna – Neue Nachricht“') },
  {
    wert: 'nichts',
    label: tr('Nichts'),
    beispiel: tr('„Es gibt neue Nachrichten (4)“ – alles in einer Mitteilung'),
  },
] as const;

/**
 * Push, sound and previews.
 *
 * The switch for push does two things at once: it subscribes this device with
 * the browser and stores the wish on the account. iOS only hands out the Push
 * API to an installed PWA, which is what the hints below explain.
 */
export function NotificationsCard() {
  const appName = useAppName();
  const user = useSession((state) => state.user);
  const settings = notificationSettings(user);
  const [status, setStatus] = useState<PushStatus>(() => pushStatus());
  const [pending, setPending] = useState<Pending>(null);

  /*
   * Ob dieses Gerät wirklich ein Abo hat – nicht nur, ob es dürfte.
   *
   * Hier stand `settings.push && status === 'granted'`. Die Einstellung steht
   * ab Werk auf „an“; war die Erlaubnis irgendwann erteilt (anderer Weg, frühere
   * Installation, Abo verloren), zeigte der Schalter „an“, obwohl nichts
   * abonniert war – es kam nie etwas, und der erste Druck auf den Schalter
   * schaltete AUS statt ein.
   */
  const [hatAbo, setHatAbo] = useState(false);
  useEffect(() => {
    let aktiv = true;
    void aboVorhanden().then((ja) => {
      if (aktiv) setHatAbo(ja);
    });
    return () => {
      aktiv = false;
    };
  }, []);

  const blocked = status === 'denied' || status === 'needs-install' || status === 'unsupported';
  const pushOn = settings.push && status === 'granted' && hatAbo;

  async function save(patch: Partial<UserSettings['notifications']>) {
    await patchMe({ settings: { notifications: { ...settings, ...patch } } });
  }

  async function togglePush(next: boolean) {
    setPending('push');
    try {
      if (next) {
        /*
         * `enablePush()` fragt die Erlaubnis im selben Takt wie dieser Klick –
         * kein `await` davor, sonst verbraucht Safari die Geste und fragt gar
         * nicht erst (siehe `lib/push.ts`). Der Grund kommt mit zurück, statt
         * ihn hinterher aus dem Zustand zu erraten.
         */
        const ergebnis = await enablePush();
        setStatus(pushStatus());
        if (!ergebnis.ok) {
          toast(pushMeldung(ergebnis), 'error');
          return;
        }
        setHatAbo(true);
        await save({ push: true });
        toast(tr('Benachrichtigungen sind an'), 'success');
      } else {
        await disablePush();
        setHatAbo(false);
        await save({ push: false });
        toast(tr('Benachrichtigungen sind aus'), 'success');
      }
    } catch (error) {
      toast(errorMessage(error, tr('Einstellung konnte nicht gespeichert werden')), 'error');
    } finally {
      setPending(null);
    }
  }

  async function inhaltWaehlen(inhalt: (typeof INHALT_STUFEN)[number]['wert']) {
    setPending('inhalt');
    try {
      // `previews` bleibt passend gesetzt – ältere Teile (Mail, Dienste)
      // lesen noch diesen Schalter.
      await save({ inhalt, previews: inhalt !== 'nichts' });
    } catch (error) {
      toast(errorMessage(error, tr('Einstellung konnte nicht gespeichert werden')), 'error');
    } finally {
      setPending(null);
    }
  }

  async function toggleFlag(key: 'sound', next: boolean) {
    setPending(key);
    try {
      await save({ sound: next });
    } catch (error) {
      toast(errorMessage(error, tr('Einstellung konnte nicht gespeichert werden')), 'error');
    } finally {
      setPending(null);
    }
  }

  async function sendTest() {
    setPending('test');
    try {
      const { delivered } = await api.push.test();
      if (delivered > 0) {
        toast(
          delivered === 1
            ? tr('Testbenachrichtigung an {delivered} Gerät gesendet', { delivered })
            : tr('Testbenachrichtigung an {delivered} Geräte gesendet', { delivered }),
          'success',
        );
      } else {
        toast(
          tr('Kein Gerät registriert – schalte Benachrichtigungen hier noch einmal ein'),
          'info',
        );
      }
    } catch (error) {
      toast(errorMessage(error, tr('Testbenachrichtigung fehlgeschlagen')), 'error');
    } finally {
      setPending(null);
    }
  }

  return (
    <KlappKarte titelId="prf-notifications-title" titel={tr('Benachrichtigungen')}>
      <p className="prf-hint">
        {tr(
          'Damit erfährst du von neuen Nachrichten, auch wenn {appName} gerade nicht offen ist.',
          { appName },
        )}
      </p>
      <div className="prf-toggles">
        <Toggle
          label={tr('Push-Benachrichtigungen')}
          description={tr('Meldungen auf dem Sperrbildschirm dieses Geräts')}
          checked={pushOn}
          disabled={blocked}
          busy={pending === 'push'}
          onChange={(next) => void togglePush(next)}
        />
        <Toggle
          label={tr('Ton')}
          description={tr('Kurzer Signalton bei neuen Nachrichten')}
          checked={settings.sound}
          busy={pending === 'sound'}
          onChange={(next) => void toggleFlag('sound', next)}
        />
      </div>
      <fieldset className="prf-inhalt" disabled={pending === 'inhalt'}>
        <legend className="prf-block-title">{tr('Inhalt in Mitteilungen')}</legend>
        <p className="prf-hint">
          {tr(
            'Was auf dem Sperrbildschirm steht. Bei „Nichts“ schickt der Server weder Namen noch Text an den Push-Dienst von Apple oder Google. Je Chat lässt sich der Text zusätzlich in der Chat-Info abschalten.',
          )}
        </p>
        {INHALT_STUFEN.map((stufe) => (
          <label key={stufe.wert} className="prf-inhalt-wahl">
            <input
              type="radio"
              name="mitteilungs-inhalt"
              value={stufe.wert}
              checked={mitteilungsInhalt(settings) === stufe.wert}
              onChange={() => void inhaltWaehlen(stufe.wert)}
            />
            <span>
              <strong>{stufe.label}</strong>
              <span className="prf-hint">{stufe.beispiel}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {status === 'needs-install' && (
        <div className="prf-note">
          <strong>{tr('Auf dem iPhone nur als installierte App')}</strong>
          <p className="prf-hint">
            {tr(
              'Safari darf Benachrichtigungen erst schicken, wenn {appName} auf dem Home-Bildschirm liegt: unten auf das Teilen-Symbol tippen → „Zum Home-Bildschirm“ → „Hinzufügen“. Danach{appName} über das neue Symbol öffnen und den Schalter hier erneut umlegen.',
              { appName },
            )}
          </p>
        </div>
      )}
      {status === 'denied' && (
        <div className="prf-note is-warn">
          <strong>{tr('Im Browser blockiert')}</strong>
          <p className="prf-hint">
            {tr(
              'iPhone: Einstellungen → Mitteilungen → {appName} → „Mitteilungen erlauben“. Android (Chrome): auf das Schloss-Symbol neben der Adresse tippen → Berechtigungen → Benachrichtigungen zulassen. Danach die Seite neu laden.',
              { appName },
            )}
          </p>
        </div>
      )}
      {status === 'unsupported' && (
        <div className="prf-note">
          <strong>{tr('Dieser Browser kann keine Benachrichtigungen')}</strong>
          <p className="prf-hint">
            {tr(
              'Probiere es mit Chrome, Firefox, Edge oder – auf dem iPhone – mit der installierten App.',
            )}
          </p>
        </div>
      )}
      {pushOn && (
        <button
          type="button"
          className="btn btn-block"
          disabled={pending === 'test'}
          onClick={() => void sendTest()}
        >
          {tr('🔔 Testbenachrichtigung senden')}
        </button>
      )}
      {pushOn && <MitteilungsProtokoll />}
    </KlappKarte>
  );
}
