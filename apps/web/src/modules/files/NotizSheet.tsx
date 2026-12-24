import { useEffect, useRef, useState } from 'react';
import type { CollectionItemDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { useMyId } from '../../state/session.js';
import { TonAufnahme } from '../media/tonAufnahme.js';
import { deviceErrorMessage, supportsRecorder, timestampName } from '../media/helpers.js';
import {
  NOTIZ_MAX_BYTES,
  dauerText,
  ersteZeile,
  istTextnotiz,
  notizDateiname,
  notizInfo,
  textBytes,
} from './notiz.js';
import { inSammlungAblegen } from './sammlungAblegen.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  collectionId: string;
  /** Neu: gleich mit der Aufnahme beginnen („Sprachnotiz“). */
  mitTon?: boolean;
  /** Eine bestehende Notiz ansehen bzw. (als Besitzerin) bearbeiten. */
  eintrag?: CollectionItemDto;
  /** Verschlüsselte Sammlung oder Tresor – der Text steht dann nur im Päckchen. */
  verschluesselt?: boolean;
  onClose: () => void;
}

/**
 * Notiz, Sprachnotiz – oder beides: kurzer Text mit angehängter Aufnahme, als
 * EINE Kachel. Bearbeiten (nur wer sie angelegt hat) legt eine neue Fassung
 * an, die die alte ersetzt.
 */
export function NotizSheet({ collectionId, mitTon, eintrag, verschluesselt, onClose }: Props) {
  const meineId = useMyId();
  const info = eintrag ? notizInfo(eintrag) : null;
  const istText = eintrag ? istTextnotiz(eintrag.attachment) : false;
  const darfAendern = !eintrag || eintrag.besitzerId === meineId;
  const [text, setText] = useState(info?.text ?? '');
  const [geladen, setGeladen] = useState(!istText);
  const [aufnahme, setAufnahme] = useState<TonAufnahme | null>(null);
  const [ton, setTon] = useState<{ blob: Blob; mime: string; durationMs: number } | null>(null);
  const [tonUrl, setTonUrl] = useState<string | null>(null);
  const [sekunden, setSekunden] = useState(0);
  const [busy, setBusy] = useState(false);
  const gestartet = useRef(false);

  // Text einer Textnotiz laden (über die Adresse, die auch der Betrachter nimmt).
  useEffect(() => {
    if (!eintrag || !istText) return;
    let aus = false;
    void fetch(eintrag.attachment.url, { credentials: 'include' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(tr('Laden fehlgeschlagen')))))
      .then((t) => {
        if (!aus) setText(t);
      })
      .catch(() => toast(tr('Die Notiz ließ sich nicht laden')))
      .finally(() => {
        if (!aus) setGeladen(true);
      });
    return () => {
      aus = true;
    };
  }, [eintrag, istText]);

  useEffect(() => {
    if (!aufnahme) return;
    const t = setInterval(() => setSekunden(Math.round(aufnahme.dauerMs / 1000)), 250);
    return () => clearInterval(t);
  }, [aufnahme]);

  useEffect(() => {
    if (!ton) return;
    const url = URL.createObjectURL(ton.blob);
    setTonUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [ton]);

  useEffect(() => () => aufnahme?.verwerfen(), [aufnahme]);

  async function aufnehmen() {
    try {
      setTon(null);
      setSekunden(0);
      setAufnahme(await TonAufnahme.starten());
    } catch (fehler) {
      toast(deviceErrorMessage(fehler, 'Mikrofon'), 'error');
    }
  }

  async function stoppen() {
    if (!aufnahme) return;
    const fertig = await aufnahme.beenden().catch(() => null);
    setAufnahme(null);
    if (fertig && fertig.blob.size > 0) setTon(fertig);
  }

  useEffect(() => {
    if (mitTon && !eintrag && !gestartet.current && supportsRecorder()) {
      gestartet.current = true;
      void aufnehmen();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zuLang = textBytes(text) > NOTIZ_MAX_BYTES;
  const vorhandenerTon = eintrag && eintrag.attachment.kind === 'audio';
  const leer = !text.trim() && !ton && !vorhandenerTon;

  async function speichern() {
    if (leer || zuLang || busy) return;
    setBusy(true);
    try {
      const titel = ersteZeile(text) || null;
      if (ton) {
        // Ton (mit oder ohne Text) – eine Kachel.
        await inSammlungAblegen(
          collectionId,
          {
            kind: 'audio',
            mime: ton.mime,
            fileName: titel
              ? notizDateiname(text, ton.mime.includes('ogg') ? 'ogg' : 'webm')
              : timestampName('sprachnotiz', ton.mime),
            blob: ton.blob,
            durationMs: ton.durationMs,
          },
          { titel, notiz: text.trim() ? text : null },
          eintrag?.id,
        );
      } else if (vorhandenerTon && eintrag) {
        // Nur der Text einer Sprachnotiz ändert sich.
        if (verschluesselt) {
          const r = await fetch(eintrag.attachment.url, { credentials: 'include' });
          if (!r.ok) throw new Error(tr('Die Aufnahme ließ sich nicht laden'));
          await inSammlungAblegen(
            collectionId,
            {
              kind: 'audio',
              mime: eintrag.attachment.mime,
              fileName: eintrag.attachment.fileName ?? 'sprachnotiz.webm',
              blob: await r.blob(),
              durationMs: eintrag.attachment.durationMs ?? undefined,
            },
            { titel, notiz: text.trim() ? text : null },
            eintrag.id,
          );
        } else {
          await api.collections.updateItem(collectionId, eintrag.id, {
            title: titel,
            note: text.trim() ? text.slice(0, 2000) : null,
          });
          await useFiles.getState().loadItems(collectionId, true);
        }
      } else {
        await inSammlungAblegen(
          collectionId,
          {
            kind: 'file',
            mime: 'text/plain;charset=utf-8',
            fileName: notizDateiname(text),
            blob: new Blob([text], { type: 'text/plain;charset=utf-8' }),
          },
          { titel, notiz: text },
          eintrag?.id,
        );
      }
      toast(eintrag ? tr('Notiz gespeichert.') : tr('Notiz abgelegt.'), 'success');
      onClose();
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Speichern fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const titel = eintrag
    ? darfAendern
      ? tr('Notiz bearbeiten')
      : tr('Notiz')
    : mitTon
      ? tr('Sprachnotiz')
      : tr('Notiz');

  return (
    <Sheet
      open
      onClose={onClose}
      title={titel}
      actions={
        darfAendern ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={leer || zuLang || busy || !!aufnahme || !geladen}
            onClick={() => void speichern()}
          >
            {busy ? tr('Speichert …') : tr('Speichern')}
          </button>
        ) : undefined
      }
    >
      <div className="stack">
        <textarea
          className="input fil-notiz-text"
          rows={6}
          value={text}
          readOnly={!darfAendern}
          disabled={!geladen}
          placeholder={
            mitTon
              ? tr('Text zur Aufnahme (optional)')
              : tr('Deine Notiz – die erste Zeile wird der Titel')
          }
          aria-label={tr('Text der Notiz')}
          onChange={(e) => setText(e.target.value)}
        />
        {zuLang && (
          <p className="fil-hint fil-hint-warn" role="alert">
            {tr('Höchstens 64 KB Text – kürze die Notiz.')}
          </p>
        )}
        {vorhandenerTon && !ton && (
          <div className="fil-notiz-ton">
            <span aria-hidden="true">▶</span>
            <audio controls src={eintrag!.attachment.url} preload="metadata" />
            <span className="fil-meta">{dauerText(eintrag!.attachment.durationMs)}</span>
          </div>
        )}
        {tonUrl && ton && (
          <div className="fil-notiz-ton">
            <audio controls src={tonUrl} />
            <span className="fil-meta">{dauerText(ton.durationMs)}</span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTon(null)}>
              {tr('Verwerfen')}
            </button>
          </div>
        )}
        {darfAendern && supportsRecorder() && (
          <div className="row">
            {aufnahme ? (
              <button type="button" className="btn btn-danger" onClick={() => void stoppen()}>
                {tr('■ Aufnahme beenden ({dauerText})', { dauerText: dauerText(sekunden * 1000) })}
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => void aufnehmen()}>
                {ton || vorhandenerTon ? tr('🎙️ Neu aufnehmen') : tr('🎙️ Sprachaufnahme anhängen')}
              </button>
            )}
          </div>
        )}
        {verschluesselt && (
          <p className="fil-hint">
            {tr('🔒 Text und Aufnahme werden auf deinem Gerät verschlüsselt.')}
          </p>
        )}
      </div>
    </Sheet>
  );
}
