/**
 * „Hintergrund ändern“ – aus dem Chat-Menü und aus der Chat-Info.
 *
 * Für alle im Chat (Server: `services::chat_hintergrund`): Standard, also das
 * Hintergrundbild aus der Verwaltung, eine der Vorlagen oder ein eigenes
 * Bild. Ein eigenes Bild geht durch denselben Editor wie jedes Foto vor dem
 * Senden – mit allen Werkzeugen, der Zuschnitt rastet auf Hochformat ein –,
 * dann in eine Vorschau mit Beispielblasen. Erst „Speichern“ lädt hoch;
 * „Abbrechen“ verwirft alles.
 *
 * Wer nicht ändern darf, sieht die Auswahl gesperrt und den Grund dazu. In
 * verschlüsselten Chats gehen nur Vorlagen: Ein eigenes Bild läge sonst
 * lesbar beim Server.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import {
  HINTERGRUENDE,
  HINTERGRUND_SCHLEIER_MAX,
  type AttachmentDto,
  type ConversationDto,
} from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { API_BASE, request } from '../../lib/api.js';
import { prepareImage, uploadBlob } from '../../lib/upload.js';
import { verwaltung } from '../../lib/verwaltungApi.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { AusSammlungSheet } from '../files/AusSammlungSheet.js';
import { mediaBytes } from '../media/helpers.js';
import { BildEditor } from '../werkstaetten.js';
import {
  HINTERGRUND_NAMEN,
  HOCHFORMAT,
  SCHLEIER_MIN,
  SCHLEIER_START,
  aktuelleWahl,
  bildStil,
  hintergrundPatch,
  schleier,
  type HintergrundWahl,
} from './chatHintergrund.js';
import { darfHintergrundAendern, istGruppe } from './gruppenRechte.js';
import { useChatE2e } from './VerschluesselungInfo.js';
import './chatHintergrund.css';
import { tr } from '../../lib/sprache.js';

/** Die Adresse des Servers ladbar machen (die API kann auf einem anderen Host liegen). */
export function hintergrundAdresse(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return url;
  return `${API_BASE}${url}`;
}

function fehlertext(fehler: unknown, ersatz: string): string {
  return fehler instanceof Error && fehler.message ? fehler.message : ersatz;
}

interface Vorschau {
  /** Neu zugeschnitten – oder `null`: das Bild, das der Chat schon hat. */
  blob: Blob | null;
  url: string;
  name: string;
  anhangId?: string;
}

type Schritt = 'wahl' | 'editor' | 'vorschau';

export function ChatHintergrundSheet({
  open,
  conversation,
  onClose,
}: {
  open: boolean;
  conversation: ConversationDto | null | undefined;
  onClose: () => void;
}) {
  const myId = useMyId();
  const e2e = useChatE2e(open ? conversation?.id : undefined);
  const datei = useRef<HTMLInputElement>(null);
  const schleierId = useId();
  const [schritt, setSchritt] = useState<Schritt>('wahl');
  const [roh, setRoh] = useState<{ blob: Blob; name: string } | null>(null);
  const [vorschau, setVorschau] = useState<Vorschau | null>(null);
  const [wert, setWert] = useState(SCHLEIER_START);
  const [busy, setBusy] = useState(false);
  const [sammlungOffen, setSammlungOffen] = useState(false);
  /** Der Editor meldet erst `onFertig`, dann `onClose` – das zweite ist dann kein Abbruch. */
  const weiter = useRef(false);

  // Die Blob-Adresse der Vorschau gehört diesem Blatt – beim Wechsel freigeben.
  useEffect(() => {
    const url = vorschau?.blob ? vorschau.url : null;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [vorschau]);

  if (!conversation) return null;
  const chat = conversation;
  const darf = darfHintergrundAendern(chat, myId);
  const verschluesselt = e2e?.an === true;
  const jetzt = aktuelleWahl(chat);

  function zuruecksetzen() {
    setSchritt('wahl');
    setRoh(null);
    setVorschau(null);
    setSammlungOffen(false);
    weiter.current = false;
  }

  function schliessen() {
    if (busy) return;
    zuruecksetzen();
    onClose();
  }

  async function setzen(wahl: HintergrundWahl): Promise<boolean> {
    setBusy(true);
    try {
      const neu = await verwaltung.gruppe.aendern(chat.id, hintergrundPatch(wahl));
      useChat.getState().upsertConversation(neu);
      return true;
    } catch (fehler) {
      toast(fehlertext(fehler, tr('Ändern fehlgeschlagen')), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function vorlageWaehlen(wahl: HintergrundWahl) {
    if (await setzen(wahl)) toast(tr('Hintergrund geändert – für alle im Chat'), 'success');
  }

  function bildGewaehlt(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      toast(tr('Bitte wähle ein Foto aus'), 'error');
      return;
    }
    setRoh({ blob: file, name: file.name });
    setSchritt('editor');
  }

  async function ausSammlung(anhang: AttachmentDto) {
    setSammlungOffen(false);
    setBusy(true);
    try {
      const blob = await mediaBytes(anhang);
      setRoh({ blob, name: anhang.fileName ?? 'hintergrund' });
      setSchritt('editor');
    } catch (fehler) {
      toast(fehlertext(fehler, tr('Das Foto konnte nicht geladen werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  function editorFertig(blob: Blob, name: string) {
    weiter.current = true;
    setVorschau({ blob, url: URL.createObjectURL(blob), name });
    if (jetzt.art !== 'bild') setWert(SCHLEIER_START);
    setSchritt('vorschau');
    return true;
  }

  function editorZu() {
    if (weiter.current) {
      weiter.current = false;
      return;
    }
    // Abgebrochen: nichts behalten.
    setRoh(null);
    setSchritt('wahl');
  }

  /** Das vorhandene Bild in die Vorschau – zum Dämpfen. */
  function vorhandenesZeigen() {
    if (!chat.hintergrundBild) return;
    setVorschau({
      blob: null,
      url: hintergrundAdresse(chat.hintergrundBild.url),
      name: 'hintergrund',
      anhangId: chat.hintergrundBild.anhangId,
    });
    setWert(schleier(chat.hintergrundBild.abdunkeln));
    setSchritt('vorschau');
  }

  async function speichern() {
    if (!vorschau) return;
    setBusy(true);
    let hochgeladen: string | null = null;
    try {
      let anhangId = vorschau.anhangId;
      if (vorschau.blob) {
        const name = vorschau.name || 'hintergrund';
        const fertig = await prepareImage(
          new File([vorschau.blob], name, { type: vorschau.blob.type }),
          1920,
          true,
        );
        const anhang = await uploadBlob({
          kind: 'image',
          mime: fertig.mime,
          fileName: name,
          blob: fertig.blob,
          width: fertig.width,
          height: fertig.height,
          previewDataUrl: fertig.previewDataUrl,
        });
        hochgeladen = anhang.id;
        anhangId = anhang.id;
      }
      if (!anhangId) return;
      const neu = await verwaltung.gruppe.aendern(
        chat.id,
        hintergrundPatch({ art: 'bild', anhangId, abdunkeln: wert }),
      );
      hochgeladen = null;
      useChat.getState().upsertConversation(neu);
      toast(tr('Hintergrund gespeichert – alle im Chat sehen ihn'), 'success');
      zuruecksetzen();
      onClose();
    } catch (fehler) {
      toast(fehlertext(fehler, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      // Hochgeladen, aber nicht übernommen: nicht liegen lassen.
      if (hochgeladen) void request<void>('DELETE', `/media/${hochgeladen}`).catch(() => undefined);
      setBusy(false);
    }
  }

  const sperrgrund = !darf
    ? istGruppe(chat)
      ? tr('In dieser Gruppe ändern nur Admins den Hintergrund.')
      : tr('Nur Mitglieder dieses Chats ändern den Hintergrund.')
    : null;

  return (
    <>
      <Sheet
        open={open}
        onClose={schliessen}
        title={schritt === 'vorschau' ? tr('Vorschau') : tr('Hintergrund')}
        beiseite={schritt === 'editor' || sammlungOffen}
      >
        {schritt === 'vorschau' && vorschau ? (
          <div className="stack">
            <div
              className="chg-vorschau hat-hintergrundbild"
              style={bildStil(vorschau.url, wert)}
              role="img"
              aria-label={tr('Vorschau: So sieht der Chat mit diesem Hintergrund aus')}
              data-testid="hintergrund-vorschau"
            >
              <div className="msg-system">
                <span>{tr('Heute')}</span>
              </div>
              <div className="msg-row msg-row-theirs msg-row-start">
                <div className="msg-col">
                  <span className="msg-sender">{tr('Anna')}</span>
                  <div className="msg-bubble msg-bubble-theirs">
                    {tr('Treffen wir uns um sieben?')}
                  </div>
                </div>
              </div>
              <div className="msg-row msg-row-mine msg-row-start">
                <div className="msg-col">
                  <div className="msg-bubble msg-bubble-mine">{tr('Gern – bis dann! 👋')}</div>
                </div>
              </div>
              <div className="msg-row msg-row-theirs msg-row-start">
                <div className="msg-col">
                  <span className="msg-sender">{tr('Bodo')}</span>
                  <div className="msg-bubble msg-bubble-theirs">
                    {tr('Ich bringe den Kuchen mit.')}
                  </div>
                </div>
              </div>
            </div>
            <div className="field">
              <label htmlFor={schleierId}>
                {tr('Bild dämpfen (für die Lesbarkeit): {wert} %', { wert })}
              </label>
              <input
                id={schleierId}
                type="range"
                min={SCHLEIER_MIN}
                max={HINTERGRUND_SCHLEIER_MAX}
                step={5}
                value={wert}
                onChange={(event) => setWert(Number(event.target.value))}
              />
            </div>
            <p className="msg-action-hint">
              {tr(
                'Gilt für alle im Chat. Die Blasen behalten ihre Farbe – nur das Bild dahinter wird ruhiger.',
              )}
            </p>
            <div className="row chg-knoepfe">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={zuruecksetzen}
              >
                {tr('Abbrechen')}
              </button>
              {roh && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setVorschau(null);
                    setSchritt('editor');
                  }}
                >
                  {tr('Nochmal bearbeiten')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void speichern()}
              >
                {busy ? tr('Speichere …') : tr('Speichern')}
              </button>
            </div>
          </div>
        ) : (
          <div className="stack">
            <p className="msg-action-hint">
              {tr(
                'Gilt für alle im Chat. „Standard“ zeigt das Hintergrundbild aus der Verwaltung.',
              )}
            </p>
            <div
              className="gv-hintergruende chg-wahl"
              role="group"
              aria-label={tr('Hintergrund wählen')}
            >
              <button
                type="button"
                className="gv-hintergrund chg-standard"
                aria-pressed={jetzt.art === 'standard'}
                disabled={!darf || busy}
                onClick={() => void vorlageWaehlen({ art: 'standard' })}
              >
                {tr('Standard')}
              </button>
              {HINTERGRUENDE.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`gv-hintergrund hg-${name}`}
                  aria-pressed={jetzt.art === 'vorlage' && jetzt.name === name}
                  disabled={!darf || busy}
                  onClick={() => void vorlageWaehlen({ art: 'vorlage', name })}
                >
                  {HINTERGRUND_NAMEN[name]}
                </button>
              ))}
              {chat.hintergrundBild && (
                <button
                  type="button"
                  className="gv-hintergrund chg-eigenes hat-hintergrundbild"
                  style={bildStil(hintergrundAdresse(chat.hintergrundBild.url), 0)}
                  aria-pressed={jetzt.art === 'bild'}
                  disabled={!darf || busy}
                  onClick={vorhandenesZeigen}
                  data-tipp={tr(
                    'Das jetzige Bild – tippen, um es stärker oder schwächer zu dämpfen',
                  )}
                >
                  {tr('Eigenes')}
                </button>
              )}
            </div>
            <div className="list">
              <button
                type="button"
                className="list-row"
                disabled={!darf || busy || verschluesselt}
                onClick={() => datei.current?.click()}
              >
                <span aria-hidden="true">🖼️</span>
                <span>{tr('Eigenes Bild …')}</span>
              </button>
              <button
                type="button"
                className="list-row"
                disabled={!darf || busy || verschluesselt}
                onClick={() => setSammlungOffen(true)}
              >
                <span aria-hidden="true">📁</span>
                <span>{tr('Foto aus einer Sammlung …')}</span>
              </button>
            </div>
            <input
              ref={datei}
              type="file"
              accept="image/*"
              hidden
              data-testid="hintergrund-datei"
              onChange={bildGewaehlt}
            />
            {sperrgrund && (
              <p className="msg-action-hint" role="note">
                🔒 {sperrgrund}
              </p>
            )}
            {darf && verschluesselt && (
              <p className="msg-action-hint" role="note">
                {tr(
                  '🔐 Dieser Chat ist Ende-zu-Ende-verschlüsselt – als Hintergrund gehen hier nur die Vorlagen. Ein eigenes Bild läge sonst lesbar beim Server.',
                )}
              </p>
            )}
          </div>
        )}
      </Sheet>
      {open && schritt === 'editor' && roh && (
        <BildEditor
          quelle={roh.blob}
          name={roh.name}
          startVerhaeltnis={HOCHFORMAT}
          titel={tr('Hintergrund zuschneiden')}
          zielName={tr('Zur Vorschau')}
          onClose={editorZu}
          onFertig={editorFertig}
        />
      )}
      {open && sammlungOffen && (
        <AusSammlungSheet
          conversationId={chat.id}
          onClose={() => setSammlungOffen(false)}
          onWaehlen={(anhang) => void ausSammlung(anhang)}
        />
      )}
    </>
  );
}
