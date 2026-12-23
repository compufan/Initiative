import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api.js';
import { wechseln } from '../../lib/instanz.js';
import { toast } from '../../state/ui.js';
import {
  instanzApi,
  useInstanz,
  type InstanzMitgliedDto,
  type InstanzVerwaltungDto,
} from './stand.js';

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
                <span className="stack" style={{ gap: 0, flex: 1 }}>
                  <strong>
                    {instanz.name}
                    {instanz.aktiv ? '' : ' (abgeschaltet)'}
                  </strong>
                  <span className="prf-hint">
                    {instanz.slug} · {instanz.mitglieder} Mitglied(er) · {instanz.admins} Admin(s)
                    {instanz.hosts.length ? ` · ${instanz.hosts.join(', ')}` : ''}
                  </span>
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
              {offen === instanz.id && <InstanzBearbeiten instanz={instanz} neuLaden={laden} />}
            </li>
          ))}
        </ul>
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
}: {
  instanz: InstanzVerwaltungDto;
  neuLaden: () => Promise<void>;
}) {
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
