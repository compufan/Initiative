import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { mitInstanz, wechseln } from '../../lib/instanz.js';
import { toast } from '../../state/ui.js';
import { copyText } from '../profile/helpers.js';
import {
  instanzApi,
  useInstanz,
  type InstanzMitgliedDto,
  type InstanzVerwaltungDto,
  type LoeschPruefung,
} from './stand.js';
import './instanzen.css';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/** Die Adresse, unter der man genau diese Instanz öffnet und installiert. */
export function installAdresse(slug: string, adresse?: string): string {
  return adresse ?? mitInstanz(`${window.location.origin}/`, slug);
}

/** Kennung und Adresse zum Kopieren – nach dem Anlegen und in der Liste. */
export function AdresseZeile({ slug, adresse }: { slug: string; adresse?: string }) {
  const ziel = installAdresse(slug, adresse);
  return (
    <span className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="prf-hint" style={{ wordBreak: 'break-all' }}>
        {trx('Kennung {slug} ·', { slug: <span className="mrk-kennung">{slug}</span> })}{' '}
        <span>{ziel}</span>
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={tr('Adresse von „{slug}“ kopieren', { slug })}
        onClick={() =>
          void copyText(ziel).then((ok) =>
            toast(ok ? tr('Adresse kopiert') : tr('Kopieren ging nicht'), ok ? 'success' : 'error'),
          )
        }
      >
        {tr('Adresse kopieren')}
      </button>
    </span>
  );
}

function meldung(error: unknown, sonst: string): string {
  return error instanceof ApiError ? error.message : sonst;
}

/**
 * Verwaltung → Instanzen: nur für globale Admins (Admin-Passwort). Neue
 * Instanz anlegen, umbenennen, abschalten, Subdomains zuordnen und
 * Instanz-Admins ernennen. Ein Instanz-Admin verwaltet nur seine Instanz und
 * nichts Sicherheitskritisches.
 */
export function InstanzenVerwaltung() {
  const stand = useInstanz((zustand) => zustand.stand);
  const [liste, setListe] = useState<InstanzVerwaltungDto[] | null>(null);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [offen, setOffen] = useState<number | null>(null);
  /** Gerade angelegt: Kennung und Adresse gross zeigen. */
  const [neuAngelegt, setNeuAngelegt] = useState<InstanzVerwaltungDto | null>(null);

  async function laden() {
    try {
      setListe(await instanzApi.alle());
    } catch {
      setListe([]);
    }
  }

  useEffect(() => {
    if (stand?.an) void laden();
  }, [stand?.an]);

  if (!stand?.an) return null;

  async function anlegen(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const neu = await instanzApi.anlegen(slug.trim().toLowerCase(), name.trim());
      toast(tr('„{name}“ ist angelegt – du bist dort Admin', { name: neu.name }), 'success');
      setNeuAngelegt(neu);
      setSlug('');
      setName('');
      await laden();
    } catch (error) {
      toast(meldung(error, tr('Anlegen hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="adm-instanzen-title" id="instanzen-verwaltung">
      <h2 className="prf-block-title" id="adm-instanzen-title">
        {tr('Instanzen')}
      </h2>
      <p className="prf-hint">
        {tr(
          'Jede Instanz ist vollständig getrennt: eigene Chats, Sammlungen, Mitglieder, Einladungscodes, Marke, Push und E-Mails. Nur Admins mit dem Admin-Passwort sehen diese Liste.',
        )}
      </p>
      {liste == null ? (
        <p className="prf-hint">{tr('Wird geladen …')}</p>
      ) : (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none', gap: 10 }}>
          {liste.map((instanz) => (
            <li key={instanz.id} className="stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 10, alignItems: 'center' }}>
                <span className="stack" style={{ gap: 2, flex: 1 }}>
                  <strong>
                    {instanz.aktiv
                      ? `${instanz.name}`
                      : tr('{name} (abgeschaltet)', { name: instanz.name })}
                  </strong>
                  <span className="prf-hint">
                    {tr('{mitglieder} Mitglied(er) · {admins} Admin(s){wert}', {
                      mitglieder: instanz.mitglieder,
                      admins: instanz.admins,
                      wert: instanz.hosts.length ? ` · ${instanz.hosts.join(', ')}` : '',
                    })}
                  </span>
                  <AdresseZeile slug={instanz.slug} adresse={instanz.adresse} />
                </span>
                {instanz.slug !== stand.slug && instanz.aktiv && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => wechseln(instanz.slug)}
                  >
                    {tr('Öffnen')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  aria-expanded={offen === instanz.id}
                  onClick={() => setOffen(offen === instanz.id ? null : instanz.id)}
                >
                  {tr('Bearbeiten')}
                </button>
              </div>
              {offen === instanz.id && (
                <InstanzBearbeiten
                  instanz={instanz}
                  neuLaden={laden}
                  hier={instanz.slug === stand.slug}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {neuAngelegt && (
        <div
          className="card stack"
          role="status"
          aria-live="polite"
          data-testid="instanz-neu-kennung"
        >
          <strong>{tr('„{name}“ ist angelegt.', { name: neuAngelegt.name })}</strong>
          <span>
            {tr('Ihre Kennung:')} <span className="mrk-kennung">{neuAngelegt.slug}</span>
          </span>
          <span className="prf-hint">
            {tr(
              'Unter dieser Adresse öffnet und installiert man genau diese Instanz – als eigene App mit eigenem Symbol. Einladungscodes erstellst du in der Instanz selbst (Öffnen → Verwaltung).',
            )}
          </span>
          <AdresseZeile slug={neuAngelegt.slug} adresse={neuAngelegt.adresse} />
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => wechseln(neuAngelegt.slug, '/verwaltung')}
            >
              {tr('Jetzt öffnen')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setNeuAngelegt(null)}>
              {tr('Schliessen')}
            </button>
          </div>
        </div>
      )}
      <form className="stack" onSubmit={(event) => void anlegen(event)}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>{tr('Neue Instanz')}</h3>
        <div className="field">
          <label htmlFor="instanz-neu-name">{tr('Name')}</label>
          <input
            id="instanz-neu-name"
            className="input"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="instanz-neu-slug">{tr('Kennung (für Adresse und App-Symbol)')}</label>
          <input
            id="instanz-neu-slug"
            className="input"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            pattern="[a-z0-9][a-z0-9\-]{0,38}[a-z0-9]"
            placeholder={tr('z. B. verein')}
            aria-describedby="instanz-neu-slug-hinweis"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
          />
          <p id="instanz-neu-slug-hinweis" className="prf-hint" style={{ margin: '4px 0 0' }}>
            {tr(
              'Kleine Buchstaben, Ziffern und Bindestriche. Sie steht später in Links (…?instanz={slug}) und lässt sich nicht mehr ändern.',
              { slug: slug || 'verein' },
            )}
          </p>
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !slug.trim() || !name.trim()}
        >
          {tr('Instanz anlegen')}
        </button>
      </form>
    </section>
  );
}

function InstanzBearbeiten({
  instanz,
  neuLaden,
  hier,
}: {
  instanz: InstanzVerwaltungDto;
  neuLaden: () => Promise<void>;
  /** Die Instanz, in der man gerade ist – löschen nur von einer anderen aus. */
  hier: boolean;
}) {
  const [loeschen, setLoeschen] = useState(false);
  const [name, setName] = useState(instanz.name);
  const [hosts, setHosts] = useState(instanz.hosts.join(', '));
  const [mitglieder, setMitglieder] = useState<InstanzMitgliedDto[] | null>(null);
  const [suche, setSuche] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let aus = false;
    void instanzApi
      .mitglieder(instanz.id)
      .then((liste) => {
        if (!aus) setMitglieder(liste);
      })
      .catch(() => {
        if (!aus) setMitglieder([]);
      });
    return () => {
      aus = true;
    };
  }, [instanz.id]);

  async function speichern(body: { name?: string; aktiv?: boolean; hosts?: string[] }) {
    setBusy(true);
    try {
      await instanzApi.aendern(instanz.id, body);
      toast(tr('Gespeichert'), 'success');
      await neuLaden();
    } catch (error) {
      toast(meldung(error, tr('Speichern hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rolle(mitglied: InstanzMitgliedDto, admin: boolean) {
    setBusy(true);
    try {
      await instanzApi.adminSetzen(instanz.id, mitglied.id, admin);
      setMitglieder(
        (liste) => liste?.map((m) => (m.id === mitglied.id ? { ...m, isAdmin: admin } : m)) ?? null,
      );
      toast(
        admin
          ? tr('{displayName} ist jetzt Admin von „{name}“', {
              displayName: mitglied.displayName,
              name: instanz.name,
            })
          : tr('{displayName} ist kein Admin mehr', { displayName: mitglied.displayName }),
        'success',
      );
      await neuLaden();
    } catch (error) {
      toast(meldung(error, tr('Das hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const gefiltert = (mitglieder ?? []).filter((m) =>
    `${m.displayName} ${m.username}`.toLowerCase().includes(suche.trim().toLowerCase()),
  );

  return (
    <div className="stack" style={{ gap: 10, paddingLeft: 12 }}>
      <div className="field">
        <label htmlFor={`instanz-name-${instanz.id}`}>{tr('Name')}</label>
        <div className="row" style={{ gap: 8 }}>
          <input
            id={`instanz-name-${instanz.id}`}
            className="input"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={busy || !name.trim() || name === instanz.name}
            onClick={() => void speichern({ name: name.trim() })}
          >
            {tr('Umbenennen')}
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`instanz-hosts-${instanz.id}`}>{tr('Eigene Subdomains (optional)')}</label>
        <div className="row" style={{ gap: 8 }}>
          <input
            id={`instanz-hosts-${instanz.id}`}
            className="input"
            placeholder={tr('verein.example.org')}
            value={hosts}
            onChange={(event) => setHosts(event.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void speichern({
                hosts: hosts
                  .split(',')
                  .map((h) => h.trim())
                  .filter(Boolean),
              })
            }
          >
            {tr('Speichern')}
          </button>
        </div>
        <p className="prf-hint" style={{ margin: '4px 0 0' }}>
          {tr(
            'Nur nötig, wenn die Instanz unter einer eigenen Adresse laufen soll (siehe DEPLOYMENT.md, Abschnitt „Instanzen“).',
          )}
        </p>
      </div>
      {instanz.id !== 1 && (
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => void speichern({ aktiv: !instanz.aktiv })}
        >
          {instanz.aktiv ? tr('Instanz abschalten') : tr('Instanz wieder einschalten')}
        </button>
      )}
      {instanz.id !== 1 && instanz.loeschen && (
        <div className="stack" style={{ gap: 6 }}>
          <p className="prf-hint" style={{ margin: 0 }} id={`instanz-loeschen-${instanz.id}`}>
            {!instanz.loeschen.darf && !instanz.aktiv && instanz.loeschen.tageOffen > 0
              ? instanz.loeschen.tageOffen === 1
                ? tr('{wert} (noch {tageOffen} Tag)', {
                    wert: instanz.loeschen.darf
                      ? instanz.loeschen.leer
                        ? tr('Diese Instanz ist leer und lässt sich sofort löschen.')
                        : tr('Seit mindestens 30 Tagen abgeschaltet – sie lässt sich löschen.')
                      : instanz.loeschen.grund,
                    tageOffen: instanz.loeschen.tageOffen,
                  })
                : tr('{wert} (noch {tageOffen} Tage)', {
                    wert: instanz.loeschen.darf
                      ? instanz.loeschen.leer
                        ? tr('Diese Instanz ist leer und lässt sich sofort löschen.')
                        : tr('Seit mindestens 30 Tagen abgeschaltet – sie lässt sich löschen.')
                      : instanz.loeschen.grund,
                    tageOffen: instanz.loeschen.tageOffen,
                  })
              : `${
                  instanz.loeschen.darf
                    ? instanz.loeschen.leer
                      ? tr('Diese Instanz ist leer und lässt sich sofort löschen.')
                      : tr('Seit mindestens 30 Tagen abgeschaltet – sie lässt sich löschen.')
                    : instanz.loeschen.grund
                }`}
          </p>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || !instanz.loeschen.darf || hier}
            aria-describedby={`instanz-loeschen-${instanz.id}`}
            onClick={() => setLoeschen(true)}
          >
            {tr('Instanz löschen …')}
          </button>
          {hier && instanz.loeschen.darf && (
            <p className="prf-hint" style={{ margin: 0 }}>
              {tr('Du bist gerade in dieser Instanz – lösche sie aus einer anderen heraus.')}
            </p>
          )}
        </div>
      )}
      {loeschen && (
        <LoeschenDialog
          instanz={instanz}
          onClose={() => setLoeschen(false)}
          fertig={async () => {
            setLoeschen(false);
            await neuLaden();
          }}
        />
      )}
      <h4 style={{ margin: 0 }}>{tr('Admins dieser Instanz')}</h4>
      <p className="prf-hint" style={{ margin: 0 }}>
        {tr(
          'Instanz-Admins verwalten Mitglieder, Einladungscodes, Marke, Meldungen und Bots – nur hier, ohne Speicher, Sicherung, Notfall-Codes und Sicherheitseinstellungen.',
        )}
      </p>
      <input
        className="input"
        aria-label={tr('Mitglied suchen')}
        placeholder={tr('Mitglied suchen …')}
        value={suche}
        onChange={(event) => setSuche(event.target.value)}
      />
      {mitglieder == null ? (
        <p className="prf-hint">{tr('Wird geladen …')}</p>
      ) : (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none', gap: 6 }}>
          {gefiltert.slice(0, 50).map((m) => (
            <li key={m.id} className="row" style={{ gap: 8, alignItems: 'center' }}>
              <span style={{ flex: 1 }}>
                {m.isAdmin
                  ? trx('{displayName} {username} · Admin', {
                      displayName: m.displayName,
                      username: <span className="prf-hint">@{m.username}</span>,
                    })
                  : trx('{displayName} {username}', {
                      displayName: m.displayName,
                      username: <span className="prf-hint">@{m.username}</span>,
                    })}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => void rolle(m, !m.isAdmin)}
              >
                {m.isAdmin ? tr('Admin entziehen') : tr('Zum Admin machen')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Zweimal bestätigen: erst lesen, was geschieht, und die Kennung eintippen,
 * dann noch einmal „Endgültig löschen“.
 */
function LoeschenDialog({
  instanz,
  onClose,
  fertig,
}: {
  instanz: InstanzVerwaltungDto;
  onClose: () => void;
  fertig: () => Promise<void>;
}) {
  const [pruefung, setPruefung] = useState<LoeschPruefung | null>(null);
  const [kennung, setKennung] = useState('');
  const [schritt, setSchritt] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const schliessen = useRef(onClose);
  schliessen.current = onClose;

  useEffect(() => {
    let aus = false;
    void instanzApi
      .loeschenPruefen(instanz.id)
      .then((p) => {
        if (!aus) setPruefung(p);
      })
      .catch((error: unknown) => {
        toast(meldung(error, tr('Prüfen hat nicht geklappt')), 'error');
        schliessen.current();
      });
    return () => {
      aus = true;
    };
  }, [instanz.id]);

  const passt = kennung.trim().toLowerCase() === instanz.slug;

  async function ausfuehren() {
    setBusy(true);
    try {
      const bericht = await instanzApi.loeschen(instanz.id, kennung.trim());
      toast(
        bericht.geparkt > 0
          ? tr(
              '„{name}“ ist gelöscht. {geparkt} Konto/Konten ohne andere Instanz bleiben bestehen.',
              { name: instanz.name, geparkt: bericht.geparkt },
            )
          : tr('„{name}“ ist gelöscht.', { name: instanz.name }),
        'success',
      );
      await fertig();
    } catch (error) {
      toast(meldung(error, tr('Löschen hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const inhalt = pruefung?.inhalt;
  return (
    <Sheet
      open
      onClose={onClose}
      title={tr('„{name}“ löschen', { name: instanz.name })}
      variant="modal"
    >
      {!pruefung ? (
        <p className="prf-hint">{tr('Wird geprüft …')}</p>
      ) : schritt === 1 ? (
        <div className="stack" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>{tr('Das wird endgültig gelöscht – es gibt kein Zurück:')}</p>
          <ul style={{ margin: 0, paddingLeft: '1.2em' }}>
            <li>
              {tr(
                'alle Chats und Nachrichten ({chats} Chats, {nachrichten} Nachrichten), Termine, Sammlungen und Dateien ({anhaenge}) – auch in der Auslagerung (Storage Box)',
                {
                  chats: inhalt?.chats ?? 0,
                  nachrichten: inhalt?.nachrichten ?? 0,
                  anhaenge: inhalt?.anhaenge ?? 0,
                },
              )}
            </li>
            <li>
              {tr('Mitgliedschaften, Einladungscodes, Anmeldungen und Push-Abos dieser Instanz')}
            </li>
            <li>{tr('wartende E-Mails, Marke und Symbole der Instanz')}</li>
          </ul>
          <p style={{ margin: 0 }}>
            {pruefung.nurHier > 0
              ? trx(
                  '<b>Konten bleiben bestehen.</b> {auchWoanders} Mitglied(er) gehören auch zu einer anderen Instanz und melden sich künftig dort an. {nurHier} Konto/Konten gehören nur hierher: Sie behalten Benutzername und Passwort und treten bei der nächsten Anmeldung mit einem Einladungscode einer anderen Instanz bei.',
                  {
                    b: (x) => <strong>{x}</strong>,
                    auchWoanders: pruefung.auchWoanders,
                    nurHier: pruefung.nurHier,
                  },
                )
              : trx(
                  '<b>Konten bleiben bestehen.</b> {auchWoanders} Mitglied(er) gehören auch zu einer anderen Instanz und melden sich künftig dort an. ',
                  { b: (x) => <strong>{x}</strong>, auchWoanders: pruefung.auchWoanders },
                )}
          </p>
          <div className="field">
            <label htmlFor="instanz-loeschen-kennung">
              {tr('Zur Bestätigung die Kennung „{slug}“ eintippen', { slug: instanz.slug })}
            </label>
            <input
              id="instanz-loeschen-kennung"
              className="input"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              value={kennung}
              onChange={(event) => setKennung(event.target.value)}
            />
          </div>
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {tr('Abbrechen')}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!passt || !pruefung.darf}
              onClick={() => setSchritt(2)}
            >
              {tr('Weiter')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }} role="alert">
          <p style={{ margin: 0 }}>
            {trx(
              'Wirklich {name} mit allem Inhalt löschen? Das lässt sich nicht rückgängig machen.',
              { name: <strong>„{instanz.name}“</strong> },
            )}
          </p>
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
              {tr('Abbrechen')}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => void ausfuehren()}
            >
              {busy ? tr('Löscht …') : tr('Endgültig löschen')}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
