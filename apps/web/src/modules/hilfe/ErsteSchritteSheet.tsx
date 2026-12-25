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
import { personenApi, type IchAufFotos } from '../files/personen.js';
import { AndereEinwilligung, GesichtEinwilligung } from '../profile/GesichtEinwilligung.js';
import { Toggle } from '../profile/Toggle.js';
import { errorMessage, notificationSettings, patchMe } from '../profile/helpers.js';
import {
  fortschritt,
  geraetErkennen,
  nieWieder,
  nieWiederSetzen,
  schritteBewerten,
  type FaktenEingabe,
  type Schritt,
} from './ersteSchritte.js';
import './hilfe.css';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

function erlaubnisJetzt(): FaktenEingabe['erlaubnis'] {
  return pushSupported() ? Notification.permission : 'unsupported';
}

const gesichtStand = (ich: IchAufFotos): FaktenEingabe['gesicht'] => ({
  zugestimmt: ich.zugestimmtAt != null,
  vorlagen: ich.vorlagen,
  durchAndere: ich.durchAndere,
});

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
  const [nie, setNie] = useState(false);
  const userId = user?.id;
  useEffect(() => {
    if (open && userId) setNie(nieWieder(userId));
  }, [open, userId]);
  const [erlaubnis, setErlaubnis] = useState(erlaubnisJetzt);
  const [hatAbo, setHatAbo] = useState(false);
  const [passkeys, setPasskeys] = useState<number | null>(null);
  const [zweiterFaktor, setZweiterFaktor] = useState<boolean | null>(null);
  const [gesicht, setGesicht] = useState<FaktenEingabe['gesicht']>(null);
  const [einwilligung, setEinwilligung] = useState<'ich' | 'andere' | null>(null);
  const [busy, setBusy] = useState<'push' | 'test' | 'install' | 'gesicht' | null>(null);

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
    void personenApi
      .ich()
      .then((ich) => setGesicht(ich.dienst ? gesichtStand(ich) : null))
      .catch(() => setGesicht(null));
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
    gesicht,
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
        toast(
          tr('{appName} wird hinzugefügt – öffne die App danach über ihr Symbol.', {
            appName: appName(),
          }),
          'success',
        );
      }
    } catch (error) {
      toast(errorMessage(error, tr('Installation fehlgeschlagen')), 'error');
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
        toast(tr('Mitteilungen sind an'), 'success');
      })
      .catch((error) => toast(errorMessage(error, tr('Mitteilungen gingen gerade nicht')), 'error'))
      .finally(() => setBusy(null));
  }

  async function testSenden() {
    setBusy('test');
    try {
      const { delivered } = await api.push.test();
      toast(
        delivered > 0
          ? tr('Testmitteilung ist unterwegs – sie sollte gleich erscheinen.')
          : tr('Kein Gerät angemeldet. Schalte die Mitteilungen erst ein.'),
        delivered > 0 ? 'success' : 'error',
      );
    } catch (error) {
      toast(errorMessage(error, tr('Testmitteilung fehlgeschlagen')), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function einwilligen(was: 'ich' | 'andere') {
    setBusy('gesicht');
    try {
      const ich = await (was === 'ich'
        ? personenApi.einwilligen(true)
        : personenApi.durchAndere(true));
      setGesicht(gesichtStand(ich));
      setEinwilligung(null);
    } catch (error) {
      toast(errorMessage(error, tr('Das hat nicht geklappt')), 'error');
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
                {tr('Mitteilungen einschalten')}
              </button>
            )}
            {schritt.erledigt && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy === 'test'}
                onClick={() => void testSenden()}
              >
                {tr('🔔 Testmitteilung senden')}
              </button>
            )}
          </div>
        );
      case 'profilbild':
      case 'spitzname':
        return schritt.erledigt ? null : (
          <button type="button" className="btn btn-sm" onClick={() => gehe('/profil')}>
            {tr('Zum Profil')}
          </button>
        );
      case 'email':
        return schritt.erledigt ? null : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => gehe('/profil/einstellungen#email')}
          >
            {tr('Zur E-Mail-Adresse')}
          </button>
        );
      case 'sicherheit':
        return schritt.erledigt ? null : (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => gehe('/profil/einstellungen#passkeys')}
          >
            {tr('Passkey einrichten')}
          </button>
        );
      case 'gesicht':
        if (schritt.erledigt) return null;
        return gesicht?.zugestimmt ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => gehe('/profil/einstellungen#ich-auf-fotos')}
          >
            {tr('Foto von mir zeigen')}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => setEinwilligung('ich')}>
            {tr('Einwilligung lesen')}
          </button>
        );
      case 'gesichtAndere':
        return schritt.erledigt || !gesicht?.zugestimmt ? null : (
          <button type="button" className="btn btn-sm" onClick={() => setEinwilligung('andere')}>
            {tr('Einwilligung lesen')}
          </button>
        );
      default:
        return null;
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('Erste Schritte')}>
      <div className="stack">
        <p className="prf-hint" aria-live="polite">
          {stand.fertig
            ? tr(
                'Alles Wichtige ist eingerichtet. 🎉 Du findest diese Liste jederzeit unter Einstellungen → Hilfe.',
              )
            : tr(
                '{erledigt} von {gesamt} wichtigen Schritten erledigt. Du findest diese Liste jederzeit unter Einstellungen → Hilfe.',
                { erledigt: stand.erledigt, gesamt: stand.gesamt },
              )}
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
                  {schritt.freiwillig ? (
                    <span className="prf-hint"> {tr('· freiwillig')}</span>
                  ) : null}
                  <span className="visually-hidden">
                    {schritt.erledigt ? tr(' – erledigt') : tr(' – noch offen')}
                  </span>
                </strong>
                <p className="prf-hint">{schritt.hinweis}</p>
                {aktion(schritt)}
              </div>
            </li>
          ))}
        </ol>
        <button type="button" className="btn btn-ghost btn-block" onClick={auffrischen}>
          {tr('Erneut prüfen')}
        </button>
        {user && (
          <Toggle
            label={tr('Nicht mehr von allein zeigen')}
            description={tr('Gilt für dieses Gerät. Sonst erscheint die Liste bei jedem Start.')}
            checked={nie}
            onChange={(an) => {
              nieWiederSetzen(user.id, an);
              setNie(an);
            }}
          />
        )}
        <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
          {stand.fertig ? tr('Fertig') : tr('Später weitermachen')}
        </button>
      </div>
      <GesichtEinwilligung
        open={einwilligung === 'ich'}
        busy={busy === 'gesicht'}
        onNein={() => setEinwilligung(null)}
        onJa={() => void einwilligen('ich')}
      />
      <AndereEinwilligung
        open={einwilligung === 'andere'}
        busy={busy === 'gesicht'}
        onNein={() => setEinwilligung(null)}
        onJa={() => void einwilligen('andere')}
      />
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
          {trx(
            '<b>Wichtig auf dem iPhone:</b> Mitteilungen kommen nur an, wenn du {appName}zum Home-Bildschirm hinzufügst und von dort öffnest. Im Safari-Tab geht das nicht.',
            { b: (x) => <strong>{x}</strong>, appName: appName() },
          )}
        </p>
        <ol className="prf-steps">
          <li>
            {tr('{appName} in Safari öffnen (in anderen Browsern geht es auf dem iPhone nicht).', {
              appName: appName(),
            })}
          </li>
          <li>
            {tr(
              'Unten in der Leiste auf das Teilen-Symbol tippen – das Quadrat mit dem Pfeil nach oben. Auf dem iPad sitzt es oben rechts.',
            )}
          </li>
          <li>{tr('Nach unten scrollen und „Zum Home-Bildschirm“ wählen.')}</li>
          <li>{tr('Oben rechts „Hinzufügen“ tippen.')}</li>
          <li>
            {tr(
              'Safari schließen und {appName} über das neue Symbol öffnen. Dann einmal neu anmelden und hier mit „Mitteilungen erlauben“ weitermachen.',
              { appName: appName() },
            )}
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
        {tr('＋ Zum Startbildschirm hinzufügen')}
      </button>
    );
  }
  if (geraet === 'android') {
    return (
      <ol className="prf-steps">
        <li>{tr('{appName} in Chrome öffnen.', { appName: appName() })}</li>
        <li>{tr('Oben rechts auf die drei Punkte ⋮ tippen.')}</li>
        <li>
          {tr('„App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen und bestätigen.')}
        </li>
        <li>{tr('Die App danach über ihr Symbol öffnen.')}</li>
      </ol>
    );
  }
  return (
    <ol className="prf-steps">
      <li>
        {tr(
          'In Chrome oder Edge: rechts in der Adressleiste auf das Symbol „App installieren“ (ein Bildschirm mit Pfeil) klicken – oder im Menü ⋮ „{appName} installieren“ wählen.',
          { appName: appName() },
        )}
      </li>
      <li>{tr('In Safari auf dem Mac: Menü „Ablage“ → „Zum Dock hinzufügen“.')}</li>
      <li>{tr('Firefox kann keine Apps installieren – dort einfach als Lesezeichen behalten.')}</li>
    </ol>
  );
}
