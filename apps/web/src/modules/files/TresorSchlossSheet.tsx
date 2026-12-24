import { useEffect, useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import {
  autoSperre,
  passkeyHinzufuegen,
  passwortSetzen,
  prfVerfuegbar,
  schlossTeilEntfernen,
  tresorApi,
  wiederherstellungSetzen,
  type TresorStand,
} from '../../lib/e2e/tresor.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

/** Tresor-Passwort, Passkeys, Wiederherstellung und automatische Sperre. */
export function TresorSchlossSheet({
  stand,
  onStand,
  onClose,
}: {
  stand: TresorStand;
  onStand: (s: TresorStand) => void;
  onClose: () => void;
}) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [wh, setWh] = useState('');
  const [name, setName] = useState('');
  const [prf, setPrf] = useState<'ja' | 'nein' | 'vielleicht'>('nein');
  const [minuten, setMinuten] = useState(stand.autoSperreMin);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void prfVerfuegbar().then(setPrf);
  }, []);

  async function tun(f: () => Promise<TresorStand>, ok: string) {
    setBusy(true);
    try {
      onStand(await f());
      toast(ok, 'success');
      setPw('');
      setPw2('');
      setWh('');
      setName('');
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const pwPasst = pw.length >= 8 && pw === pw2;

  return (
    <Sheet open onClose={onClose} title={tr('Schloss und Einstellungen')}>
      <div className="stack">
        <section className="stack" aria-labelledby="tresor-pw">
          <h3 id="tresor-pw">{tr('Tresor-Passwort')}</h3>
          <p className="fil-hint">
            {stand.passwort
              ? tr('Ein Tresor-Passwort ist gesetzt.')
              : tr('Noch kein eigenes Passwort – der Tresor öffnet sich mit deinem Konto.')}
          </p>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder={
              stand.passwort ? tr('Neues Passwort') : tr('Passwort (mindestens 8 Zeichen)')
            }
            aria-label={tr('Neues Tresor-Passwort')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder={tr('Wiederholen')}
            aria-label={tr('Neues Tresor-Passwort wiederholen')}
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
          />
          {!stand.schloss && (
            <input
              className="input"
              autoComplete="off"
              placeholder={tr('Wiederherstellungsschlüssel (leer: nicht zurückholbar)')}
              aria-label={tr('Wiederherstellungsschlüssel')}
              value={wh}
              onChange={(e) => setWh(e.target.value)}
            />
          )}
          {!stand.schloss && !wh.trim() && pw && (
            <p className="fil-hint fil-hint-warn">
              {tr('Ohne Wiederherstellungsschlüssel: Passwort vergessen heißt Tresor verloren.')}
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!pwPasst || busy}
              onClick={() =>
                void tun(
                  () =>
                    passwortSetzen(stand, pw, !stand.schloss ? wh.trim() || undefined : undefined),
                  stand.passwort ? tr('Passwort geändert.') : tr('Passwort gesetzt.'),
                )
              }
            >
              {stand.passwort ? tr('Passwort ändern') : tr('Passwort setzen')}
            </button>
            {stand.passwort && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() =>
                  void tun(
                    () => schlossTeilEntfernen(stand, { passwort: true }),
                    tr('Passwort entfernt.'),
                  )
                }
              >
                {tr('Passwort entfernen')}
              </button>
            )}
          </div>
        </section>
        <section className="stack" aria-labelledby="tresor-pk">
          <h3 id="tresor-pk">{tr('Passkeys')}</h3>
          {stand.passkeys.length === 0 && (
            <p className="fil-hint">{tr('Kein Passkey für den Tresor.')}</p>
          )}
          {stand.passkeys.map((p) => (
            <div key={p.id} className="row row-between">
              <span>🔑 {p.name}</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  void tun(
                    () => schlossTeilEntfernen(stand, { passkey: p.credentialId }),
                    tr('Passkey entfernt.'),
                  )
                }
              >
                {tr('Entfernen')}
              </button>
            </div>
          ))}
          {prf === 'nein' ? (
            <p className="fil-hint">
              {tr(
                'Dieses Gerät oder dieser Browser kann den Tresor nicht mit einem Passkey schützen.',
              )}
            </p>
          ) : (
            <div className="row">
              <input
                className="input"
                placeholder={tr('Name, z. B. „Handy“')}
                aria-label={tr('Name des Passkeys')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void tun(() => passkeyHinzufuegen(name), tr('Passkey hinzugefügt.'))}
              >
                {tr('Passkey hinzufügen')}
              </button>
            </div>
          )}
        </section>
        {stand.schloss && (
          <section className="stack" aria-labelledby="tresor-wh">
            <h3 id="tresor-wh">{tr('Mit dem Wiederherstellungsschlüssel zurückholbar')}</h3>
            <p className="fil-hint">
              {stand.wiederherstellung
                ? stand.wiederherstellungVeraltet
                  ? tr(
                      'Hinterlegt – aber dein Wiederherstellungsschlüssel ist inzwischen ein neuer. Gib ihn hier neu ein.',
                    )
                  : tr(
                      'Ja – mit deinem Wiederherstellungsschlüssel kommst du auch ohne Passwort hinein.',
                    )
                : tr('Nein. Wer Passwort und Passkeys verliert, verliert alles im Tresor.')}
            </p>
            <div className="row">
              <input
                className="input"
                autoComplete="off"
                placeholder={tr('Wiederherstellungsschlüssel')}
                aria-label={tr('Wiederherstellungsschlüssel hinterlegen')}
                value={wh}
                onChange={(e) => setWh(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={!wh.trim() || busy}
                onClick={() =>
                  void tun(() => wiederherstellungSetzen(wh), tr('Wiederherstellung hinterlegt.'))
                }
              >
                {tr('Hinterlegen')}
              </button>
            </div>
            {stand.wiederherstellung && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  void tun(() => wiederherstellungSetzen(null), tr('Wiederherstellung entfernt.'))
                }
              >
                {tr('Nicht mehr zurückholbar machen')}
              </button>
            )}
          </section>
        )}
        <section className="stack" aria-labelledby="tresor-auto">
          <h3 id="tresor-auto">{tr('Automatisch sperren')}</h3>
          <label className="row">
            {tr('Nach')}
            <input
              className="input"
              type="number"
              min={1}
              max={60}
              style={{ width: 80 }}
              value={minuten}
              aria-label={tr('Minuten bis zur automatischen Sperre')}
              onChange={(e) => setMinuten(Number(e.target.value))}
            />
            {tr('Minuten ohne Bedienung')}
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || minuten < 1 || minuten > 60 || minuten === stand.autoSperreMin}
            onClick={() =>
              void tun(async () => {
                const s = await tresorApi.einstellungen(Math.round(minuten));
                autoSperre.minutenSetzen(s.autoSperreMin);
                return s;
              }, tr('Gespeichert.'))
            }
          >
            {tr('Speichern')}
          </button>
          <p className="fil-hint">
            {tr(
              'Außerdem sperrt er sich, sobald die App in den Hintergrund geht oder geschlossen wird.',
            )}
          </p>
        </section>
      </div>
    </Sheet>
  );
}
