import { useEffect, useState } from 'react';
import { api, type PasskeyDto } from '../../lib/api.js';
import { passkeysUsable, registerPasskey } from '../../lib/passkeys.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Sheet } from '../../components/Sheet.js';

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

  async function add() {
    setBusy(true);
    try {
      const created = await registerPasskey();
      setKeys((current) => [created, ...(current ?? [])]);
      toast('Gerät eingerichtet', 'success');
    } catch (error) {
      // Abbruch durch den Nutzer ist kein Fehler, den man anschreien muss.
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        toast('Abgebrochen', 'error');
      } else {
        toast(errorMessage(error, 'Einrichten fehlgeschlagen'), 'error');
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
      toast('Gerät entfernt', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Entfernen fehlgeschlagen'), 'error');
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
      toast(errorMessage(error, 'Umbenennen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (available === false && (keys?.length ?? 0) === 0) return null;

  return (
    <section className="card stack" id="passkeys" aria-labelledby="prf-passkey-title">
      <h2 className="prf-block-title" id="prf-passkey-title">
        Ohne Passwort anmelden
      </h2>
      <p className="prf-hint">
        Richte dieses Gerät einmal ein, dann genügt beim Anmelden Face ID, dein Fingerabdruck oder
        die Geräte-PIN. Der Schlüssel bleibt im Gerät.
      </p>

      {keys && keys.length > 0 && (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {keys.map((key) => (
            <li key={key.id} className="row" style={{ gap: 10, alignItems: 'center' }}>
              <span className="stack" style={{ gap: 0, flex: 1 }}>
                <strong>{key.label}</strong>
                <span className="prf-hint">
                  {key.lastUsedAt
                    ? `zuletzt benutzt am ${new Date(key.lastUsedAt).toLocaleDateString('de-DE')}`
                    : 'noch nicht benutzt'}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                aria-label={`„${key.label}" umbenennen`}
                onClick={() => {
                  setNeuerName(key.label);
                  setUmbenennen(key);
                }}
              >
                Umbenennen
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                aria-label={`„${key.label}" entfernen`}
                onClick={() => setWeg(key)}
                data-tipp="Dieses Gerät kann sich danach nicht mehr ohne Passwort anmelden"
              >
                Entfernen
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
        <p className="prf-hint">Wird geprüft …</p>
      ) : available ? (
        <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
          {keys && keys.length > 0 ? 'Weiteres Gerät einrichten' : 'Dieses Gerät einrichten'}
        </button>
      ) : (
        <p className="prf-hint">
          Dieses Gerät bietet keinen eingebauten Sensor an. Auf dem iPhone geht es nur in der zum
          Home-Bildschirm hinzugefügten App, in Safari.
        </p>
      )}
      <Sheet
        open={umbenennen != null}
        onClose={() => setUmbenennen(null)}
        variant="modal"
        title="Passkey umbenennen"
      >
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (umbenennen) void rename(umbenennen, neuerName);
          }}
        >
          <div className="field">
            <label htmlFor="passkey-name">Bezeichnung</label>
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
            Speichern
          </button>
        </form>
      </Sheet>
      {weg && (
        <ConfirmDialog
          open
          title={`„${weg.label}" entfernen?`}
          description="Dieses Gerät kann sich danach nicht mehr ohne Passwort anmelden. Einrichten lässt es sich jederzeit wieder – der alte Schlüssel kommt aber nicht zurück."
          confirmLabel="Entfernen"
          danger
          busy={busy}
          onCancel={() => setWeg(null)}
          onConfirm={() => void drop(weg)}
        />
      )}
    </section>
  );
}
