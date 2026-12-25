import { useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { toast } from '../../state/ui.js';
import { CameraSheet } from '../media/CameraSheet.js';
import { supportsCapture, supportsRecorder } from '../media/helpers.js';
import { NotizSheet } from './NotizSheet.js';
import { inSammlungAblegen } from './sammlungAblegen.js';
import { OfficeAnlegenSheet } from '../office/OfficeAnlegenSheet.js';
import { useOfficeSichtbar } from '../office/office.js';
import { tr } from '../../lib/sprache.js';

type Was = 'menue' | 'notiz' | 'sprachnotiz' | 'foto' | 'video' | 'office' | null;

/**
 * „＋ Neu“ in einer Sammlung (und im Tresor): Notiz, Sprachnotiz, Foto oder
 * Video gleich hier aufnehmen – dieselbe Kamera wie im Chat, nur dass das
 * Ergebnis in der Sammlung landet statt in einer Nachricht.
 */
export function NeuInSammlung({
  collectionId,
  verschluesselt,
  als = 'icon',
}: {
  collectionId: string;
  verschluesselt?: boolean;
  als?: 'icon' | 'knopf';
}) {
  const [was, setWas] = useState<Was>(null);
  const kamera = supportsCapture();
  const office = useOfficeSichtbar() && !verschluesselt;

  return (
    <>
      <button
        type="button"
        className={als === 'icon' ? 'icon-btn' : 'btn'}
        aria-label={tr('Neu: Notiz, Sprachnotiz oder Aufnahme')}
        data-tipp={tr('Notiz, Sprachnotiz, Foto oder Video hier anlegen')}
        onClick={() => setWas('menue')}
      >
        {als === 'icon' ? '📝' : tr('📝 Notiz oder Aufnahme')}
      </button>
      <Sheet
        open={was === 'menue'}
        onClose={() => setWas(null)}
        title={tr('Neu in dieser Sammlung')}
      >
        <div className="stack">
          <button type="button" className="list-row" onClick={() => setWas('notiz')}>
            <span aria-hidden="true">📝</span> {tr('Notiz')}
          </button>
          {supportsRecorder() && (
            <button type="button" className="list-row" onClick={() => setWas('sprachnotiz')}>
              <span aria-hidden="true">🎙️</span> {tr('Sprachnotiz')}
            </button>
          )}
          {kamera && (
            <button type="button" className="list-row" onClick={() => setWas('foto')}>
              <span aria-hidden="true">📷</span> {tr('Foto aufnehmen')}
            </button>
          )}
          {kamera && supportsRecorder() && (
            <button type="button" className="list-row" onClick={() => setWas('video')}>
              <span aria-hidden="true">🎥</span> {tr('Video aufnehmen')}
            </button>
          )}
          {office && (
            <button type="button" className="list-row" onClick={() => setWas('office')}>
              <span aria-hidden="true">📘</span> {tr('Word, Excel oder PowerPoint')}
            </button>
          )}
          <p className="fil-hint">
            {tr('Eine Notiz kann auch beides sein: kurzer Text mit angehängter Sprachaufnahme.')}
          </p>
        </div>
      </Sheet>
      {(was === 'notiz' || was === 'sprachnotiz') && (
        <NotizSheet
          collectionId={collectionId}
          mitTon={was === 'sprachnotiz'}
          verschluesselt={verschluesselt}
          onClose={() => setWas(null)}
        />
      )}
      {was === 'office' && (
        <OfficeAnlegenSheet collectionId={collectionId} onClose={() => setWas(null)} />
      )}
      {(was === 'foto' || was === 'video') && (
        <CameraSheet
          conversationId=""
          modus={was === 'video' ? 'video' : 'photo'}
          onClose={() => setWas(null)}
          ablegen={async (anhang, beschriftung) => {
            try {
              await inSammlungAblegen(
                collectionId,
                {
                  kind: anhang.kind === 'video' ? 'video' : 'image',
                  mime: anhang.mime,
                  fileName: anhang.fileName,
                  blob: anhang.blob,
                  width: anhang.width,
                  height: anhang.height,
                  durationMs: anhang.durationMs,
                  previewDataUrl: anhang.previewDataUrl,
                },
                { titel: beschriftung },
              );
              toast(tr('Abgelegt.'), 'success');
              return true;
            } catch (fehler) {
              toast(
                fehler instanceof Error ? fehler.message : tr('Ablegen fehlgeschlagen'),
                'error',
              );
              return false;
            }
          }}
        />
      )}
    </>
  );
}
