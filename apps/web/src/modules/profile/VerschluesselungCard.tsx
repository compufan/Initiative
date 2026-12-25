import { LangText } from '../../components/LangText.js';
import { useEffect, useState, type FormEvent } from 'react';
import { e2eApi, type GeraeteAnfrageDto } from '../../lib/e2e/api.js';
import {
  alsNotiertMarkieren,
  anfrageCode,
  einrichten,
  geraetAnfragen,
  geraetFreigeben,
  kontoStand,
  neueSicherung,
  wiederherstellen,
  type KontoStand,
  type LaufendeAnfrage,
} from '../../lib/e2e/konto.js';
import { klarSucheErlaubt, klarSucheSetzen } from '../../lib/e2e/sucheEinstellung.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { PasswortDialog } from './PasswortDialog.js';
import '../../lib/e2e/e2e.css';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';
import { KlappKarte } from './KlappKarte.js';

/**
 * Einstellungen → Verschlüsselung (Ende-zu-Ende).
 *
 * Freiwillig. Eingerichtet hat das Konto ein Schlüsselpaar; der private Teil
 * liegt nur auf den Geräten und – verschlüsselt mit dem
 * Wiederherstellungsschlüssel, den nur du kennst – als Sicherung beim
 * Server. Ein neues Gerät kommt per Wiederherstellungsschlüssel oder per
 * Freigabe von einem Gerät, auf dem du schon angemeldet bist, dazu.
 */
type Schritt = 'ruhe' | 'zeigen' | 'eingeben' | 'warten' | 'neu';

export function VerschluesselungCard() {
  const [stand, setStand] = useState<KontoStand | null>(null);
  const [schritt, setSchritt] = useState<Schritt>('ruhe');
  const [schluessel, setSchluessel] = useState('');
  const [notiert, setNotiert] = useState(false);
  const [eingabe, setEingabe] = useState('');
  const [anfrage, setAnfrage] = useState<LaufendeAnfrage | null>(null);
  const [offen, setOffen] = useState<(GeraeteAnfrageDto & { code: string })[]>([]);
  const [busy, setBusy] = useState(false);
  const [passwortFrage, setPasswortFrage] = useState(false);

  function laden() {
    void kontoStand()
      .then(setStand)
      .catch(() => setStand(null));
  }
  useEffect(laden, []);

  // Auf einem eingerichteten Gerät: offene Anfragen neuer Geräte anzeigen.
  const bereit = !!stand?.lokal;
  useEffect(() => {
    if (!bereit) return undefined;
    let aus = false;
    const holen = async () => {
      try {
        const liste = await e2eApi.anfragen();
        const mitCode = await Promise.all(
          liste.map(async (a) => ({ ...a, code: await anfrageCode(a) })),
        );
        if (!aus) setOffen(mitCode);
      } catch {
        /* nächster Versuch */
      }
    };
    void holen();
    const takt = setInterval(() => void holen(), 4000);
    return () => {
      aus = true;
      clearInterval(takt);
    };
  }, [bereit]);

  useEffect(() => () => anfrage?.abbrechen(), [anfrage]);

  async function arbeiten(arbeit: () => Promise<void>) {
    setBusy(true);
    try {
      await arbeit();
    } catch (error) {
      toast(errorMessage(error, tr('Hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  function zeigen(neu: string) {
    setSchluessel(neu);
    setNotiert(false);
    setSchritt('zeigen');
  }

  if (!stand) return null;

  if (schritt === 'zeigen') {
    return (
      <KlappKarte id="verschluesselung" titelId="prf-e2e-title" titel={tr('Verschlüsselung')}>
        <p>
          {trx(
            'Dein <b>Wiederherstellungsschlüssel</b>. Notiere ihn oder drucke ihn aus und bewahre ihn sicher auf – er ist getrennt von den Ersatzcodes des zweiten Faktors. Ohne ihn kann niemand, auch nicht der Betreiber, deine verschlüsselten Chats auf einem neuen Gerät öffnen, wenn kein anderes Gerät mehr da ist.',
            { b: (x) => <strong>{x}</strong> },
          )}
        </p>
        <pre
          className="e2e-schluessel"
          data-testid="e2e-wiederherstellung"
          aria-label={tr('Wiederherstellungsschlüssel')}
        >
          {schluessel}
        </pre>
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={() => window.print()}>
            {tr('Drucken')}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() =>
              void navigator.clipboard?.writeText(schluessel).then(() => toast(tr('Kopiert')))
            }
          >
            {tr('Kopieren')}
          </button>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={notiert}
            onChange={(event) => setNotiert(event.target.checked)}
          />
          {tr('Ich habe den Schlüssel sicher notiert.')}
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!notiert}
          onClick={() =>
            void arbeiten(async () => {
              await alsNotiertMarkieren();
              setSchluessel('');
              setSchritt('ruhe');
              laden();
            })
          }
        >
          {tr('Fertig')}
        </button>
      </KlappKarte>
    );
  }

  // Noch gar nicht eingerichtet.
  if (!stand.server) {
    return (
      <KlappKarte id="verschluesselung" titelId="prf-e2e-title" titel={tr('Verschlüsselung')}>
        <LangText className="muted">
          {tr(
            'Mit Ende-zu-Ende-Verschlüsselung können nur die Mitglieder eines Chats dessen Nachrichten, Bilder und Dateien lesen – der Server speichert sie nur verschlüsselt. Einschalten lässt sie sich dann je Chat.',
          )}
        </LangText>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void arbeiten(async () => zeigen(await einrichten()))}
        >
          {tr('Verschlüsselung einrichten')}
        </button>
      </KlappKarte>
    );
  }

  // Eingerichtet, aber nicht auf diesem Gerät.
  if (!stand.lokal) {
    return (
      <KlappKarte id="verschluesselung" titelId="prf-e2e-title" titel={tr('Verschlüsselung')}>
        <p>
          {tr(
            'Dein Konto nutzt Ende-zu-Ende-Verschlüsselung, auf diesem Gerät fehlen aber noch die Schlüssel. Ohne sie bleiben verschlüsselte Nachrichten hier verborgen.',
          )}
        </p>
        {schritt === 'eingeben' ? (
          <form
            className="stack"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void arbeiten(async () => {
                await wiederherstellen(eingabe);
                setEingabe('');
                setSchritt('ruhe');
                toast(tr('Schlüssel auf diesem Gerät eingerichtet'));
                laden();
              });
            }}
          >
            <div className="field">
              <label htmlFor="e2e-eingabe">{tr('Wiederherstellungsschlüssel')}</label>
              <input
                id="e2e-eingabe"
                className="input"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                placeholder={tr('XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX')}
                value={eingabe}
                onChange={(event) => setEingabe(event.target.value)}
              />
            </div>
            <div className="row">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {tr('Wiederherstellen')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setSchritt('ruhe')}>
                {tr('Abbrechen')}
              </button>
            </div>
          </form>
        ) : schritt === 'warten' && anfrage ? (
          <div className="stack">
            <p>
              {tr(
                'Öffne auf einem Gerät, auf dem du schon angemeldet bist, Einstellungen → Verschlüsselung und gib dieses Gerät frei. Dort muss derselbe Code stehen:',
              )}
            </p>
            <p className="e2e-code" data-testid="e2e-geraetecode">
              {anfrage.code}
            </p>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                anfrage.abbrechen();
                setAnfrage(null);
                setSchritt('ruhe');
              }}
            >
              {tr('Abbrechen')}
            </button>
          </div>
        ) : schritt === 'neu' ? (
          <div className="stack">
            <p>
              {trx(
                '<b>Nur, wenn kein Gerät und kein Wiederherstellungsschlüssel mehr da ist.</b> Du bekommst neue Schlüssel. Ältere verschlüsselte Nachrichten kannst du erst wieder lesen, wenn ein anderes Mitglied des Chats online war; deine Kontakte sehen einen Hinweis, dass sich dein Schlüssel geändert hat.',
                { b: (x) => <strong>{x}</strong> },
              )}
            </p>
            <div className="row">
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => setPasswortFrage(true)}
              >
                {tr('Neue Schlüssel erzeugen')}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setSchritt('ruhe')}>
                {tr('Abbrechen')}
              </button>
            </div>
            {passwortFrage && (
              <PasswortDialog
                titel={tr('Neue Schlüssel erzeugen')}
                text={tr(
                  'Deine bisherigen Schlüssel gelten danach nicht mehr. Bestätige, dass du es bist.',
                )}
                knopf={tr('Neue Schlüssel erzeugen')}
                gefahr
                busy={busy}
                onAbbrechen={() => setPasswortFrage(false)}
                onBestaetigt={(passwort) =>
                  void arbeiten(async () => {
                    const neu = await einrichten(passwort);
                    setPasswortFrage(false);
                    zeigen(neu);
                  })
                }
              />
            )}
          </div>
        ) : (
          <div className="stack">
            {stand.server.hatSicherung ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setSchritt('eingeben')}
              >
                {tr('Mit Wiederherstellungsschlüssel')}
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void arbeiten(async () => {
                  const neu = await geraetAnfragen();
                  setAnfrage(neu);
                  setSchritt('warten');
                  neu.fertig
                    .then(() => {
                      toast(tr('Dieses Gerät ist freigegeben'));
                      setAnfrage(null);
                      setSchritt('ruhe');
                      laden();
                    })
                    .catch((fehler: unknown) => {
                      if (fehler instanceof Error && fehler.message === 'abgebrochen') return;
                      toast(errorMessage(fehler, tr('Freigabe fehlgeschlagen')), 'error');
                    });
                })
              }
            >
              {tr('Von einem anderen Gerät freigeben lassen')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setSchritt('neu')}>
              {tr('Schlüssel verloren?')}
            </button>
          </div>
        )}
      </KlappKarte>
    );
  }

  return (
    <KlappKarte id="verschluesselung" titelId="prf-e2e-title" titel={tr('Verschlüsselung')}>
      <p className="muted" data-testid="e2e-bereit">
        {tr(
          'Auf diesem Gerät eingerichtet. Einschalten lässt sich die Verschlüsselung je Chat (Chat-Info) und je Sammlung.',
        )}
      </p>
      <p className="muted">
        {trx('Dein Fingerabdruck: {match}', {
          match: <code>{stand.server!.fingerabdruck.slice(0, 32).match(/.{4}/g)!.join(' ')}</code>,
        })}
      </p>
      {!stand.notiert ? (
        <p className="e2e-warnung" role="alert">
          {tr(
            'Du hast noch keinen Wiederherstellungsschlüssel notiert. Meldest du dich ab oder verlierst du dieses Gerät, sind deine verschlüsselten Chats sonst unter Umständen nicht mehr lesbar.',
          )}
        </p>
      ) : null}
      {offen.map((a) => (
        <div key={a.id} className="e2e-anfrage stack" data-testid="e2e-anfrage">
          <p>
            {trx('{geraet} möchte deine Schlüssel. Code:', {
              geraet: <strong>{a.geraet ?? tr('Neues Gerät')}</strong>,
            })}{' '}
            <span className="e2e-code">{a.code}</span>
          </p>
          <p className="muted">
            {tr('Gib es nur frei, wenn auf dem neuen Gerät genau dieser Code steht.')}
          </p>
          <div className="row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void arbeiten(async () => {
                  await geraetFreigeben(a);
                  setOffen((liste) => liste.filter((x) => x.id !== a.id));
                  toast(tr('Gerät freigegeben'));
                })
              }
            >
              {tr('Freigeben')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                void arbeiten(async () => {
                  await e2eApi.anfrageLoeschen(a.id);
                  setOffen((liste) => liste.filter((x) => x.id !== a.id));
                })
              }
            >
              {tr('Ablehnen')}
            </button>
          </div>
        </div>
      ))}
      <KlarSucheSchalter />
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() => void arbeiten(async () => zeigen(await neueSicherung()))}
      >
        {tr('Neuen Wiederherstellungsschlüssel erzeugen')}
      </button>
    </KlappKarte>
  );
}

/**
 * „Suche in unverschlüsselten Inhalten auf dem Server“ – eine Einstellung
 * dieses Geräts. Aus: Der Suchbegriff geht nie im Klartext zum Server.
 */
function KlarSucheSchalter() {
  const [an, setAn] = useState(klarSucheErlaubt);
  return (
    <div className="stack">
      <label className="row">
        <input
          type="checkbox"
          checked={an}
          data-testid="e2e-klarsuche"
          onChange={(event) => {
            klarSucheSetzen(event.target.checked);
            setAn(event.target.checked);
          }}
        />
        {tr('Suche in unverschlüsselten Inhalten auf dem Server')}
      </label>
      <p className="muted">
        {an
          ? tr(
              'Dein Suchbegriff geht für unverschlüsselte Chats an den Server – getrennt von der verschlüsselten Suche, die nur Zufallswerte schickt.',
            )
          : tr(
              'Dein Suchbegriff verlässt dieses Gerät nicht. Gefunden wird nur, was in verschlüsselten Chats und Sammlungen steht.',
            )}
      </p>
    </div>
  );
}
