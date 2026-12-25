import { LangText } from '../../components/LangText.js';
import { useEffect, useState, type FormEvent } from 'react';
import { api, type ZweiterFaktorEinrichtung, type ZweiterFaktorStand } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';
import { KlappKarte } from './KlappKarte.js';

/**
 * Einstellungen → Zweiter Faktor (Authenticator-App).
 *
 * Freiwillig. Eingeschaltet fragt die Anmeldung mit Passwort zusätzlich nach
 * einem Code aus einer App wie Aegis, 2FAS oder Google Authenticator; die
 * Anmeldung mit Passkey nicht. Kein Fremddienst: Der QR-Code kommt vom
 * eigenen Server.
 *
 * Abläufe: `passwort` (Einrichten beginnen) → `scannen` (QR + erster Code) →
 * `codes` (Ersatzcodes genau einmal zeigen). Eingeschaltet: `neu` (neue
 * Ersatzcodes) oder `aus` – beides mit Passwort und Code.
 */
type Schritt = 'ruhe' | 'passwort' | 'scannen' | 'codes' | 'neu' | 'aus';

export function ZweiterFaktorCard() {
  const [stand, setStand] = useState<ZweiterFaktorStand | null>(null);
  const [schritt, setSchritt] = useState<Schritt>('ruhe');
  const [passwort, setPasswort] = useState('');
  const [code, setCode] = useState('');
  const [einrichtung, setEinrichtung] = useState<ZweiterFaktorEinrichtung | null>(null);
  const [ersatzcodes, setErsatzcodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  function laden() {
    void api.zweiterFaktor
      .stand()
      .then(setStand)
      .catch(() => setStand(null));
  }
  useEffect(laden, []);

  function zuruecksetzen(naechster: Schritt = 'ruhe') {
    setPasswort('');
    setCode('');
    setSchritt(naechster);
  }

  async function ausfuehren(event: FormEvent, arbeit: () => Promise<void>) {
    event.preventDefault();
    setBusy(true);
    try {
      await arbeit();
    } catch (error) {
      toast(errorMessage(error, tr('Hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!stand) return null;

  const passwortFeld = (
    <div className="field">
      <label htmlFor="zf-passwort">{tr('Dein Passwort')}</label>
      <input
        id="zf-passwort"
        className="input"
        type="password"
        autoComplete="current-password"
        required
        value={passwort}
        onChange={(event) => setPasswort(event.target.value)}
      />
    </div>
  );
  const codeFeld = (label: string) => (
    <div className="field">
      <label htmlFor="zf-code">{label}</label>
      <input
        id="zf-code"
        className="input"
        autoComplete="one-time-code"
        inputMode={schritt === 'scannen' ? 'numeric' : undefined}
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        required
        placeholder="123456"
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
    </div>
  );

  return (
    <KlappKarte
      titelId="prf-zf-title"
      id="zweiter-faktor"
      titel={tr('Zweiter Faktor (Authenticator-App)')}
    >
      {stand.pflicht && !stand.aktiv && (
        <p className="prf-hint" role="status" style={{ color: 'var(--danger)' }}>
          {tr(
            'Für Admins ist der zweite Faktor auf dieser Instanz verpflichtend. Bitte richte ihn jetzt ein.',
          )}
        </p>
      )}
      {schritt === 'ruhe' && !stand.aktiv && (
        <>
          <LangText className="prf-hint">
            {tr(
              'Freiwillig: Nach dem Passwort fragt die Anmeldung zusätzlich nach einem sechsstelligen Code aus einer App wie Aegis, 2FAS oder Google Authenticator. Wer dein Passwort kennt, kommt damit allein nicht hinein. Die Anmeldung mit Passkey bleibt wie sie ist.',
            )}
          </LangText>
          <button type="button" className="btn" onClick={() => zuruecksetzen('passwort')}>
            {tr('Einschalten')}
          </button>
        </>
      )}
      {schritt === 'ruhe' && stand.aktiv && (
        <>
          <p className="prf-hint" data-testid="zf-stand">
            {stand.aktivSeit
              ? tr(
                  'Eingeschaltet seit {aktivSeit}. Noch {ersatzcodesOffen} von 10 Ersatzcodes übrig.',
                  {
                    aktivSeit: new Date(stand.aktivSeit).toLocaleDateString(gebiet()),
                    ersatzcodesOffen: stand.ersatzcodesOffen,
                  },
                )
              : tr('Eingeschaltet. Noch {ersatzcodesOffen} von 10 Ersatzcodes übrig.', {
                  ersatzcodesOffen: stand.ersatzcodesOffen,
                })}
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => zuruecksetzen('neu')}>
              {tr('Neue Ersatzcodes')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => zuruecksetzen('aus')}>
              {tr('Abschalten')}
            </button>
          </div>
        </>
      )}
      {schritt === 'passwort' && (
        <form
          className="stack"
          onSubmit={(event) =>
            void ausfuehren(event, async () => {
              setEinrichtung(await api.zweiterFaktor.einrichten(passwort));
              zuruecksetzen('scannen');
            })
          }
        >
          {passwortFeld}
          <div className="row" style={{ gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {tr('Weiter')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => zuruecksetzen()}>
              {tr('Abbrechen')}
            </button>
          </div>
        </form>
      )}
      {schritt === 'scannen' && einrichtung && (
        <form
          className="stack"
          onSubmit={(event) =>
            void ausfuehren(event, async () => {
              const antwort = await api.zweiterFaktor.aktivieren(code);
              setErsatzcodes(antwort.ersatzcodes);
              setEinrichtung(null);
              zuruecksetzen('codes');
              laden();
              toast(tr('Zweiter Faktor eingeschaltet'), 'success');
            })
          }
        >
          <p className="prf-hint">
            {tr(
              '1. Scanne den Code mit deiner Authenticator-App – oder tippe auf dem Handy auf den Link, oder gib den Schlüssel von Hand ein.',
            )}
          </p>
          <div
            role="img"
            aria-label={tr('QR-Code für die Authenticator-App')}
            style={{ background: '#fff', padding: 8, borderRadius: 8, alignSelf: 'center' }}
            // Vom eigenen Server gezeichnet (qrcode-Crate), keine Fremdinhalte.
            dangerouslySetInnerHTML={{ __html: einrichtung.qrSvg }}
          />
          <a href={einrichtung.uri} className="btn btn-ghost">
            {tr('In der Authenticator-App öffnen')}
          </a>
          <p className="prf-hint">
            {trx('Schlüssel: {schluessel}', {
              schluessel: (
                <code data-testid="zf-schluessel" style={{ userSelect: 'all' }}>
                  {einrichtung.schluessel}
                </code>
              ),
            })}
          </p>
          <p className="prf-hint">
            {tr('2. Gib den sechsstelligen Code ein, den die App jetzt zeigt.')}
          </p>
          {codeFeld(tr('Code aus der App'))}
          <div className="row" style={{ gap: 8 }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {tr('Aktivieren')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => zuruecksetzen()}>
              {tr('Abbrechen')}
            </button>
          </div>
        </form>
      )}
      {schritt === 'codes' && (
        <div className="stack">
          <p className="prf-hint">
            {trx(
              '<b>Deine Ersatzcodes – nur jetzt sichtbar.</b> Jeder gilt genau einmal, falls das Handy weg ist. Schreib sie auf oder leg sie in deinen Passwortmanager.',
              { b: (x) => <strong>{x}</strong> },
            )}
          </p>
          <ol
            data-testid="zf-ersatzcodes"
            style={{ fontFamily: 'monospace', columns: 2, margin: 0, paddingLeft: 24 }}
          >
            {ersatzcodes.map((ersatz) => (
              <li key={ersatz}>{ersatz}</li>
            ))}
          </ol>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(ersatzcodes.join('\n'))
                  .then(() => toast(tr('Kopiert'), 'success'))
                  .catch(() => toast(tr('Kopieren nicht möglich'), 'error'))
              }
            >
              {tr('Kopieren')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setErsatzcodes([]);
                zuruecksetzen();
              }}
            >
              {tr('Ich habe sie gesichert')}
            </button>
          </div>
        </div>
      )}
      {(schritt === 'neu' || schritt === 'aus') && (
        <form
          className="stack"
          onSubmit={(event) =>
            void ausfuehren(event, async () => {
              if (schritt === 'neu') {
                const antwort = await api.zweiterFaktor.ersatzcodesNeu({ passwort, code });
                setErsatzcodes(antwort.ersatzcodes);
                zuruecksetzen('codes');
              } else {
                await api.zweiterFaktor.aus({ passwort, code });
                zuruecksetzen();
                toast(tr('Zweiter Faktor abgeschaltet'), 'success');
              }
              laden();
            })
          }
        >
          <p className="prf-hint">
            {schritt === 'neu'
              ? tr('Neue Ersatzcodes ersetzen alle bisherigen.')
              : tr('Danach genügt zum Anmelden wieder das Passwort.')}
          </p>
          {passwortFeld}
          {codeFeld(tr('Code aus der App oder Ersatzcode'))}
          <div className="row" style={{ gap: 8 }}>
            <button
              type="submit"
              className={schritt === 'aus' ? 'btn btn-danger' : 'btn btn-primary'}
              disabled={busy}
            >
              {schritt === 'neu' ? tr('Neue Codes erzeugen') : tr('Zweiten Faktor abschalten')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => zuruecksetzen()}>
              {tr('Abbrechen')}
            </button>
          </div>
        </form>
      )}
    </KlappKarte>
  );
}
