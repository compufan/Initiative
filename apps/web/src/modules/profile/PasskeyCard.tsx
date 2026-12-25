import { useEffect, useState } from 'react';
import { api, type PasskeyDto } from '../../lib/api.js';
import { passkeysUsable, registerPasskey } from '../../lib/passkeys.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { PasswortDialog } from './PasswortDialog.js';
import { Sheet } from '../../components/Sheet.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';

/**
 * Face ID, Fingerabdruck oder Geräte-PIN statt Passwort.
 *
 * Der Schlüssel entsteht im Gerät und verlässt es nie – hinterlegt wird nur
 * der öffentliche Teil. Deshalb hängt das an genau diesem Gerät: Für Handy und
 * Rechner richtet man es je einmal ein.
 */
export function PasskeyCard() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<PasskeyDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Ein entfernter Passkey kommt nicht zurück – das Gerät muss neu
  // eingerichtet werden. Jede andere unumkehrbare Aktion in diesem Modul
  // fragt vorher nach; diese als einzige nicht.
  const [weg, setWeg] = useState<PasskeyDto | null>(null);
  /** Umbenennen: „iPhone“ und „iPhone (alt)“ auseinanderhalten. */
  const [umbenennen, setUmbenennen] = useState<PasskeyDto | null>(null);
  const [neuerName, setNeuerName] = useState('');
  const [passwortFrage, setPasswortFrage] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void passkeysUsable().then((value) => {
      if (!cancelled) setAvailable(value);
    });
    void api.passkeys
      .list()
      .then((value) => {
        if (!cancelled) setKeys(value);
      })
      .catch(() => {
        // Ältere Server kennen den Endpunkt nicht.
        if (!cancelled) setKeys([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function add(passwort: string) {
    setBusy(true);
    try {
      const created = await registerPasskey(passwort);
      setPasswortFrage(false);
      setKeys((current) => [created, ...(current ?? [])]);
      toast(tr('Gerät eingerichtet'), 'success');
    } catch (error) {
      // Abbruch durch den Nutzer ist kein Fehler, den man anschreien muss.
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        toast(tr('Abgebrochen'), 'error');
      } else {
        toast(errorMessage(error, tr('Einrichten fehlgeschlagen')), 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  async function drop(key: PasskeyDto) {
    setBusy(true);
    try {
      await api.passkeys.remove(key.id);
      setKeys((current) => current?.filter((item) => item.id !== key.id) ?? null);
      setWeg(null);
      toast(tr('Gerät entfernt'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Entfernen fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rename(key: PasskeyDto, label: string) {
    setBusy(true);
    try {
      const neu = await api.passkeys.rename(key.id, label);
      setKeys((current) => current?.map((item) => (item.id === neu.id ? neu : item)) ?? null);
      setUmbenennen(null);
    } catch (error) {
      toast(errorMessage(error, tr('Umbenennen fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (available === false && (keys?.length ?? 0) === 0) return null;

  return (
    <KlappKarte titelId="prf-passkey-title" id="passkeys" titel={tr('Ohne Passwort anmelden')}>
      <p className="prf-hint">
        {tr(
          'Richte dieses Gerät einmal ein, dann genügt beim Anmelden Face ID, dein Fingerabdruck oder die Geräte-PIN. Der Schlüssel bleibt im Gerät.',
        )}
      </p>
      {keys && keys.length > 0 && (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {keys.map((key) => (
            <li key={key.id} className="row" style={{ gap: 10, alignItems: 'center' }}>
              <span className="stack" style={{ gap: 0, flex: 1 }}>
                <strong>{key.label}</strong>
                <span className="prf-hint">
                  {key.lastUsedAt
                    ? tr('zuletzt benutzt am {lastUsedAt}', {
                        lastUsedAt: new Date(key.lastUsedAt).toLocaleDateString(gebiet()),
                      })
                    : tr('noch nicht benutzt')}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                aria-label={tr('„{label}" umbenennen', { label: key.label })}
                onClick={() => {
                  setNeuerName(key.label);
                  setUmbenennen(key);
                }}
              >
                {tr('Umbenennen')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                aria-label={tr('„{label}" entfernen', { label: key.label })}
                onClick={() => setWeg(key)}
                data-tipp={tr('Dieses Gerät kann sich danach nicht mehr ohne Passwort anmelden')}
              >
                {tr('Entfernen')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {/*
          Drei Zustände, nicht zwei.

          `available` beginnt bei `null` und wird erst nach der Prüfung
          gesetzt. Der Zweig behandelte `null` wie `false` und behauptete
          damit für einen Augenblick, das Gerät könne keine Passkeys – auf
          einem langsamen Telefon lange genug, dass man es liest und die Karte
          wieder zumacht.
      */}
      {available === null ? (
        <p className="prf-hint">{tr('Wird geprüft …')}</p>
      ) : available ? (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => setPasswortFrage(true)}
        >
          {keys && keys.length > 0
            ? tr('Weiteres Gerät einrichten')
            : tr('Dieses Gerät einrichten')}
        </button>
      ) : (
        <p className="prf-hint">
          {tr(
            'Dieses Gerät bietet keinen eingebauten Sensor an. Auf dem iPhone geht es nur in der zum Home-Bildschirm hinzugefügten App, in Safari.',
          )}
        </p>
      )}
      <Sheet
        open={umbenennen != null}
        onClose={() => setUmbenennen(null)}
        variant="modal"
        title={tr('Passkey umbenennen')}
      >
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (umbenennen) void rename(umbenennen, neuerName);
          }}
        >
          <div className="field">
            <label htmlFor="passkey-name">{tr('Bezeichnung')}</label>
            <input
              id="passkey-name"
              className="input"
              required
              maxLength={64}
              value={neuerName}
              onChange={(event) => setNeuerName(event.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {tr('Speichern')}
          </button>
        </form>
      </Sheet>
      {passwortFrage && (
        <PasswortDialog
          titel={tr('Dieses Gerät einrichten')}
          text={tr(
            'Ein Passkey öffnet dein Konto ohne Passwort. Bestätige deshalb einmal, dass du es bist.',
          )}
          knopf={tr('Weiter')}
          busy={busy}
          onAbbrechen={() => setPasswortFrage(false)}
          onBestaetigt={(passwort) => void add(passwort)}
        />
      )}
      {weg && (
        <ConfirmDialog
          open
          title={tr('„{label}" entfernen?', { label: weg.label })}
          description={tr(
            'Dieses Gerät kann sich danach nicht mehr ohne Passwort anmelden. Einrichten lässt es sich jederzeit wieder – der alte Schlüssel kommt aber nicht zurück.',
          )}
          confirmLabel={tr('Entfernen')}
          danger
          busy={busy}
          onCancel={() => setWeg(null)}
          onConfirm={() => void drop(weg)}
        />
      )}
    </KlappKarte>
  );
}
