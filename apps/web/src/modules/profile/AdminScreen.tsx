import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { api, type AdminMemberDto, type InviteDto, type StorageCheck } from '../../lib/api.js';
import { useListenfilter } from '../../components/Listenfilter.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { Sheet } from '../../components/Sheet.js';
import { KaltablageCheck } from './KaltablageCheck.js';
import { AdminUebersicht } from './AdminUebersicht.js';
import { MeldungenVerwaltung } from './MeldungenVerwaltung.js';
import { FehlermeldungenVerwaltung } from '../hilfe/FehlermeldungenVerwaltung.js';
import { ZweiterFaktorAdmin } from './ZweiterFaktorAdmin.js';
import { InstanzMarkeCard } from '../instanzen/InstanzMarkeCard.js';
import { InstanzenVerwaltung } from '../instanzen/InstanzenVerwaltung.js';
import { SpieleFreigabeCard } from '../games/SpieleFreigabeCard.js';
import { TresorVerwaltungCard } from '../files/TresorVerwaltungCard.js';
import { InhaltssucheVerwaltungCard } from '../files/InhaltssucheVerwaltungCard.js';
import { errorMessage } from './helpers.js';

/**
 * Ein fester leerer Wert.
 *
 * `invites ?? []` erzeugte bei jedem Rendern ein neues Feld – und damit
 * rechneten die Memos im Filterhaken jedes Mal neu, obwohl sich nichts
 * geändert hat.
 */
const LEER: InviteDto[] = [];

type InviteZustand = 'zurueckgezogen' | 'abgelaufen' | 'aufgebraucht' | 'offen';

const ZUSTAND_TEXT: Record<InviteZustand, string> = {
  offen: 'offen',
  aufgebraucht: 'aufgebraucht',
  abgelaufen: 'abgelaufen',
  zurueckgezogen: 'zurückgezogen',
};

const ZUSTAND_REIHE: InviteZustand[] = ['offen', 'aufgebraucht', 'abgelaufen', 'zurueckgezogen'];

/**
 * Ein Code ist nur brauchbar, solange er weder zurückgezogen noch aufgebraucht
 * ist.
 *
 * `id` und `label` sind bewusst zweierlei: Das Label trägt bei einem offenen
 * Code die Restzahl („3 Einlösung(en) offen“). Als Filterwert benutzt, bekäme
 * die Leiste für jede Zahl einen eigenen Knopf.
 */
function inviteState(invite: InviteDto): { id: InviteZustand; label: string; usable: boolean } {
  if (invite.revokedAt) {
    return { id: 'zurueckgezogen', label: ZUSTAND_TEXT.zurueckgezogen, usable: false };
  }
  if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) {
    return { id: 'abgelaufen', label: ZUSTAND_TEXT.abgelaufen, usable: false };
  }
  if (invite.maxUses != null && invite.uses >= invite.maxUses) {
    return { id: 'aufgebraucht', label: ZUSTAND_TEXT.aufgebraucht, usable: false };
  }
  const left = invite.maxUses == null ? '∞' : `${invite.maxUses - invite.uses}`;
  return { id: 'offen', label: `${left} Einlösung(en) offen`, usable: true };
}

/** `/verwaltung` – Einladungscodes und Mitglieder. Nur für Admins erreichbar. */
export function AdminScreen() {
  const navigate = useNavigate();
  const myId = useSession((state) => state.user?.id ?? '');
  /**
   * Mit Instanzen: `false` für einen Instanz-Admin – dann bleibt das
   * Sicherheitskritische (Speicher, Notfall-Codes, Pflicht zum zweiten
   * Faktor, Instanzen) weg; der Server lehnt es ohnehin ab. Ohne Instanzen
   * `undefined`: alles wie bisher.
   */
  const [global, setGlobal] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    void api.admin
      .status()
      .then((status) => setGlobal(status.global))
      .catch(() => undefined);
  }, []);
  const sicherheit = global !== false;

  const [invites, setInvites] = useState<InviteDto[] | null>(null);
  // `invites` ist null, solange geladen wird – der Haken braucht ein Feld.
  const codeFilter = useListenfilter(invites ?? LEER, {
    suchePlatzhalter: 'Code oder Notiz suchen …',
    suchtext: (invite) => `${invite.code} ${invite.note ?? ''}`,
    facetten: [
      {
        key: 'zustand',
        label: 'Zustand',
        reihenfolge: ZUSTAND_REIHE,
        werte: (invite) => {
          const zustand = inviteState(invite);
          return [{ id: zustand.id, label: ZUSTAND_TEXT[zustand.id] }];
        },
      },
    ],
  });
  const [members, setMembers] = useState<AdminMemberDto[] | null>(null);
  const [note, setNote] = useState('');
  const [maxUses, setMaxUses] = useState('1');
  const [ablauf, setAblauf] = useState('');
  /** Notfall-Code: Häkchen „persönlich geprüft“ und Begründung sind Pflicht. */
  const [geprueft, setGeprueft] = useState(false);
  const [begruendung, setBegruendung] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<AdminMemberDto | null>(null);
  /** Passwort-Code: erst nachfragen, dann genau einmal zeigen. */
  const [codeFrage, setCodeFrage] = useState<AdminMemberDto | null>(null);
  const [neuerCode, setNeuerCode] = useState<{
    name: string;
    code: string;
    gueltigBis: string;
  } | null>(null);
  /** Der Einladungscode, dessen Rücknahme gerade zur Bestätigung steht. */
  const [ruecknahme, setRuecknahme] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageCheck | null>(null);
  const [checking, setChecking] = useState(false);

  async function load() {
    try {
      const [nextInvites, nextMembers] = await Promise.all([
        api.admin.invites(),
        api.admin.members(),
      ]);
      setInvites(nextInvites);
      setMembers(nextMembers);
    } catch (error) {
      toast(errorMessage(error, 'Verwaltung konnte nicht geladen werden'), 'error');
      navigate('/profil/einstellungen', { replace: true });
    }
  }

  useEffect(() => {
    void load();
    // Einmal beim Öffnen; danach aktualisiert jede Aktion selbst.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function createInvite() {
    setBusy(true);
    try {
      const parsed = Number.parseInt(maxUses, 10);
      const created = await api.admin.createInvite({
        note: note.trim() || undefined,
        maxUses: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
        // Ende des gewählten Tages in Ortszeit.
        expiresAt: ablauf ? new Date(`${ablauf}T23:59:59`).toISOString() : undefined,
      });
      setInvites((current) => [created, ...(current ?? [])]);
      setNote('');
      setAblauf('');
      toast('Code erstellt', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Code konnte nicht erstellt werden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast('Code kopiert', 'success');
    } catch {
      toast('Kopieren hat nicht geklappt – Code bitte abtippen', 'error');
    }
  }

  /*
   * Zurückziehen ist endgültig – deshalb Rückfrage und Sperre.
   *
   * Der Server kennt keinen Weg zurück (`where code = $1 and revoked_at is
   * null`, sonst 404), der Knopf war aber weder gesperrt noch abgesichert:
   * ein Tipp daneben, und ein Code, den vielleicht schon jemand bekommen hat,
   * ist tot. Bei „Entfernen“ am Mitglied fragt derselbe Bildschirm längst.
   */
  async function revoke(code: string) {
    setBusy(true);
    setRuecknahme(null);
    try {
      await api.admin.revokeInvite(code);
      setInvites(
        (current) =>
          current?.map((item) =>
            item.code === code ? { ...item, revokedAt: new Date().toISOString() } : item,
          ) ?? null,
      );
      toast('Code zurückgezogen', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Zurückziehen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(member: AdminMemberDto) {
    setBusy(true);
    try {
      await api.admin.removeMember(member.id);
      setMembers((current) => current?.filter((item) => item.id !== member.id) ?? null);
      toast(`${member.displayName} wurde entfernt`, 'success');
    } catch (error) {
      toast(errorMessage(error, 'Entfernen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function codeErzeugen(member: AdminMemberDto) {
    setBusy(true);
    try {
      const antwort = await api.admin.passwortCode(member.id, {
        identitaetGeprueft: geprueft,
        begruendung: begruendung.trim(),
      });
      setGeprueft(false);
      setBegruendung('');
      setNeuerCode({ name: member.displayName, ...antwort });
      setMembers(
        (current) =>
          current?.map((item) =>
            item.id === member.id ? { ...item, passwortCodeBis: antwort.gueltigBis } : item,
          ) ?? null,
      );
    } catch (error) {
      toast(errorMessage(error, 'Code konnte nicht erzeugt werden'), 'error');
    } finally {
      setBusy(false);
      setCodeFrage(null);
    }
  }

  async function codeZurueckziehen(member: AdminMemberDto) {
    setBusy(true);
    try {
      await api.admin.passwortCodeZurueckziehen(member.id);
      setMembers(
        (current) =>
          current?.map((item) =>
            item.id === member.id ? { ...item, passwortCodeBis: null } : item,
          ) ?? null,
      );
      toast('Code zurückgezogen', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Zurückziehen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runStorageCheck() {
    setChecking(true);
    try {
      setStorage(await api.admin.storageCheck());
    } catch (error) {
      toast(errorMessage(error, 'Prüfung fehlgeschlagen'), 'error');
    } finally {
      setChecking(false);
    }
  }

  return (
    <Screen title="Verwaltung" subtitle="Einladungen und Mitglieder" back="/profil/einstellungen">
      <AdminUebersicht />

      {global === true && <InstanzenVerwaltung />}
      {global !== undefined && <InstanzMarkeCard />}
      <SpieleFreigabeCard />
      <TresorVerwaltungCard />
      <InhaltssucheVerwaltungCard global={sicherheit} />

      {sicherheit && (
        <section className="card stack" aria-labelledby="adm-storage-title">
          <h2 className="prf-block-title" id="adm-storage-title">
            Speicher prüfen
          </h2>
          <p className="prf-hint">
            Testet vom Server aus, ob Fotos, Sprachnachrichten und Sticker im Objektspeicher landen
            können – Zugangsdaten, Bucket und die CORS-Regel, die der Browser zum Hochladen braucht.
          </p>
          <button
            type="button"
            className="btn"
            disabled={checking}
            onClick={() => void runStorageCheck()}
          >
            {checking ? 'Wird geprüft …' : 'Jetzt prüfen'}
          </button>

          {storage && (
            <div className="stack" style={{ gap: 10 }}>
              <div className={storage.steps.every((s) => s.ok) ? 'prf-note is-ok' : 'prf-note'}>
                <strong>{storage.verdict}</strong>
              </div>
              <p className="prf-hint" style={{ margin: 0 }}>
                Treiber: <code>{storage.driver}</code>
                {storage.bucket && (
                  <>
                    {' · '}Bucket: <code>{storage.bucket}</code>
                  </>
                )}
                <br />
                Erwarteter Browser-Origin: <code>{storage.browserOrigin}</code>
              </p>
              <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none', gap: 10 }}>
                {storage.steps.map((step) => (
                  <li key={step.name} className="stack" style={{ gap: 2 }}>
                    <strong>
                      {step.ok ? '✓' : '✗'} {step.name}
                    </strong>
                    <span className="prf-hint">{step.detail}</span>
                    {step.hint && (
                      <span className="prf-hint" style={{ fontWeight: 600 }}>
                        → {step.hint}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {sicherheit && <KaltablageCheck />}

      <section className="card stack" aria-labelledby="adm-invite-title">
        <h2 className="prf-block-title" id="adm-invite-title">
          Einladungscode erstellen
        </h2>
        <p className="prf-hint">
          Ein Code gilt für so viele Personen, wie du angibst. Gib ihn an die Eingeladenen weiter;
          jede registriert sich damit, mit ihrer E-Mail-Adresse und einem selbst gewählten Passwort,
          und verbraucht dabei eine Nutzung.
        </p>
        <div className="field">
          <label htmlFor="adm-note">Notiz (nur für dich)</label>
          <input
            id="adm-note"
            className="input"
            value={note}
            placeholder="z. B. für Chris"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="adm-max">Wie viele Personen?</label>
          <input
            id="adm-max"
            className="input"
            type="number"
            // Pflicht und begrenzt: Ein Code ohne Grenze öffnete den
            // geschlossenen Kreis für jeden, der ihn irgendwo aufschnappt.
            min="1"
            max="1000"
            required
            value={maxUses}
            onChange={(event) => setMaxUses(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="adm-ablauf">Gültig bis (freiwillig)</label>
          <input
            id="adm-ablauf"
            className="input"
            type="date"
            value={ablauf}
            onChange={(event) => setAblauf(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void createInvite()}
        >
          Code erstellen
        </button>
      </section>

      <section className="card stack" aria-labelledby="adm-codes-title">
        <h2 className="prf-block-title" id="adm-codes-title">
          Codes
        </h2>
        {invites == null ? (
          <Spinner label="Codes werden geladen …" />
        ) : invites.length === 0 ? (
          <EmptyState emoji="🎟️" title="Noch keine Codes" description="Erstelle oben den ersten." />
        ) : (
          <>
            {/* Codes haeufen sich und werden nie geloescht. Nach einem Jahr
                sucht man „den fuer Chris“ in einer Wand aus Zufallszeichen –
                dafuer gibt es die Notiz, und danach konnte man bisher nicht
                suchen. */}
            {invites.length > 3 && codeFilter.steuerung}
            <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {codeFilter.gefiltert.map((invite) => {
                const state = inviteState(invite);
                return (
                  <li key={invite.code} className="stack" style={{ gap: 6 }}>
                    {/* Der Code darf nie umbrechen – er wird abgetippt. */}
                    <code
                      style={{
                        fontSize: '1.05rem',
                        letterSpacing: '0.04em',
                        whiteSpace: 'nowrap',
                        opacity: state.usable ? 1 : 0.55,
                      }}
                    >
                      {invite.code}
                    </code>
                    <p className="prf-hint" style={{ margin: 0 }}>
                      {invite.note ? `${invite.note} · ` : ''}
                      {state.label}
                      {invite.maxUses != null &&
                        ` · ${invite.uses} von ${invite.maxUses} verbraucht`}
                      {invite.expiresAt &&
                        ` · gültig bis ${new Date(invite.expiresAt).toLocaleDateString('de-DE')}`}
                    </p>
                    {invite.eingeloestVon && invite.eingeloestVon.length > 0 && (
                      <p className="prf-hint" style={{ margin: 0 }}>
                        Eingelöst von: {invite.eingeloestVon.join(', ')}
                      </p>
                    )}
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => void copy(invite.code)}
                      >
                        Kopieren
                      </button>
                      {state.usable && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busy}
                          data-tipp="Der Code lässt sich danach nicht mehr einlösen – auch nicht von jemandem, der ihn schon hat"
                          onClick={() => setRuecknahme(invite.code)}
                        >
                          Zurückziehen
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {codeFilter.gefiltert.length === 0 && (
              <p className="prf-hint">
                Kein Code passt dazu.{' '}
                <button type="button" className="btn btn-sm" onClick={codeFilter.zuruecksetzen}>
                  Filter zurücksetzen
                </button>
              </p>
            )}
          </>
        )}
      </section>

      <MeldungenVerwaltung />
      <FehlermeldungenVerwaltung />

      {sicherheit && <ZweiterFaktorAdmin />}

      <section className="card stack" aria-labelledby="adm-members-title">
        <h2 className="prf-block-title" id="adm-members-title">
          Mitglieder
        </h2>
        {neuerCode && (
          <div className="card stack" role="status" aria-live="polite">
            <strong>Notfall-Code für {neuerCode.name}</strong>
            <code
              style={{ fontSize: '1.4rem', letterSpacing: '0.08em' }}
              data-testid="passwort-code"
            >
              {neuerCode.code}
            </code>
            <span className="prf-hint">
              Gib ihn persönlich weiter – er wird nur jetzt angezeigt. Gültig bis{' '}
              {new Date(neuerCode.gueltigBis).toLocaleString('de-DE')}. Eingelöst wird er auf dem
              Anmeldebildschirm unter „Passwort vergessen?“; danach sind alle Geräte des Kontos
              abgemeldet und ein zweiter Faktor (Authenticator-App) ist abgeschaltet.
            </span>
            <button type="button" className="btn" onClick={() => setNeuerCode(null)}>
              Fertig
            </button>
          </div>
        )}
        {members == null ? (
          <Spinner label="Mitglieder werden geladen …" />
        ) : (
          <ul className="stack" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {members.map((member) => (
              <li key={member.id} className="row" style={{ gap: 10, alignItems: 'center' }}>
                <span className="stack" style={{ gap: 0, flex: 1 }}>
                  <strong>{member.displayName}</strong>
                  <span className="prf-hint">
                    @{member.username}
                    {member.isAdmin ? ' · Admin' : ''}
                    {member.id === myId ? ' · du' : ''}
                    {member.emailStatus === 'bestaetigt'
                      ? ' · E-Mail bestätigt'
                      : member.emailStatus === 'offen'
                        ? ' · E-Mail unbestätigt'
                        : member.emailStatus === 'keine'
                          ? ' · keine E-Mail'
                          : ''}
                  </span>
                  {member.passwortCodeBis && (
                    <span className="prf-hint">
                      Passwort-Code offen bis{' '}
                      {new Date(member.passwortCodeBis).toLocaleString('de-DE')}
                    </span>
                  )}
                </span>
                {member.id !== myId &&
                  sicherheit &&
                  (member.passwortCodeBis ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      data-tipp="Der offene Passwort-Code lässt sich danach nicht mehr einlösen"
                      onClick={() => void codeZurueckziehen(member)}
                    >
                      Code zurückziehen
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      data-tipp="Nur im Notfall: Einmal-Code für ein Mitglied ohne Zugriff auf seine E-Mails – erst nach persönlicher Identitätsprüfung"
                      onClick={() => setCodeFrage(member)}
                    >
                      Notfall-Code
                    </button>
                  ))}
                {member.id !== myId && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy}
                    onClick={() => setConfirm(member)}
                  >
                    Entfernen
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={ruecknahme != null}
        title={`Code ${ruecknahme ?? ''} zurückziehen?`}
        description="Er lässt sich danach nicht mehr einlösen – auch nicht von jemandem, der ihn schon bekommen hat. Rückgängig geht das nicht."
        confirmLabel="Zurückziehen"
        danger
        busy={busy}
        onCancel={() => setRuecknahme(null)}
        onConfirm={() => ruecknahme && void revoke(ruecknahme)}
      />

      <Sheet
        open={codeFrage != null}
        onClose={() => setCodeFrage(null)}
        variant="modal"
        title={`Notfall-Code für ${codeFrage?.displayName ?? ''}`}
      >
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (codeFrage) void codeErzeugen(codeFrage);
          }}
        >
          <p className="prf-hint">
            <strong>Notfall – nur nach persönlicher Identitätsprüfung.</strong> Der reguläre Weg ist
            „Passwort vergessen?“ mit dem Link per E-Mail. Diesen Code nur, wenn das Mitglied keinen
            Zugriff mehr auf seine E-Mails hat und du persönlich geprüft hast, dass es wirklich
            diese Person ist – im Gespräch oder per Rückfrage über einen dir bekannten Kontakt. Wer
            den Code hat, übernimmt das Konto. Er gilt 24 Stunden; ein neuer ersetzt den alten. Beim
            Einlösen wird auch ein eingeschalteter zweiter Faktor (Authenticator-App) abgeschaltet.
            Der Vorgang wird mit deiner Begründung protokolliert, und die hinterlegte Adresse des
            Mitglieds bekommt eine Benachrichtigung (ohne den Code).
          </p>
          <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
            <input
              type="checkbox"
              required
              checked={geprueft}
              onChange={(event) => setGeprueft(event.target.checked)}
            />
            <span>Identität persönlich geprüft</span>
          </label>
          <div className="field">
            <label htmlFor="adm-begruendung">Begründung (wird protokolliert)</label>
            <textarea
              id="adm-begruendung"
              className="input"
              required
              minLength={10}
              maxLength={500}
              rows={3}
              placeholder="z. B. Im Training persönlich gesprochen, Handy mit Mail-Zugang verloren"
              value={begruendung}
              onChange={(event) => setBegruendung(event.target.value)}
            />
          </div>
          <div className="prf-dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => setCodeFrage(null)}
            >
              Abbrechen
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !geprueft || begruendung.trim().length < 10}
            >
              Code erzeugen
            </button>
          </div>
        </form>
      </Sheet>

      <ConfirmDialog
        open={confirm != null}
        title={`${confirm?.displayName ?? ''} entfernen?`}
        description="Das Konto und alle zugehörigen Nachrichten werden gelöscht. Das lässt sich nicht rückgängig machen."
        confirmLabel="Entfernen"
        danger
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm && void removeMember(confirm)}
      />
    </Screen>
  );
}
