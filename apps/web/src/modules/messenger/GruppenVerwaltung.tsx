/**
 * Gruppenverwaltung und Persönliches je Chat – die Abschnitte der Chat-Info.
 *
 * Jeder Abschnitt schreibt über `verwaltung` (eigene API-Datei) und legt die
 * Antwort des Servers in den Speicher; die anderen Geräte und Mitglieder
 * bekommen ihre Fassung per Rundruf. Was jemand darf, zeigt `gruppenRechte.ts`
 * an – entschieden wird im Server.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BESCHREIBUNG_MAX,
  LANGSAM_STUFEN,
  LIMITS,
  MELDE_GRUENDE,
  type BeitrittsanfrageDto,
  type ConversationDto,
  type ConversationMemberDto,
  type EinladungslinkDto,
  type MeldeGrund,
  type NotifyLevel,
} from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { mitInstanz } from '../../lib/instanz.js';
import { prepareImage, uploadBlob } from '../../lib/upload.js';
import { verwaltung } from '../../lib/verwaltungApi.js';
import { useChat } from '../../state/chat.js';
import { hintergrundBeschreibung } from './chatHintergrund.js';
import { toast } from '../../state/ui.js';
import { Toggle } from '../profile/Toggle.js';
import { RundmailAbo } from './RundmailSheet.js';
import { istStumm, STUMM_VORGABEN, stummBis, stummText } from './chatliste.js';
import { darfInfoAendern, langsamText, mitgliedAktionen } from './gruppenRechte.js';
import { memberName, roleLabel } from './helpers.js';
import { geburtstagText, NamensZusatz } from './profilAnzeige.js';
import { AbwesendHinweis } from './AbwesendHinweis.js';
import { AmtMarken } from '../aemter/AmtMarken.js';
import { useAemter } from '../aemter/useAemter.js';
import { gebiet, tr } from '../../lib/sprache.js';

function fehlertext(fehler: unknown, ersatz: string): string {
  return fehler instanceof Error && fehler.message ? fehler.message : ersatz;
}

/** Ein PATCH auf den Chat, Antwort in den Speicher, Meldung an den Menschen. */
async function aendern(
  chat: ConversationDto,
  patch: Record<string, unknown>,
  erfolg: string | null,
  fehler: string,
): Promise<ConversationDto | null> {
  try {
    const neu = await verwaltung.gruppe.aendern(chat.id, patch);
    useChat.getState().upsertConversation(neu);
    if (erfolg) toast(erfolg, 'success');
    return neu;
  } catch (error) {
    toast(fehlertext(error, fehler), 'error');
    return null;
  }
}

/* ---------- Gruppeninfo: Name, Bild, Beschreibung ---------- */

export function GruppenInfo({ chat, myId }: { chat: ConversationDto; myId: string }) {
  const darf = darfInfoAendern(chat, myId);
  const [bearbeiten, setBearbeiten] = useState(false);
  const [titel, setTitel] = useState(chat.title ?? '');
  const [beschreibung, setBeschreibung] = useState(chat.description ?? '');
  const [busy, setBusy] = useState(false);
  const datei = useRef<HTMLInputElement>(null);
  const titelId = useId();
  const textId = useId();

  useEffect(() => {
    if (!bearbeiten) {
      setTitel(chat.title ?? '');
      setBeschreibung(chat.description ?? '');
    }
  }, [chat.title, chat.description, bearbeiten]);

  async function speichern() {
    const patch: Record<string, unknown> = {};
    if (titel.trim() && titel.trim() !== chat.title) patch.title = titel.trim();
    if (beschreibung.trim() !== (chat.description ?? '')) {
      patch.description = beschreibung.trim() || null;
    }
    if (Object.keys(patch).length === 0) {
      setBearbeiten(false);
      return;
    }
    setBusy(true);
    const neu = await aendern(
      chat,
      patch,
      tr('Gruppeninfo gespeichert'),
      tr('Speichern fehlgeschlagen'),
    );
    setBusy(false);
    if (neu) setBearbeiten(false);
  }

  async function bildGewaehlt(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      toast(tr('Bitte wähle ein Bild aus'), 'error');
      return;
    }
    setBusy(true);
    try {
      // Derselbe Weg wie beim Profilbild: verkleinern, hochladen, als eigene
      // Datei verknüpfen (der Server prüft, dass sie mir gehört).
      const bild = await prepareImage(file, 640);
      const anhang = await uploadBlob({
        kind: 'image',
        mime: bild.mime,
        fileName: file.name || 'gruppenbild',
        blob: bild.blob,
        width: bild.width,
        height: bild.height,
        previewDataUrl: bild.previewDataUrl,
      });
      await aendern(
        chat,
        { avatarAttachmentId: anhang.id },
        tr('Gruppenbild geändert'),
        tr('Bild fehlgeschlagen'),
      );
    } catch (error) {
      toast(fehlertext(error, tr('Bild konnte nicht hochgeladen werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (bearbeiten) {
    return (
      <form
        className="stack"
        aria-label={tr('Gruppeninfo bearbeiten')}
        onSubmit={(event) => {
          event.preventDefault();
          void speichern();
        }}
      >
        <div className="field">
          <label htmlFor={titelId}>{tr('Gruppenname')}</label>
          <input
            id={titelId}
            className="input"
            value={titel}
            maxLength={LIMITS.conversationTitleMax}
            required
            autoFocus
            onChange={(event) => setTitel(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={textId}>{tr('Beschreibung')}</label>
          <textarea
            id={textId}
            className="textarea"
            value={beschreibung}
            maxLength={BESCHREIBUNG_MAX}
            aria-describedby={`${textId}-zaehler`}
            placeholder={tr('Worum geht es in dieser Gruppe?')}
            onChange={(event) => setBeschreibung(event.target.value)}
          />
          <span id={`${textId}-zaehler`} className="faint" style={{ fontSize: '0.75rem' }}>
            {beschreibung.length} / {BESCHREIBUNG_MAX}
          </span>
        </div>
        <div className="row" style={{ gap: 'var(--space-2)' }}>
          <button type="button" className="btn" onClick={() => setBearbeiten(false)}>
            {tr('Abbrechen')}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            style={{ flex: 1 }}
            disabled={busy || !titel.trim()}
          >
            {tr('Speichern')}
          </button>
        </div>
      </form>
    );
  }

  return (
    <section className="stack" aria-label={tr('Gruppeninfo')}>
      {chat.description ? (
        <p className="gv-beschreibung">{chat.description}</p>
      ) : (
        darf && (
          <p className="muted" style={{ margin: 0, fontSize: '0.88rem' }}>
            {tr('Noch keine Beschreibung.')}
          </p>
        )
      )}
      {darf && (
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm" onClick={() => setBearbeiten(true)}>
            {tr('✏️ Name und Beschreibung')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => datei.current?.click()}
          >
            {tr('🖼️ Gruppenbild ändern')}
          </button>
          {chat.avatarUrl && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() =>
                void aendern(
                  chat,
                  { avatarAttachmentId: null },
                  tr('Gruppenbild entfernt'),
                  tr('Entfernen fehlgeschlagen'),
                )
              }
            >
              {tr('Bild entfernen')}
            </button>
          )}
          <input
            ref={datei}
            type="file"
            accept="image/*"
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => void bildGewaehlt(event)}
          />
        </div>
      )}
    </section>
  );
}

/* ---------- Mitteilungen je Chat ---------- */

const STUFEN: { wert: NotifyLevel; label: string; hinweis?: string }[] = [
  { wert: 'alle', label: tr('Alle') },
  {
    wert: 'erwaehnungen',
    label: tr('Nur @Erwähnungen'),
    hinweis: tr('Erwähnungen folgen – bis dahin bleibt es in diesem Chat still.'),
  },
  { wert: 'aus', label: tr('Aus') },
];

export function ChatMitteilungen({ chat }: { chat: ConversationDto }) {
  const [busy, setBusy] = useState(false);
  const stumm = istStumm(chat);
  const gruppenName = useId();

  async function tun(patch: Record<string, unknown>, erfolg: string) {
    setBusy(true);
    await aendern(chat, patch, erfolg, tr('Ändern fehlgeschlagen'));
    setBusy(false);
  }

  const stufe = STUFEN.find((eintrag) => eintrag.wert === chat.notifyLevel);

  return (
    <section className="stack" aria-labelledby={`${gruppenName}-titel`}>
      <span id={`${gruppenName}-titel`} className="msg-info-label">
        {tr('Mitteilungen')}
      </span>
      <div className="msg-chip-row" role="group" aria-label={tr('Stummschalten')}>
        {STUMM_VORGABEN.map((vorgabe) => (
          <button
            key={vorgabe.wert}
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() =>
              void tun({ mutedUntil: stummBis(vorgabe.wert) }, tr('Chat stummgeschaltet'))
            }
          >
            {vorgabe.wert === 'immer' ? tr('Immer') : vorgabe.label}
          </button>
        ))}
        <button
          type="button"
          className={`btn btn-sm ${stumm ? '' : 'btn-primary'}`}
          aria-pressed={!stumm}
          disabled={busy}
          onClick={() => void tun({ mutedUntil: null }, tr('Mitteilungen wieder an'))}
        >
          {tr('Nicht stumm')}
        </button>
      </div>
      {stumm && (
        <span className="muted" style={{ fontSize: '0.82rem' }}>
          {stummText(chat)}
        </span>
      )}
      <div className="msg-chip-row" role="radiogroup" aria-label={tr('Wann eine Mitteilung kommt')}>
        {STUFEN.map((eintrag) => (
          <button
            key={eintrag.wert}
            type="button"
            role="radio"
            aria-checked={chat.notifyLevel === eintrag.wert}
            className={`btn btn-sm ${chat.notifyLevel === eintrag.wert ? 'btn-primary' : ''}`}
            disabled={busy}
            onClick={() =>
              void tun(
                { notifyLevel: eintrag.wert },
                tr('Mitteilungen: {label}', { label: eintrag.label }),
              )
            }
          >
            {eintrag.label}
          </button>
        ))}
      </div>
      {stufe?.hinweis && (
        <span className="muted" style={{ fontSize: '0.82rem' }}>
          {stufe.hinweis}
        </span>
      )}
      <Toggle
        label={tr('Vorschau anzeigen')}
        description={tr(
          'Text der Nachricht in der Mitteilung – nur, wenn er auch in den Einstellungen an ist.',
        )}
        checked={chat.notifyPreview}
        busy={busy}
        onChange={(an) =>
          void tun(
            { notifyPreview: an },
            an ? tr('Vorschau an') : tr('Vorschau aus – nur „Neue Nachricht“'),
          )
        }
      />
      {chat.type === 'group' && <RundmailAbo conversationId={chat.id} />}
    </section>
  );
}

/* ---------- Hintergrund ---------- */

/**
 * Der Hintergrund in der Chat-Info: was gilt, und der Weg in dasselbe Blatt
 * wie aus dem Chat-Menü (`ChatHintergrundSheet`) – für alle im Chat.
 *
 * Das Blatt öffnet der Chat, nicht die Info: Der Fotoeditor liegt unter den
 * Blättern (`--ebene-werkstatt`), und die Info bliebe sonst über ihm stehen.
 */
export function HintergrundWahl({
  chat,
  onOeffnen,
}: {
  chat: ConversationDto;
  onOeffnen?: () => void;
}) {
  return (
    <section className="stack" aria-label={tr('Hintergrund')}>
      <span className="msg-info-label">{tr('Hintergrund (für alle im Chat)')}</span>
      <button type="button" className="list-row" onClick={onOeffnen} disabled={!onOeffnen}>
        <span aria-hidden="true">🖼️</span>
        <span>{hintergrundBeschreibung(chat)}</span>
        <span className="muted" style={{ marginLeft: 'auto' }}>
          {tr('Ändern …')}
        </span>
      </button>
    </section>
  );
}

/* ---------- Gruppenschalter ---------- */

export function GruppenSchalter({ chat }: { chat: ConversationDto }) {
  const [busy, setBusy] = useState(false);
  const langsamId = useId();
  async function setzen(teil: Record<string, unknown>) {
    setBusy(true);
    await aendern(
      chat,
      { settings: teil },
      tr('Gruppeneinstellung gespeichert'),
      tr('Ändern fehlgeschlagen'),
    );
    setBusy(false);
  }
  return (
    <section className="stack" aria-label={tr('Gruppeneinstellungen')}>
      <span className="msg-info-label">{tr('Gruppeneinstellungen')}</span>
      <Toggle
        label={tr('Nur Admins dürfen senden')}
        description={tr('Alle anderen lesen nur mit – für Ankündigungen.')}
        checked={chat.settings.nurAdminsSenden}
        busy={busy}
        onChange={(an) => void setzen({ nurAdminsSenden: an })}
      />
      <Toggle
        label={tr('Nur Admins dürfen die Gruppeninfo ändern')}
        description={tr('Name, Bild und Beschreibung.')}
        checked={chat.settings.nurAdminsInfo}
        busy={busy}
        onChange={(an) => void setzen({ nurAdminsInfo: an })}
      />
      <div className="field">
        <label htmlFor={langsamId}>{tr('Langsamer Modus')}</label>
        <select
          id={langsamId}
          className="select"
          value={chat.settings.langsamerModus}
          disabled={busy}
          aria-describedby={`${langsamId}-hinweis`}
          onChange={(event) => void setzen({ langsamerModus: Number(event.target.value) })}
        >
          {LANGSAM_STUFEN.map((sekunden) => (
            <option key={sekunden} value={sekunden}>
              {sekunden === 0
                ? tr('Aus')
                : tr('Eine Nachricht je {langsamText}', { langsamText: langsamText(sekunden) })}
            </option>
          ))}
        </select>
        <span id={`${langsamId}-hinweis`} className="faint" style={{ fontSize: '0.75rem' }}>
          {tr('Gilt je Mitglied; Admins sind ausgenommen.')}
        </span>
      </div>
    </section>
  );
}

/* ---------- Einladungslinks und Anfragen ---------- */

const GUELTIGKEITEN: { stunden: number | null; label: string }[] = [
  { stunden: 1, label: tr('1 Stunde') },
  { stunden: 24, label: tr('1 Tag') },
  { stunden: 24 * 7, label: tr('1 Woche') },
  { stunden: 24 * 30, label: tr('30 Tage') },
  { stunden: null, label: tr('Bis ich ihn zurückziehe') },
];

export function linkAdresse(token: string): string {
  // Mit Instanz: Den Code kennt nur die, in der er entstand.
  return mitInstanz(`${window.location.origin}/join/${token}`);
}

async function teilen(adresse: string, titel: string) {
  try {
    if (navigator.share) {
      await navigator.share({
        title: titel,
        text: tr('Tritt „{titel}“ bei', { titel }),
        url: adresse,
      });
      return;
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(adresse);
    toast(tr('Link kopiert'), 'success');
  } catch {
    toast(tr('Kopieren nicht möglich – markier den Link von Hand'), 'error');
  }
}

export function Einladungslinks({ chat, titel }: { chat: ConversationDto; titel: string }) {
  const [links, setLinks] = useState<EinladungslinkDto[] | null>(null);
  const [anfragen, setAnfragen] = useState<BeitrittsanfrageDto[]>([]);
  const [neuOffen, setNeuOffen] = useState(false);
  const [stunden, setStunden] = useState<number | null>(24 * 7);
  const [nutzungen, setNutzungen] = useState('');
  const [freigabe, setFreigabe] = useState(false);
  const [busy, setBusy] = useState(false);
  const gueltigId = useId();
  const nutzId = useId();

  async function laden() {
    try {
      const [l, a] = await Promise.all([
        verwaltung.links.liste(chat.id),
        verwaltung.links.anfragen(chat.id),
      ]);
      setLinks(l.items);
      setAnfragen(a.items);
    } catch {
      setLinks([]);
    }
  }

  useEffect(() => {
    void laden();
    // Neu laden, wenn sich die Mitglieder ändern (eine Anfrage wurde
    // anderswo entschieden, jemand ist beigetreten). `laden` selbst hängt nur
    // an `chat.id`.
  }, [chat.id, chat.members.length]);

  async function anlegen() {
    setBusy(true);
    try {
      const max = nutzungen.trim() ? Number(nutzungen) : null;
      const link = await verwaltung.links.anlegen(chat.id, {
        gueltigStunden: stunden,
        maxUses: max,
        freigabe,
      });
      setLinks((alt) => [link, ...(alt ?? [])]);
      setNeuOffen(false);
      toast(tr('Einladungslink erstellt'), 'success');
    } catch (error) {
      toast(fehlertext(error, tr('Link konnte nicht erstellt werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function zurueckziehen(link: EinladungslinkDto) {
    setBusy(true);
    try {
      await verwaltung.links.zurueckziehen(chat.id, link.id);
      setLinks((alt) => (alt ?? []).filter((eintrag) => eintrag.id !== link.id));
      toast(tr('Link zurückgezogen – er öffnet nichts mehr'), 'success');
    } catch (error) {
      toast(fehlertext(error, tr('Zurückziehen fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function entscheiden(anfrage: BeitrittsanfrageDto, annehmen: boolean) {
    setBusy(true);
    try {
      await verwaltung.links.entscheiden(chat.id, anfrage.id, annehmen);
      setAnfragen((alt) => alt.filter((eintrag) => eintrag.id !== anfrage.id));
      toast(
        annehmen
          ? tr('{displayName} ist dabei', { displayName: anfrage.user.displayName })
          : tr('Anfrage abgelehnt'),
        'success',
      );
    } catch (error) {
      toast(fehlertext(error, tr('Entscheiden fehlgeschlagen')), 'error');
      void laden();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack" aria-label={tr('Einladungslinks')}>
      {anfragen.length > 0 && (
        <div className="stack" aria-label={tr('Beitrittsanfragen')}>
          <span className="msg-info-label">
            {tr('Beitrittsanfragen ({anzahl})', { anzahl: anfragen.length })}
          </span>
          {anfragen.map((anfrage) => (
            <div key={anfrage.id} className="gv-zeile">
              <Avatar
                name={anfrage.user.displayName}
                id={anfrage.user.id}
                url={anfrage.user.avatarUrl}
                size={36}
              />
              <span className="truncate" style={{ flex: 1 }}>
                {anfrage.user.displayName}
                <span className="faint" style={{ display: 'block', fontSize: '0.75rem' }}>
                  @{anfrage.user.username}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                aria-label={tr('Anfrage von {displayName} ablehnen', {
                  displayName: anfrage.user.displayName,
                })}
                onClick={() => void entscheiden(anfrage, false)}
              >
                {tr('Ablehnen')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                aria-label={tr('{displayName} aufnehmen', {
                  displayName: anfrage.user.displayName,
                })}
                onClick={() => void entscheiden(anfrage, true)}
              >
                {tr('Aufnehmen')}
              </button>
            </div>
          ))}
        </div>
      )}
      <span className="msg-info-label">{tr('Einladungslinks')}</span>
      {links === null && <span className="muted">{tr('Wird geladen …')}</span>}
      {links?.length === 0 && !neuOffen && (
        <span className="muted" style={{ fontSize: '0.85rem' }}>
          {tr(
            'Mit einem Link kann jemand beitreten, ohne dass du ihn einzeln hinzufügst. Vor dem Beitritt sieht man nur Name, Bild und Mitgliederzahl.',
          )}
        </span>
      )}
      {links?.map((link) => (
        <div key={link.id} className="gv-link">
          <code>{linkAdresse(link.token)}</code>
          <span className="faint" style={{ fontSize: '0.78rem' }}>{`${
            link.expiresAt
              ? tr('gilt bis {expiresAt}', {
                  expiresAt: new Date(link.expiresAt).toLocaleString(gebiet(), {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  }),
                })
              : tr('gilt bis zum Zurückziehen')
          } · ${link.maxUses ? tr('{uses} von {maxUses} genutzt', { uses: link.uses, maxUses: link.maxUses }) : tr('{uses}× genutzt', { uses: link.uses })}${link.freigabe ? tr(' · nur nach Freigabe') : ''}`}</span>
          <div className="row" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => void teilen(linkAdresse(link.token), titel)}
            >
              {tr('Teilen')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => void zurueckziehen(link)}
            >
              {tr('Zurückziehen')}
            </button>
          </div>
        </div>
      ))}
      {neuOffen ? (
        <form
          className="stack gv-link"
          aria-label={tr('Neuer Einladungslink')}
          onSubmit={(event) => {
            event.preventDefault();
            void anlegen();
          }}
        >
          <div className="field">
            <label htmlFor={gueltigId}>{tr('Gültig')}</label>
            <select
              id={gueltigId}
              className="select"
              value={stunden ?? ''}
              onChange={(event) =>
                setStunden(event.target.value === '' ? null : Number(event.target.value))
              }
            >
              {GUELTIGKEITEN.map((eintrag) => (
                <option key={eintrag.label} value={eintrag.stunden ?? ''}>
                  {eintrag.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={nutzId}>{tr('Höchstens so oft nutzbar (leer: unbegrenzt)')}</label>
            <input
              id={nutzId}
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              value={nutzungen}
              onChange={(event) => setNutzungen(event.target.value)}
            />
          </div>
          <Toggle
            label={tr('Beitritt nur nach Freigabe')}
            description={tr('Wer den Link öffnet, stellt eine Anfrage; ein Admin nimmt auf.')}
            checked={freigabe}
            onChange={setFreigabe}
          />
          <div className="row" style={{ gap: 'var(--space-2)' }}>
            <button type="button" className="btn" onClick={() => setNeuOffen(false)}>
              {tr('Abbrechen')}
            </button>
            <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={busy}>
              {tr('Link erstellen')}
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn-block" onClick={() => setNeuOffen(true)}>
          {tr('🔗 Einladungslink erstellen')}
        </button>
      )}
    </section>
  );
}

/* ---------- Ein Mitglied: Profil, Namen im Chat, Rolle, entfernen, melden, blockieren ---------- */

export function MitgliedSheet({
  chat,
  mitglied,
  myId,
  gesperrt,
  onSperreGeaendert,
  onClose,
}: {
  chat: ConversationDto;
  mitglied: ConversationMemberDto;
  myId: string;
  gesperrt: boolean;
  onSperreGeaendert: (gesperrt: boolean) => void;
  onClose: () => void;
}) {
  const darf = mitgliedAktionen(chat, myId, mitglied.userId);
  const [busy, setBusy] = useState(false);
  const [spitzname, setSpitzname] = useState(mitglied.nickname ?? '');
  const [beiname, setBeiname] = useState(mitglied.beiname ?? '');
  const [titel, setTitel] = useState(mitglied.titel ?? '');
  const [namenOffen, setNamenOffen] = useState(false);
  const [frage, setFrage] = useState<'entfernen' | 'besitz' | null>(null);
  const [melden, setMelden] = useState(false);
  const spitzId = useId();
  const beinameId = useId();
  const titelId = useId();
  const name = memberName(mitglied);
  const fremd = mitglied.userId !== myId;
  const navigate = useNavigate();
  const profil = mitglied.user;
  const darfNamen = darf.spitzname || darf.beiname || darf.titel;
  // Ämter in diesem Chat (Kassenwart …) als Abzeichen unter dem Namen.
  const { jePerson: aemterJe } = useAemter(chat.id, chat.type === 'group');

  /** Nur Felder, die ich ändern darf und die sich geändert haben. */
  function namenPatch(): Record<string, string | null> {
    const patch: Record<string, string | null> = {};
    const neu = (wert: string) => wert.trim() || null;
    if (darf.spitzname && neu(spitzname) !== (mitglied.nickname ?? null)) {
      patch.nickname = neu(spitzname);
    }
    if (darf.beiname && neu(beiname) !== (mitglied.beiname ?? null)) {
      patch.beiname = neu(beiname);
    }
    if (darf.titel && neu(titel) !== (mitglied.titel ?? null)) patch.titel = neu(titel);
    return patch;
  }

  async function schreiben() {
    if (chat.type === 'direct') {
      onClose();
      navigate(`/chats/${chat.id}`);
      return;
    }
    setBusy(true);
    try {
      const neu = await api.conversations.create({ type: 'direct', memberIds: [mitglied.userId] });
      useChat.getState().upsertConversation(neu);
      onClose();
      navigate(`/chats/${neu.id}`);
    } catch (error) {
      toast(fehlertext(error, tr('Chat konnte nicht gestartet werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rolle(patch: Record<string, unknown>, erfolg: string) {
    setBusy(true);
    try {
      const neu = await verwaltung.gruppe.mitglied(chat.id, mitglied.userId, patch);
      useChat.getState().upsertConversation(neu);
      toast(erfolg, 'success');
      onClose();
    } catch (error) {
      toast(fehlertext(error, tr('Ändern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function entfernen() {
    setBusy(true);
    try {
      await verwaltung.gruppe.entfernen(chat.id, mitglied.userId);
      toast(tr('{name} entfernt', { name }), 'success');
      onClose();
    } catch (error) {
      toast(fehlertext(error, tr('Entfernen fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function sperreUmschalten() {
    setBusy(true);
    try {
      if (gesperrt) await verwaltung.sperren.freigeben(mitglied.userId);
      else await verwaltung.sperren.blockieren(mitglied.userId);
      onSperreGeaendert(!gesperrt);
      toast(
        gesperrt ? tr('{name} freigegeben', { name }) : tr('{name} blockiert', { name }),
        'success',
      );
    } catch (error) {
      toast(fehlertext(error, tr('Das hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (melden) {
    return (
      <MeldenSheet
        ziel={{ userId: mitglied.userId, name }}
        onClose={() => {
          setMelden(false);
          onClose();
        }}
      />
    );
  }

  return (
    <Sheet open onClose={onClose} title={fremd ? tr('Profil') : tr('Dein Profil')}>
      <div className="stack chat-aktionen" data-testid="profil-sheet">
        <div className="profil-kopf">
          <Avatar name={name} id={mitglied.userId} url={profil.avatarUrl} size={88} />
          <strong className="profil-name">
            {name}
            <NamensZusatz mitglied={mitglied} />
          </strong>
          <span className="muted" style={{ fontSize: '0.82rem' }}>
            {name !== profil.displayName ? `${profil.displayName} · ` : ''}@{profil.username}
            {chat.type === 'group' ? ` · ${roleLabel(mitglied.role)}` : ''}
          </span>
          <AmtMarken aemter={aemterJe.get(mitglied.userId)} zeile />
          <AbwesendHinweis user={profil} />
        </div>
        {(profil.spitzname || profil.bio || profil.geburtstag) && (
          <dl className="profil-angaben">
            {profil.spitzname && (
              <>
                <dt>{tr('Spitzname')}</dt>
                <dd>{profil.spitzname}</dd>
              </>
            )}
            {profil.bio && (
              <>
                <dt>{tr('Über mich')}</dt>
                <dd>{profil.bio}</dd>
              </>
            )}
            {profil.geburtstag && (
              <>
                <dt>{tr('Geburtstag')}</dt>
                <dd data-testid="profil-geburtstag">🎂 {geburtstagText(profil.geburtstag)}</dd>
              </>
            )}
          </dl>
        )}
        {fremd && !frage && (
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={busy}
            onClick={() => void schreiben()}
          >
            {tr('💬 Nachricht schreiben')}
          </button>
        )}
        {frage ? (
          <>
            <p style={{ margin: 0 }}>
              {frage === 'entfernen'
                ? tr('{name} aus der Gruppe entfernen?', { name })
                : tr('Die Gruppe an {name} übergeben? Du bleibst Admin, {name} wird Besitzer.', {
                    name,
                  })}
            </p>
            <div className="row" style={{ gap: 'var(--space-2)' }}>
              <button type="button" className="btn" onClick={() => setFrage(null)}>
                {tr('Abbrechen')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                style={{ flex: 1 }}
                disabled={busy}
                autoFocus
                onClick={() =>
                  void (frage === 'entfernen'
                    ? entfernen()
                    : rolle({ role: 'owner' }, tr('{name} ist jetzt Besitzer', { name })))
                }
              >
                {frage === 'entfernen' ? tr('Entfernen') : tr('Übergeben')}
              </button>
            </div>
          </>
        ) : (
          <>
            {darfNamen && !namenOffen && (
              <button type="button" className="btn btn-block" onClick={() => setNamenOffen(true)}>
                {tr('✏️ Im Chat: Spitzname, Beiname, Titel ändern')}
              </button>
            )}
            {darfNamen && namenOffen && (
              <form
                className="stack"
                style={{ gap: 'var(--space-2)' }}
                onSubmit={(event) => {
                  event.preventDefault();
                  const patch = namenPatch();
                  if (Object.keys(patch).length === 0) {
                    setNamenOffen(false);
                    return;
                  }
                  void rolle(patch, tr('Gespeichert'));
                }}
              >
                {darf.spitzname && (
                  <div className="field">
                    <label htmlFor={spitzId}>{tr('Spitzname in diesem Chat')}</label>
                    <input
                      id={spitzId}
                      className="input"
                      value={spitzname}
                      maxLength={LIMITS.kurznameMax}
                      placeholder={profil.displayName}
                      onChange={(event) => setSpitzname(event.target.value)}
                    />
                  </div>
                )}
                {darf.beiname && (
                  <div className="field">
                    <label htmlFor={beinameId}>{tr('Beiname (z. B. „die Schnelle“)')}</label>
                    <input
                      id={beinameId}
                      className="input"
                      value={beiname}
                      maxLength={LIMITS.kurznameMax}
                      onChange={(event) => setBeiname(event.target.value)}
                    />
                  </div>
                )}
                {darf.titel && (
                  <div className="field">
                    <label htmlFor={titelId}>{tr('Titel (Abzeichen am Namen)')}</label>
                    <input
                      id={titelId}
                      className="input"
                      value={titel}
                      maxLength={LIMITS.kurznameMax}
                      placeholder={tr('z. B. Kassenwart')}
                      onChange={(event) => setTitel(event.target.value)}
                    />
                  </div>
                )}
                <span className="muted" style={{ fontSize: '0.8rem' }}>
                  {tr('Gilt nur in diesem Chat. Leer lassen entfernt den Eintrag.')}
                </span>
                <div className="row" style={{ gap: 'var(--space-2)' }}>
                  <button type="button" className="btn" onClick={() => setNamenOffen(false)}>
                    {tr('Abbrechen')}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    disabled={busy}
                  >
                    {tr('Speichern')}
                  </button>
                </div>
              </form>
            )}
            {darf.zumAdmin && (
              <button
                type="button"
                className="btn btn-block"
                disabled={busy}
                onClick={() =>
                  void rolle({ role: 'admin' }, tr('{name} ist jetzt Admin', { name }))
                }
              >
                {tr('⭐ Zum Admin machen')}
              </button>
            )}
            {darf.adminEntziehen && (
              <button
                type="button"
                className="btn btn-block"
                disabled={busy}
                onClick={() =>
                  void rolle({ role: 'member' }, tr('{name} ist kein Admin mehr', { name }))
                }
              >
                {tr('Admin entziehen')}
              </button>
            )}
            {darf.besitzUebergeben && (
              <button
                type="button"
                className="btn btn-block"
                disabled={busy}
                onClick={() => setFrage('besitz')}
              >
                {tr('👑 Besitz übergeben')}
              </button>
            )}
            {darf.entfernen && (
              <button
                type="button"
                className="btn btn-block btn-danger"
                disabled={busy}
                onClick={() => setFrage('entfernen')}
              >
                {tr('Aus der Gruppe entfernen')}
              </button>
            )}
            {fremd && (
              <>
                <button
                  type="button"
                  className="btn btn-block"
                  disabled={busy}
                  onClick={() => void sperreUmschalten()}
                >
                  {gesperrt ? tr('✅ Freigeben') : tr('⛔ Blockieren')}
                </button>
                <button type="button" className="btn btn-block" onClick={() => setMelden(true)}>
                  {tr('🚩 Melden')}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

/* ---------- Melden ---------- */

const GRUND_TEXT: Record<MeldeGrund, string> = {
  spam: tr('Spam oder Werbung'),
  belaestigung: tr('Belästigung oder Drohung'),
  unangemessen: tr('Unangemessene Inhalte'),
  gewalt: tr('Gewalt oder Gefahr'),
  sonstiges: tr('Etwas anderes'),
};

/**
 * Eine Person oder eine Nachricht melden. Die Verwaltung bekommt Grund,
 * Freitext und – bei einer Nachricht – deren Text, wie du ihn gerade siehst.
 */
export function MeldenSheet({
  ziel,
  onClose,
}: {
  ziel: { userId?: string; messageId?: string; name: string };
  onClose: () => void;
}) {
  const [grund, setGrund] = useState<MeldeGrund>('spam');
  const [freitext, setFreitext] = useState('');
  const [busy, setBusy] = useState(false);
  const textId = useId();

  async function senden() {
    setBusy(true);
    try {
      await verwaltung.sperren.melden({
        userId: ziel.userId,
        messageId: ziel.messageId,
        grund,
        freitext: freitext.trim() || undefined,
      });
      toast(tr('Danke – die Verwaltung sieht sich das an'), 'success');
      onClose();
    } catch (error) {
      toast(fehlertext(error, tr('Melden fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={ziel.messageId ? tr('Nachricht melden') : tr('{name} melden', { name: ziel.name })}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void senden();
        }}
      >
        <fieldset className="chat-aktionen-ordner">
          <legend className="msg-info-label">{tr('Grund')}</legend>
          {MELDE_GRUENDE.map((wert) => (
            <label key={wert} className="row" style={{ gap: 'var(--space-2)' }}>
              <input
                type="radio"
                name="meldegrund"
                value={wert}
                checked={grund === wert}
                onChange={() => setGrund(wert)}
              />
              <span>{GRUND_TEXT[wert]}</span>
            </label>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor={textId}>{tr('Was ist passiert? (freiwillig)')}</label>
          <textarea
            id={textId}
            className="textarea"
            maxLength={1000}
            value={freitext}
            onChange={(event) => setFreitext(event.target.value)}
          />
        </div>
        <p className="faint" style={{ margin: 0, fontSize: '0.78rem' }}>
          {tr('Die gemeldete Person erfährt nicht, wer gemeldet hat.')}
        </p>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {tr('Meldung senden')}
        </button>
      </form>
    </Sheet>
  );
}
