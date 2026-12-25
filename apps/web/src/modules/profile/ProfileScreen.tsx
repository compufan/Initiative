import { useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { LIMITS } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { prepareImage, uploadBlob } from '../../lib/upload.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { connectionInfo, errorMessage, memberSince, patchMe } from './helpers.js';
import { ProfilFreigabeCard } from './ProfilFreigabeCard.js';
import { hilfeOeffnen } from '../hilfe/hilfeStore.js';
import { GeburtstagCard } from './GeburtstagCard.js';
import { GesichtFragenCard } from './GesichtFragenCard.js';
import { AbwesenheitCard } from './AbwesenheitCard.js';
import { BildEditor } from '../werkstaetten.js';
import { useAbmeldeWarnung } from '../../lib/e2e/abmeldeWarnung.js';
import { tr } from '../../lib/sprache.js';

type EditField = 'displayName' | 'bio' | null;

/** `/profil` – own account at a glance plus the entry points into the settings. */
export function ProfileScreen() {
  const navigate = useNavigate();
  const user = useSession((state) => state.user);
  const connection = useSession((state) => state.connection);
  const [editing, setEditing] = useState<EditField>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** Das noch unbearbeitete Foto, solange der Zuschnitt offen ist. */
  const [avatarRoh, setAvatarRoh] = useState<File | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const e2eWarnung = useAbmeldeWarnung();
  // Für den „Erneut versuchen"-Knopf im Leerzustand weiter unten.
  const [holt, setHolt] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!user) {
    return (
      <Screen title={tr('Profil')}>
        <EmptyState
          emoji="👤"
          title={tr('Profil noch nicht geladen')}
          description={tr(
            'Du bist angemeldet, aber dein Profil konnte nicht vom Server geholt werden. Prüfe deine Verbindung und versuche es noch einmal.',
          )}
          action={
            /*
                Der Knopf sagt, ob es geklappt hat.

                `refreshUser` verschluckt jeden Fehler („keep the cached
                user“), meldete also weder Erfolg noch Misserfolg, und der
                Knopf hatte keinen Wartezustand. Wer ihn ohne Netz drückte,
                sah denselben Bildschirm und dachte, der Knopf sei tot.
            */
            <button
              type="button"
              className="btn btn-primary"
              disabled={holt}
              onClick={() => {
                setHolt(true);
                void useSession
                  .getState()
                  .refreshUser()
                  .then(() => {
                    // Klappt es, ersetzt das geladene Profil diesen ganzen
                    // Bildschirm – dann sieht die Meldung niemand mehr.
                    if (!useSession.getState().user) {
                      toast(tr('Das Profil kam nicht durch. Prüfe deine Verbindung.'), 'error');
                    }
                  })
                  .finally(() => setHolt(false));
              }}
            >
              {holt ? tr('Wird geholt …') : tr('Erneut versuchen')}
            </button>
          }
        />
      </Screen>
    );
  }

  const status = connectionInfo(connection);
  const since = memberSince(user.createdAt);

  function startEdit(field: Exclude<EditField, null>) {
    setDraft(field === 'displayName' ? (user?.displayName ?? '') : (user?.bio ?? ''));
    setEditing(field);
  }

  async function saveEdit() {
    if (!editing || !user) return;
    const value = draft.trim();
    if (editing === 'displayName' && value.length === 0) {
      toast(tr('Der Anzeigename darf nicht leer sein'), 'error');
      return;
    }
    const unchanged =
      editing === 'displayName' ? value === user.displayName : value === (user.bio ?? '');
    if (unchanged) {
      setEditing(null);
      return;
    }
    setBusy(true);
    try {
      await patchMe(
        editing === 'displayName'
          ? { displayName: value }
          : { bio: value.length > 0 ? value : null },
      );
      setEditing(null);
      toast(
        editing === 'displayName' ? tr('Name gespeichert') : tr('Über mich gespeichert'),
        'success',
      );
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Ein Foto auswählen – und es SELBST zuschneiden dürfen.
   *
   * Vorher ging die Datei unbesehen hoch, und den Rest erledigte
   * `object-fit: cover`: Die Anzeige schnitt mittig zu, ohne zu fragen. Bei
   * einem Hochkantfoto ist die Mitte selten das Gesicht – man bekam einen
   * Bauchnabel als Profilbild und keine Möglichkeit, das zu ändern.
   *
   * Jetzt öffnet sich der Editor mit fest eingerastetem Quadrat. Was
   * hochgeht, hat der Mensch bestimmt.
   */
  function pickAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      toast(tr('Bitte wähle ein Foto aus'), 'error');
      return;
    }
    setAvatarRoh(file);
  }

  async function avatarFertig(fertig: Blob, name: string) {
    setAvatarRoh(null);
    setUploading(true);
    try {
      const prepared = await prepareImage(new File([fertig], name, { type: fertig.type }), 640);
      const attachment = await uploadBlob({
        kind: 'image',
        mime: prepared.mime,
        fileName: name || 'profilbild',
        blob: prepared.blob,
        width: prepared.width,
        height: prepared.height,
        previewDataUrl: prepared.previewDataUrl,
      });
      await patchMe({ avatarAttachmentId: attachment.id });
      toast(tr('Profilbild aktualisiert'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Profilbild konnte nicht gespeichert werden')), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function removeAvatar() {
    setUploading(true);
    try {
      await patchMe({ avatarAttachmentId: null });
      toast(tr('Profilbild entfernt'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Profilbild konnte nicht entfernt werden')), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await useSession.getState().logout();
    } catch (error) {
      toast(errorMessage(error, tr('Abmelden fehlgeschlagen')), 'error');
      setBusy(false);
      setConfirmLogout(false);
    }
  }

  return (
    <Screen
      title={tr('Profil')}
      actions={
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Einstellungen')}
          data-tipp={tr('Einstellungen')}
          onClick={() => navigate('/profil/einstellungen')}
        >
          ⚙️
        </button>
      }
    >
      <GesichtFragenCard />
      <section className="card prf-hero">
        <button
          type="button"
          className="prf-avatar-btn"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          data-tipp={tr('Foto auswählen und den Ausschnitt selbst festlegen')}
        >
          {/* Das Bild selbst ist hier Schmuck – der Knopf heisst, was er tut. */}
          <span aria-hidden="true">
            <Avatar name={user.displayName} id={user.id} url={user.avatarUrl} size={104} />
          </span>
          <span className="visually-hidden">{tr('Profilbild ändern')}</span>
          <span className="prf-avatar-badge" aria-hidden="true">
            {uploading ? '…' : '📷'}
          </span>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="prf-file-input"
          onChange={pickAvatar}
        />
        {avatarRoh && (
          <BildEditor
            quelle={avatarRoh}
            name={avatarRoh.name}
            startVerhaeltnis={1}
            zielName={tr('Als Profilbild')}
            onClose={() => setAvatarRoh(null)}
            onFertig={avatarFertig}
          />
        )}
        {uploading ? (
          <Spinner label={tr('Profilbild wird hochgeladen …')} />
        ) : user.avatarUrl ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void removeAvatar()}
            data-tipp={tr('Zurück zu den Initialen in deiner Farbe')}
          >
            {tr('Profilbild entfernen')}
          </button>
        ) : (
          <span className="prf-hint">{tr('Tippe auf das Bild, um ein Foto auszuwählen.')}</span>
        )}
        {editing === 'displayName' ? (
          <div className="stack prf-edit">
            <label className="prf-field-label" htmlFor="prf-display-name">
              {tr('Anzeigename')}
            </label>
            <input
              id="prf-display-name"
              className="input"
              value={draft}
              autoFocus
              maxLength={LIMITS.displayNameMax}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void saveEdit();
                if (event.key === 'Escape') setEditing(null);
              }}
            />
            <div className="prf-edit-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                {tr('Abbrechen')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void saveEdit()}
              >
                {tr('Speichern')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="prf-name-btn"
            onClick={() => startEdit('displayName')}
            data-tipp={tr('Anzeigenamen ändern')}
          >
            <span className="prf-name">{user.displayName}</span>
            <span className="visually-hidden"> {tr('– Anzeigenamen ändern')}</span>
            <span className="prf-pencil" aria-hidden="true">
              ✏️
            </span>
          </button>
        )}
        <span className="prf-handle">@{user.username}</span>
        {since && <span className="prf-meta">{since}</span>}
      </section>
      <section className="card stack">
        <h2 className="prf-block-title">{tr('Über mich')}</h2>
        {editing === 'bio' ? (
          <div className="stack">
            <textarea
              className="textarea"
              value={draft}
              autoFocus
              maxLength={LIMITS.bioMax}
              placeholder={tr('Ein, zwei Sätze über dich.')}
              aria-label={tr('Über mich')}
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="row row-between">
              <span className="prf-counter">
                {draft.length}/{LIMITS.bioMax}
              </span>
              <div className="prf-edit-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => setEditing(null)}
                >
                  {tr('Abbrechen')}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void saveEdit()}
                >
                  {tr('Speichern')}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button type="button" className="prf-bio-btn" onClick={() => startEdit('bio')}>
            <span className={user.bio ? 'prf-bio' : 'prf-bio prf-bio-empty'}>
              {user.bio ?? tr('Erzähl den anderen kurz, wer du bist. Tippen zum Schreiben.')}
            </span>
            <span className="prf-pencil" aria-hidden="true">
              ✏️
            </span>
          </button>
        )}
      </section>
      <GeburtstagCard />
      <AbwesenheitCard />
      <ProfilFreigabeCard />
      <section className="card prf-connection" aria-label={tr('Verbindungsstatus')}>
        <span className={`prf-dot is-${status.tone}`} aria-hidden="true" />
        <span className="stack prf-connection-text">
          <strong>{status.label}</strong>
          <span className="prf-hint">{status.description}</span>
        </span>
      </section>
      <nav className="card prf-menu" aria-label={tr('Weitere Bereiche')}>
        <button
          type="button"
          className="list-row prf-menu-row"
          onClick={() => navigate('/profil/einstellungen')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            ⚙️
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Einstellungen')}</strong>
            <span className="prf-hint">{tr('Aussehen, Benachrichtigungen, Konto')}</span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        {/*
          Die eigene Adresse ändern war nur tief in den Einstellungen zu
          finden (Rückmeldung: „Man sollte die Mail direkt in der App ändern
          können“). Die Zeile führt direkt ins offene Formular.
        */}
        <button
          type="button"
          className="list-row prf-menu-row"
          onClick={() => navigate('/profil/einstellungen#email-aendern')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            ✉️
          </span>
          <span className="prf-menu-text">
            <strong>{tr('E-Mail-Adresse ändern')}</strong>
            <span className="prf-hint">
              {user.emailNeu
                ? tr('{emailNeu} wartet auf Bestätigung', { emailNeu: user.emailNeu })
                : user.email
                  ? user.emailBestaetigt
                    ? `${user.email}`
                    : tr('{email} (noch nicht bestätigt)', { email: user.email })
                  : tr('Noch keine Adresse hinterlegt')}
            </span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        <button
          type="button"
          className="list-row prf-menu-row"
          onClick={() => navigate('/hilfe/bots')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            ❓
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Hilfe: Bots')}</strong>
            <span className="prf-hint">{tr('Anleitung: Bots einrichten, Bausteine, Rezepte')}</span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        <button
          type="button"
          className="list-row prf-menu-row"
          data-tipp={tr(
            'Etwas klappt nicht? Beschreibung, Bildschirmfoto und Gerätedaten gehen an die Admins',
          )}
          onClick={() => hilfeOeffnen('fehler')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            🐞
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Fehler melden')}</strong>
            <span className="prf-hint">{tr('Etwas klappt nicht? Sag den Admins Bescheid')}</span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        <button
          type="button"
          className="list-row prf-menu-row"
          onClick={() => navigate('/sticker')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            🌟
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Sticker-Pakete')}</strong>
            <span className="prf-hint">{tr('Eigene Sticker erstellen und Pakete verwalten')}</span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        <button
          type="button"
          className="list-row prf-menu-row"
          onClick={() => navigate('/profil/einstellungen#kalender')}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            📆
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Kalender abonnieren')}</strong>
            <span className="prf-hint">{tr('Termine in der Kalender-App deines Handys')}</span>
          </span>
          <span className="prf-chevron" aria-hidden="true">
            ›
          </span>
        </button>
        <button
          type="button"
          className="list-row prf-menu-row prf-menu-danger"
          onClick={() => setConfirmLogout(true)}
        >
          <span className="prf-menu-icon" aria-hidden="true">
            🚪
          </span>
          <span className="prf-menu-text">
            <strong>{tr('Abmelden')}</strong>
            <span className="prf-hint">{tr('Meldet dich auf diesem Gerät ab')}</span>
          </span>
        </button>
      </nav>
      <ConfirmDialog
        open={confirmLogout}
        title={tr('Abmelden?')}
        description={tr(
          'Die auf diesem Gerät gespeicherten Chats werden dabei gelöscht. Deine Nachrichten bleiben auf dem Server.{e2eWarnung}',
          { e2eWarnung },
        )}
        confirmLabel={tr('Abmelden')}
        danger
        busy={busy}
        onCancel={() => setConfirmLogout(false)}
        onConfirm={() => void logout()}
      />
    </Screen>
  );
}
