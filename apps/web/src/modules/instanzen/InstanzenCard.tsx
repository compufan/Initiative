import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api.js';
import { aktiveInstanz, ERSTE_INSTANZ, wechseln, type Mitgliedschaft } from '../../lib/instanz.js';
import { toast } from '../../state/ui.js';
import { instanzApi, useInstanz } from './stand.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * Einstellungen → Instanzen: wechseln (wer in mehr als einer Mitglied ist)
 * und mit einem Einladungscode einer weiteren beitreten – ohne zweites Konto.
 *
 * Nur, wenn der Server Instanzen eingeschaltet hat. Jede Instanz ist eine
 * eigene, getrennte Ablage: Was hier steht, sieht man nur in ihr.
 */
export function InstanzenCard() {
  const stand = useInstanz((zustand) => zustand.stand);
  const [meine, setMeine] = useState<Mitgliedschaft[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);

  useEffect(() => {
    if (!stand?.an) return undefined;
    let aus = false;
    void instanzApi
      .meine()
      .then((liste) => {
        if (!aus) setMeine(liste);
      })
      .catch(() => {
        if (!aus) setMeine([]);
      });
    return () => {
      aus = true;
    };
  }, [stand?.an]);

  if (!stand?.an) return null;

  async function beitreten(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFehler(null);
    try {
      const instanz = await instanzApi.beitreten(code.trim());
      toast(tr('Willkommen in „{name}“', { name: instanz.name }), 'success');
      setCode('');
      wechseln(instanz.slug);
    } catch (error) {
      setFehler(error instanceof ApiError ? error.message : tr('Beitreten hat nicht geklappt.'));
    } finally {
      setBusy(false);
    }
  }

  const hier = stand.slug ?? aktiveInstanz() ?? ERSTE_INSTANZ;

  return (
    <section className="card stack" aria-labelledby="prf-instanzen-title" id="instanzen">
      <h2 className="prf-block-title" id="prf-instanzen-title">
        {tr('Instanzen')}
      </h2>
      <p className="prf-hint">
        {trx(
          'Du bist gerade in {name}. Jede Instanz ist getrennt: eigene Chats, Sammlungen, Mitglieder und ein eigenes Profil. Anmeldung, Passwort und Passkeys gelten für alle.',
          { name: <strong>{stand.name}</strong> },
        )}
      </p>
      {meine && meine.length > 1 && (
        <ul
          className="stack"
          style={{ margin: 0, padding: 0, listStyle: 'none', gap: 8 }}
          aria-label={tr('Meine Instanzen')}
        >
          {meine.map((instanz) => {
            const aktuell = instanz.slug === hier;
            return (
              <li key={instanz.id} className="row" style={{ gap: 10, alignItems: 'center' }}>
                {/* Ihr eigenes Symbol – die erste ohne eigenes ihr eingebautes. */}
                <img
                  aria-hidden="true"
                  alt=""
                  src={
                    instanz.symbol ??
                    document
                      .querySelector<HTMLLinkElement>('link[rel="icon"][sizes="64x64"]')
                      ?.getAttribute('href') ??
                    '/icons/favicon-64.png'
                  }
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    objectFit: 'cover',
                    flex: '0 0 auto',
                    outline: `2px solid ${instanz.branding.akzent ?? 'transparent'}`,
                  }}
                />
                <span className="stack" style={{ gap: 0, flex: 1 }}>
                  <strong>{instanz.name}</strong>
                  <span className="prf-hint">
                    {instanz.rolle === 'admin'
                      ? aktuell
                        ? tr('Admin · hier bist du gerade')
                        : tr('Admin')
                      : aktuell
                        ? tr('Mitglied · hier bist du gerade')
                        : tr('Mitglied')}
                  </span>
                </span>
                {!aktuell && (
                  <button
                    type="button"
                    className="btn"
                    data-testid={`instanz-wechseln-${instanz.slug}`}
                    onClick={() =>
                      wechseln(instanz.slug, '/', {
                        name: instanz.name,
                        symbol: instanz.symbol ?? null,
                      })
                    }
                  >
                    {tr('Wechseln')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {meine && meine.length > 1 && (
        <p className="prf-hint">
          {tr(
            'Eigenes App-Symbol je Instanz: in die Instanz wechseln, dann unter „App installieren“ (weiter unten) installieren. Das Symbol öffnet später genau diese Instanz.',
          )}
        </p>
      )}
      <form className="stack" onSubmit={(event) => void beitreten(event)}>
        <div className="field">
          <label htmlFor="instanz-code">{tr('Mit Einladungscode beitreten')}</label>
          <input
            id="instanz-code"
            className="input"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder={tr('XXXX-XXXX-XXXX')}
            aria-describedby={fehler ? 'instanz-code-fehler' : 'instanz-code-hinweis'}
            aria-invalid={fehler ? true : undefined}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <p id="instanz-code-hinweis" className="prf-hint" style={{ margin: '4px 0 0' }}>
            {tr(
              'Ein Code aus einer anderen Instanz macht dich dort Mitglied – mit deinem bestehenden Konto. Dein Profil von hier wird als Vorschlag übernommen.',
            )}
          </p>
          {fehler && (
            <p id="instanz-code-fehler" className="prf-hint" role="alert" style={{ margin: 0 }}>
              {fehler}
            </p>
          )}
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
          {busy ? tr('Wird geprüft …') : tr('Beitreten')}
        </button>
      </form>
    </section>
  );
}
