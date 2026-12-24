import { useState } from 'react';
import { aktiveInstanz, ERSTE_INSTANZ, mitInstanz } from '../../lib/instanz.js';
import { isIos, isStandalone } from '../../lib/push.js';
import { toast, useUi } from '../../state/ui.js';
import { useAppName, useInstanz } from '../instanzen/stand.js';
import { copyText, errorMessage } from './helpers.js';
import { browserErkennen, installWege } from './installWeg.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * Home-screen installation.
 *
 * Chrome and Edge hand us a `beforeinstallprompt` event we can trigger from a
 * button; alle anderen (Samsung Internet, Firefox auf Android, Safari) nur
 * ihren Menüweg – der steht hier je Browser.
 *
 * Mit Instanzen ist jede Instanz eine eigene App mit eigenem Symbol. Was
 * installiert wird, entscheidet der Kopf der Seite beim Laden
 * (`public/instanz-kopf.js`): Nach einem Wechsel ist das die neue Instanz.
 * Die Adresse der Instanz steht zum Kopieren da – in einer schon
 * installierten App öffnet man sie im Browser, um die andere zu installieren.
 */
export function InstallCard() {
  const installPrompt = useUi((state) => state.installPrompt);
  const setInstallPrompt = useUi((state) => state.setInstallPrompt);
  const stand = useInstanz((zustand) => zustand.stand);
  const appName = useAppName();
  const [standalone] = useState(() => isStandalone());
  const [busy, setBusy] = useState(false);
  const ios = isIos();
  const browser = browserErkennen(navigator.userAgent, ios);
  const wege = installWege(appName);
  const meiner = wege.find((weg) => weg.browser === browser);
  const slug = stand?.an ? (stand.slug ?? aktiveInstanz() ?? ERSTE_INSTANZ) : null;
  const adresse = slug ? mitInstanz(`${window.location.origin}/`, slug) : null;

  async function install() {
    if (!installPrompt) return;
    setBusy(true);
    try {
      await installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (outcome === 'accepted') toast(tr('{appName} wird hinzugefügt', { appName }), 'success');
      else toast(tr('Du kannst die App später jederzeit hinzufügen'), 'info');
    } catch (error) {
      toast(errorMessage(error, tr('Installation fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const adressZeile = adresse && (
    <div className="stack" style={{ gap: 6 }}>
      <span className="prf-hint">
        {tr('Adresse von „{appName}“ – öffnet und installiert genau diese Instanz:', { appName })}
      </span>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <code style={{ wordBreak: 'break-all', flex: '1 1 200px' }} data-testid="install-adresse">
          {adresse}
        </code>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() =>
            void copyText(adresse).then((ok) =>
              toast(
                ok ? tr('Adresse kopiert') : tr('Kopieren ging nicht'),
                ok ? 'success' : 'error',
              ),
            )
          }
        >
          {tr('Adresse kopieren')}
        </button>
      </div>
    </div>
  );

  const anleitung = (schritte: string[]) => (
    <ol className="prf-steps">
      {schritte.map((schritt) => (
        <li key={schritt}>{schritt}</li>
      ))}
    </ol>
  );

  return (
    <section className="card stack" aria-labelledby="prf-install-title">
      <h2 className="prf-block-title" id="prf-install-title">
        {tr('App installieren')}
      </h2>
      {standalone ? (
        <>
          <div className="prf-note is-ok">
            <strong>{tr('✅ Die App ist installiert')}</strong>
            <p className="prf-hint">
              {tr(
                'Du hast die App vom Startbildschirm geöffnet – Vollbild, eigenes Symbol und Benachrichtigungen sind damit möglich.',
              )}
            </p>
          </div>
          {stand?.an && (
            <p className="prf-hint">
              {tr(
                'Jede Instanz ist eine eigene App. Um „{appName}“ zusätzlich als eigene App zu installieren: Adresse kopieren, im Browser öffnen (nicht in dieser App) und dort installieren.',
                { appName },
              )}
            </p>
          )}
          {adressZeile}
          {/*
              Was das Betriebssystem selbst entscheidet, steht hier als Satz
              und nicht als Versprechen.

              Das Symbol trägt seit dem Umbau eine Inhaltskennung im Namen
              (`scripts/marke.mjs`), damit ein neues Logo überhaupt eine
              Änderung im Manifest ergibt – vorher blieben die Adressen
              gleich, und Chrome sah keinen Grund, die WebAPK zu erneuern.
              Erzwingen lässt sich der Austausch trotzdem nicht: Android holt
              die neue Kachel erst, wenn alle Fenster der App zu sind, das
              Gerät am Strom hängt und im WLAN ist, und iOS erneuert das
              Symbol einer abgelegten Web-App überhaupt nie.

              Ein Anwender, der das weiss, wartet drei Tage. Einer, der es
              nicht weiss, meldet zum dritten Mal denselben Fehler – und
              genau das ist passiert.
          */}
          <p className="prf-hint">
            {trx(
              'Das Symbol auf dem Startbildschirm erneuert nicht die App, sondern das Gerät. Auf Android kann das bis zu einem Tag dauern und passiert erst, wenn die App geschlossen ist, das Gerät lädt und im WLAN hängt; wer nicht warten will, öffnet in Chrome <code>about:webapks</code> und tippt dort auf „Update“. Auf dem iPhone wird das Symbol einer abgelegten Web-App nie erneuert – dort hilft nur: vom Home-Bildschirm entfernen und neu ablegen.',
              { code: (x) => <code>{x}</code> },
            )}
          </p>
        </>
      ) : (
        <>
          <p className="prf-hint">
            {tr(
              'Als installierte App startet {appName} im Vollbild, ohne Adressleiste – und nur so kann das iPhone Benachrichtigungen schicken.',
              { appName },
            )}
          </p>
          {installPrompt && (
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={busy}
              onClick={() => void install()}
            >
              {tr('＋ {appName} installieren', { appName })}
            </button>
          )}
          {!installPrompt && meiner && (
            <>
              <p className="prf-hint" style={{ margin: 0 }}>
                {tr('So geht es in deinem Browser ({name}):', { name: meiner.name })}
              </p>
              {anleitung(meiner.schritte)}
            </>
          )}
          {!installPrompt && !meiner && (
            <p className="prf-hint">
              {tr(
                'Dein Browser bietet die Installation gerade nicht an. Im Menü des Browsers (die drei Punkte) findest du meist „App installieren“ oder „Zum Startbildschirm hinzufügen“.',
              )}
            </p>
          )}
          {adressZeile}
          <details>
            <summary>{tr('Anleitung für andere Browser')}</summary>
            {wege
              .filter((weg) => weg.browser !== browser)
              .map((weg) => (
                <div key={weg.browser}>
                  <strong>{weg.name}</strong>
                  {anleitung(weg.schritte)}
                </div>
              ))}
          </details>
        </>
      )}
    </section>
  );
}
