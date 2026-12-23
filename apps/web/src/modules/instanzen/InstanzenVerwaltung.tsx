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
        Kennung <span className="mrk-kennung">{slug}</span> · <span>{ziel}</span>
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={`Adresse von „${slug}“ kopieren`}
        onClick={() =>
          void copyText(ziel).then((ok) =>
            toast(ok ? 'Adresse kopiert' : 'Kopieren ging nicht', ok ? 'success' : 'error'),
          )
        }
      >
        Adresse kopieren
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
      toast(`„${neu.name}“ ist angelegt – du bist dort Admin`, 'success');
      setNeuAngelegt(neu);
      setSlug('');
      setName('');
      await laden();
    } catch (error) {
      toast(meldung(error, 'Anlegen hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="adm-instanzen-title" id="instanzen-verwaltung">
      <h2 className="prf-block-title" id="adm-instanzen-title">
        Instanzen
      </h2>
      <p className="prf-hint">
        Jede Instanz ist vollständig getrennt: eigene Chats, Sammlungen, Mitglieder,
        Einladungscodes, Marke, Push und E-Mails. Nur Admins mit dem Admin-Passwort sehen diese
        Liste.
      </p>

      {liste == null ? (
        <p className="prf-hint">Wird geladen …</p>
      ) : (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none', gap: 10 }}>
          {liste.map((instanz) => (
            <li key={instanz.id} className="stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 10, alignItems: 'center' }}>
                <span className="stack" style={{ gap: 2, flex: 1 }}>
                  <strong>
                    {instanz.name}
                    {instanz.aktiv ? '' : ' (abgeschaltet)'}
                  </strong>
                  <span className="prf-hint">
                    {instanz.mitglieder} Mitglied(er) · {instanz.admins} Admin(s)
                    {instanz.hosts.length ? ` · ${instanz.hosts.join(', ')}` : ''}
                  </span>
                  <AdresseZeile slug={instanz.slug} adresse={instanz.adresse} />
                </span>
                {instanz.slug !== stand.slug && instanz.aktiv && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => wechseln(instanz.slug)}
                  >
                    Öffnen
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  aria-expanded={offen === instanz.id}
                  onClick={() => setOffen(offen === instanz.id ? null : instanz.id)}
                >
                  Bearbeiten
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
          <strong>„{neuAngelegt.name}“ ist angelegt.</strong>
          <span>
            Ihre Kennung: <span className="mrk-kennung">{neuAngelegt.slug}</span>
          </span>
          <span className="prf-hint">
            Unter dieser Adresse öffnet und installiert man genau diese Instanz – als eigene App mit
            eigenem Symbol. Einladungscodes erstellst du in der Instanz selbst (Öffnen →
            Verwaltung).
          </span>
          <AdresseZeile slug={neuAngelegt.slug} adresse={neuAngelegt.adresse} />
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => wechseln(neuAngelegt.slug, '/verwaltung')}
            >
              Jetzt öffnen
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setNeuAngelegt(null)}>
              Schliessen
            </button>
          </div>
        </div>
      )}

      <form className="stack" onSubmit={(event) => void anlegen(event)}>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Neue Instanz</h3>
        <div className="field">
          <label htmlFor="instanz-neu-name">Name</label>
          <input
            id="instanz-neu-name"
            className="input"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="instanz-neu-slug">Kennung (für Adresse und App-Symbol)</label>
          <input
            id="instanz-neu-slug"
            className="input"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            pattern="[a-z0-9][a-z0-9\-]{0,38}[a-z0-9]"
            placeholder="z. B. verein"
            aria-describedby="instanz-neu-slug-hinweis"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
          />
          <p id="instanz-neu-slug-hinweis" className="prf-hint" style={{ margin: '4px 0 0' }}>
            Kleine Buchstaben, Ziffern und Bindestriche. Sie steht später in Links (…?instanz=
            {slug || 'verein'}) und lässt sich nicht mehr ändern.
          </p>
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !slug.trim() || !name.trim()}
        >
          Instanz anlegen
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
      toast('Gespeichert', 'success');
      await neuLaden();
    } catch (error) {
      toast(meldung(error, 'Speichern hat nicht geklappt'), 'error');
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
          ? `${mitglied.displayName} ist jetzt Admin von „${instanz.name}“`
          : `${mitglied.displayName} ist kein Admin mehr`,
        'success',
      );
      await neuLaden();
    } catch (error) {
      toast(meldung(error, 'Das hat nicht geklappt'), 'error');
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
        <label htmlFor={`instanz-name-${instanz.id}`}>Name</label>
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
            Umbenennen
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`instanz-hosts-${instanz.id}`}>Eigene Subdomains (optional)</label>
        <div className="row" style={{ gap: 8 }}>
          <input
            id={`instanz-hosts-${instanz.id}`}
            className="input"
            placeholder="verein.example.org"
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
            Speichern
          </button>
        </div>
        <p className="prf-hint" style={{ margin: '4px 0 0' }}>
          Nur nötig, wenn die Instanz unter einer eigenen Adresse laufen soll (siehe DEPLOYMENT.md,
          Abschnitt „Instanzen“).
        </p>
      </div>
      {instanz.id !== 1 && (
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => void speichern({ aktiv: !instanz.aktiv })}
        >
          {instanz.aktiv ? 'Instanz abschalten' : 'Instanz wieder einschalten'}
        </button>
      )}
      {instanz.id !== 1 && instanz.loeschen && (
        <div className="stack" style={{ gap: 6 }}>
          <p className="prf-hint" style={{ margin: 0 }} id={`instanz-loeschen-${instanz.id}`}>
            {instanz.loeschen.darf
              ? instanz.loeschen.leer
                ? 'Diese Instanz ist leer und lässt sich sofort löschen.'
                : 'Seit mindestens 30 Tagen abgeschaltet – sie lässt sich löschen.'
              : instanz.loeschen.grund}
            {!instanz.loeschen.darf && !instanz.aktiv && instanz.loeschen.tageOffen > 0
              ? ` (noch ${instanz.loeschen.tageOffen} ${instanz.loeschen.tageOffen === 1 ? 'Tag' : 'Tage'})`
              : ''}
          </p>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || !instanz.loeschen.darf || hier}
            aria-describedby={`instanz-loeschen-${instanz.id}`}
            onClick={() => setLoeschen(true)}
          >
            Instanz löschen …
          </button>
          {hier && instanz.loeschen.darf && (
            <p className="prf-hint" style={{ margin: 0 }}>
              Du bist gerade in dieser Instanz – lösche sie aus einer anderen heraus.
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

      <h4 style={{ margin: 0 }}>Admins dieser Instanz</h4>
      <p className="prf-hint" style={{ margin: 0 }}>
        Instanz-Admins verwalten Mitglieder, Einladungscodes, Marke, Meldungen und Bots – nur hier,
        ohne Speicher, Sicherung, Notfall-Codes und Sicherheitseinstellungen.
      </p>
      <input
        className="input"
        aria-label="Mitglied suchen"
        placeholder="Mitglied suchen …"
        value={suche}
        onChange={(event) => setSuche(event.target.value)}
      />
      {mitglieder == null ? (
        <p className="prf-hint">Wird geladen …</p>
      ) : (
        <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none', gap: 6 }}>
          {gefiltert.slice(0, 50).map((m) => (
            <li key={m.id} className="row" style={{ gap: 8, alignItems: 'center' }}>
              <span style={{ flex: 1 }}>
                {m.displayName} <span className="prf-hint">@{m.username}</span>
                {m.isAdmin ? ' · Admin' : ''}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => void rolle(m, !m.isAdmin)}
              >
                {m.isAdmin ? 'Admin entziehen' : 'Zum Admin machen'}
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
        toast(meldung(error, 'Prüfen hat nicht geklappt'), 'error');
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
        `„${instanz.name}“ ist gelöscht.${
          bericht.geparkt > 0
            ? ` ${bericht.geparkt} Konto/Konten ohne andere Instanz bleiben bestehen.`
            : ''
        }`,
        'success',
      );
      await fertig();
    } catch (error) {
      toast(meldung(error, 'Löschen hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const inhalt = pruefung?.inhalt;
  return (
    <Sheet open onClose={onClose} title={`„${instanz.name}“ löschen`} variant="modal">
      {!pruefung ? (
        <p className="prf-hint">Wird geprüft …</p>
      ) : schritt === 1 ? (
        <div className="stack" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>Das wird endgültig gelöscht – es gibt kein Zurück:</p>
          <ul style={{ margin: 0, paddingLeft: '1.2em' }}>
            <li>
              alle Chats und Nachrichten ({inhalt?.chats ?? 0} Chats, {inhalt?.nachrichten ?? 0}{' '}
              Nachrichten), Termine, Sammlungen und Dateien ({inhalt?.anhaenge ?? 0}) – auch in der
              Auslagerung (Storage Box)
            </li>
            <li>Mitgliedschaften, Einladungscodes, Anmeldungen und Push-Abos dieser Instanz</li>
            <li>wartende E-Mails, Marke und Symbole der Instanz</li>
          </ul>
          <p style={{ margin: 0 }}>
            <strong>Konten bleiben bestehen.</strong> {pruefung.auchWoanders} Mitglied(er) gehören
            auch zu einer anderen Instanz und melden sich künftig dort an.{' '}
            {pruefung.nurHier > 0
              ? `${pruefung.nurHier} Konto/Konten gehören nur hierher: Sie behalten Benutzername und Passwort und treten bei der nächsten Anmeldung mit einem Einladungscode einer anderen Instanz bei.`
              : ''}
          </p>
          <div className="field">
            <label htmlFor="instanz-loeschen-kennung">
              Zur Bestätigung die Kennung „{instanz.slug}“ eintippen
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
              Abbrechen
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!passt || !pruefung.darf}
              onClick={() => setSchritt(2)}
            >
              Weiter
            </button>
          </div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }} role="alert">
          <p style={{ margin: 0 }}>
            Wirklich <strong>„{instanz.name}“</strong> mit allem Inhalt löschen? Das lässt sich
            nicht rückgängig machen.
          </p>
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
              Abbrechen
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => void ausfuehren()}
            >
              {busy ? 'Löscht …' : 'Endgültig löschen'}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
