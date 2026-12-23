import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { appName } from '../../lib/instanz.js';
import {
  aboVorhanden,
  enablePush,
  isStandalone,
  pushMeldung,
  pushSupported,
} from '../../lib/push.js';
import { useSession } from '../../state/session.js';
import { toast, useUi } from '../../state/ui.js';
import { errorMessage, notificationSettings, patchMe } from '../profile/helpers.js';
import {
  fortschritt,
  geraetErkennen,
  schritteBewerten,
  type FaktenEingabe,
  type Schritt,
} from './ersteSchritte.js';
import './hilfe.css';

function erlaubnisJetzt(): FaktenEingabe['erlaubnis'] {
  return pushSupported() ? Notification.permission : 'unsupported';
}

/**
 * „Erste Schritte“: eine Liste zum Abhaken, die sich selbst abhakt.
 *
 * Was sich erkennen lässt, wird erkannt – installiert, Erlaubnis und Abo,
 * Profilbild, Spitzname, bestätigte Adresse, Passkey oder zweiter Faktor. Zu
 * jedem offenen Schritt steht, wie er geht, und wo möglich ein Knopf, der es
 * gleich hier erledigt.
 */
export function ErsteSchritteSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const user = useSession((state) => state.user);
  const installPrompt = useUi((state) => state.installPrompt);
  const setInstallPrompt = useUi((state) => state.setInstallPrompt);
  const [geraet] = useState(() =>
    geraetErkennen(navigator.userAgent, navigator.maxTouchPoints, navigator.platform),
  );
  const [installiert, setInstalliert] = useState(() => isStandalone());
  const [erlaubnis, setErlaubnis] = useState(erlaubnisJetzt);
  const [hatAbo, setHatAbo] = useState(false);
  const [passkeys, setPasskeys] = useState<number | null>(null);
  const [zweiterFaktor, setZweiterFaktor] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'push' | 'test' | 'install' | null>(null);

  const auffrischen = useCallback(() => {
    setInstalliert(isStandalone());
    setErlaubnis(erlaubnisJetzt());
    void aboVorhanden().then(setHatAbo);
    void api.passkeys
      .list()
      .then((liste) => setPasskeys(liste.length))
      .catch(() => setPasskeys(null));
    void api.zweiterFaktor
      .stand()
      .then((stand) => setZweiterFaktor(stand.aktiv))
      .catch(() => setZweiterFaktor(null));
  }, []);

  useEffect(() => {
    if (open) auffrischen();
  }, [open, auffrischen]);

  const schritte = schritteBewerten({
    geraet,
    installiert,
    erlaubnis,
    hatAbo,
    user,
    passkeys,
    zweiterFaktor,
  });
  const stand = fortschritt(schritte);

  function gehe(pfad: string) {
    onClose();
    navigate(pfad);
  }

  async function installieren() {
    if (!installPrompt) return;
    setBusy('install');
    try {
      await installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (outcome === 'accepted') {
        toast(`${appName()} wird hinzugefügt – öffne die App danach über ihr Symbol.`, 'success');
      }
    } catch (error) {
      toast(errorMessage(error, 'Installation fehlgeschlagen'), 'error');
    } finally {
      setBusy(null);
    }
  }

  function mitteilungenEinschalten() {
    setBusy('push');
    // Kein `await` vor `enablePush()`: Safari will die Frage im selben Takt
    // wie den Tipp (siehe lib/push.ts).
    void enablePush()
      .then(async (ergebnis) => {
        setErlaubnis(erlaubnisJetzt());
        if (!ergebnis.ok) {
          toast(pushMeldung(ergebnis), 'error');
          return;
        }
        setHatAbo(true);
        const jetzt = useSession.getState().user;
        await patchMe({
          settings: { notifications: { ...notificationSettings(jetzt), push: true } },
        });
        toast('Mitteilungen sind an', 'success');
      })
      .catch((error) => toast(errorMessage(error, 'Mitteilungen gingen gerade nicht'), 'error'))
      .finally(() => setBusy(null));
  }

  async function testSenden() {
    setBusy('test');
    try {
      const { delivered } = await api.push.test();
      toast(
        delivered > 0
          ? 'Testmitteilung ist unterwegs – sie sollte gleich erscheinen.'
          : 'Kein Gerät angemeldet. Schalte die Mitteilungen erst ein.',
        delivered > 0 ? 'success' : 'error',
      );
    } catch (error) {
      toast(errorMessage(error, 'Testmitteilung fehlgeschlagen'), 'error');
    } finally {
      setBusy(null);
    }
  }

  function aktion(schritt: Schritt): ReactNode {
    switch (schritt.key) {
      case 'installieren':
        if (schritt.erledigt) return null;
        return (
          <InstallAnleitung
            geraet={geraet}
            kannAnbieten={Boolean(installPrompt)}
            busy={busy === 'install'}
            onInstallieren={() => void installieren()}
          />
        );
      case 'mitteilungen':
        if (geraet === 'iphone' && !installiert) return null;
        return (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {!schritt.erledigt && erlaubnis !== 'denied' && erlaubnis !== 'unsupported' && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy === 'push'}
                onClick={mitteilungenEinschalten}
              >
                Mitteilungen einschalten
              </button>
            )}
            {schritt.erledigt && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy === 'test'}
                onClick={() => void testSenden()}
              >
                🔔 Testmitteilung senden
              </button>
            )}
          </div>
        );
      case 'profilbild':
      case 'spitzname':
        return schritt.erledigt ? null : (
          <button type="button" className="btn btn-sm" onClick={() => gehe('/profil')}>
            Zum Profil
          </button>
        );
      case 'email':
        return schritt.erledigt ? null : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => gehe('/profil/einstellungen#email')}
          >
            Zur E-Mail-Adresse
          </button>
        );
      case 'sicherheit':
        return schritt.erledigt ? null : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => gehe('/profil/einstellungen#passkeys')}
          >
            Passkey einrichten
          </button>
        );
      default:
        return null;
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Erste Schritte">
      <div className="stack">
        <p className="prf-hint" aria-live="polite">
          {stand.fertig
            ? 'Alles Wichtige ist eingerichtet. 🎉'
            : `${stand.erledigt} von ${stand.gesamt} wichtigen Schritten erledigt.`}{' '}
          Du findest diese Liste jederzeit unter Einstellungen → Hilfe.
        </p>
        <ol className="hlf-schritte">
          {schritte.map((schritt, index) => (
            <li
              key={schritt.key}
              className={schritt.erledigt ? 'hlf-schritt is-erledigt' : 'hlf-schritt'}
              data-schritt={schritt.key}
              data-erledigt={schritt.erledigt ? 'ja' : 'nein'}
            >
              <span className="hlf-haken" aria-hidden="true">
                {schritt.erledigt ? '✅' : index + 1}
              </span>
              <div className="stack" style={{ gap: 6, minWidth: 0 }}>
                <strong>
                  {schritt.titel}
                  {schritt.freiwillig ? <span className="prf-hint"> · freiwillig</span> : null}
                  <span className="visually-hidden">
                    {schritt.erledigt ? ' – erledigt' : ' – noch offen'}
                  </span>
                </strong>
                <p className="prf-hint">{schritt.hinweis}</p>
                {aktion(schritt)}
              </div>
            </li>
          ))}
        </ol>
        <button type="button" className="btn btn-ghost btn-block" onClick={auffrischen}>
          Erneut prüfen
        </button>
        <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
          {stand.fertig ? 'Fertig' : 'Später weitermachen'}
        </button>
      </div>
    </Sheet>
  );
}

function InstallAnleitung({
  geraet,
  kannAnbieten,
  busy,
  onInstallieren,
}: {
  geraet: FaktenEingabe['geraet'];
  kannAnbieten: boolean;
  busy: boolean;
  onInstallieren: () => void;
}) {
  if (geraet === 'iphone') {
    return (
      <div className="stack" style={{ gap: 6 }}>
        <p className="prf-note is-warn" data-testid="iphone-push-hinweis">
          <strong>Wichtig auf dem iPhone:</strong> Mitteilungen kommen nur an, wenn du {appName()}
          zum Home-Bildschirm hinzufügst und von dort öffnest. Im Safari-Tab geht das nicht.
        </p>
        <ol className="prf-steps">
          <li>{appName()} in Safari öffnen (in anderen Browsern geht es auf dem iPhone nicht).</li>
          <li>
            Unten in der Leiste auf das Teilen-Symbol tippen – das Quadrat mit dem Pfeil nach oben.
            Auf dem iPad sitzt es oben rechts.
          </li>
          <li>Nach unten scrollen und „Zum Home-Bildschirm“ wählen.</li>
          <li>Oben rechts „Hinzufügen“ tippen.</li>
          <li>
            Safari schließen und {appName()} über das neue Symbol öffnen. Dann einmal neu anmelden
            und hier mit „Mitteilungen erlauben“ weitermachen.
          </li>
        </ol>
      </div>
    );
  }
  if (kannAnbieten) {
    return (
      <button
        type="button"
        className="btn btn-sm btn-primary"
        disabled={busy}
        onClick={onInstallieren}
      >
        ＋ Zum Startbildschirm hinzufügen
      </button>
    );
  }
  if (geraet === 'android') {
    return (
      <ol className="prf-steps">
        <li>{appName()} in Chrome öffnen.</li>
        <li>Oben rechts auf die drei Punkte ⋮ tippen.</li>
        <li>„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen und bestätigen.</li>
        <li>Die App danach über ihr Symbol öffnen.</li>
      </ol>
    );
  }
  return (
    <ol className="prf-steps">
      <li>
        In Chrome oder Edge: rechts in der Adressleiste auf das Symbol „App installieren“ (ein
        Bildschirm mit Pfeil) klicken – oder im Menü ⋮ „{appName()} installieren“ wählen.
      </li>
      <li>In Safari auf dem Mac: Menü „Ablage“ → „Zum Dock hinzufügen“.</li>
      <li>Firefox kann keine Apps installieren – dort einfach als Lesezeichen behalten.</li>
    </ol>
  );
}
