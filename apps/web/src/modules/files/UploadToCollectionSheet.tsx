import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { prepareImage, uploadBlob, videoPreview } from '../../lib/upload.js';
import { kindForFile, mimeForFile, withinUploadLimit } from '../media/helpers.js';
import { toast } from '../../state/ui.js';
import { useFiles } from './state.js';
import { useUploadHaekchen } from './UploadHaekchen.js';
import { sucheAus } from './dateiSuche.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  open: boolean;
  onClose: () => void;
  collectionId: string;
}

interface Posten {
  datei: File;
  zustand: 'wartet' | 'laeuft' | 'fertig' | 'fehler';
  meldung?: string;
}

/**
 * Dateien unmittelbar in eine Sammlung legen.
 *
 * Bisher führte der einzige Weg über den Chat: erst irgendwohin schicken, dann
 * die Nachricht lange antippen, dann „Zur Sammlung hinzufügen“. Für eine Datei,
 * die niemanden im Chat interessiert – ein Mietvertrag, ein Scan –, ist das ein
 * Umweg mit Nebenwirkung: Sie steht danach im Chatverlauf.
 *
 * Zwei Dinge, die hier bewusst anders sind als beim Senden im Chat:
 *
 * **Kein Outbox-Umweg.** Die Outbox gehört zum Chat; hier gibt es keine
 * Nachricht, an der etwas hängen könnte. Ohne Netz scheitert das Hochladen
 * deshalb sichtbar, statt still zu warten – und sagt das auch.
 *
 * **Vorschaubild trotzdem.** Für Bilder und Videos wird eines erzeugt, sonst
 * zeigt die Kachel in der Sammlung nur ein Symbol.
 */
export function UploadToCollectionSheet({ open, onClose, collectionId }: Props) {
  const [posten, setPosten] = useState<Posten[]>([]);
  const [laeuft, setLaeuft] = useState(false);
  const feld = useRef<HTMLInputElement | null>(null);
  const haekchen = useUploadHaekchen({ collectionId });

  /*
   * Die Liste gehört zu EINEM Öffnen und zu EINER Sammlung.
   *
   * Das Blatt bleibt eingehängt, solange man in einem Ordner steht, und
   * `posten` wurde bisher nur beim Auswählen neuer Dateien geleert. Wer es
   * erneut öffnete, sah die Meldungen vom letzten Mal – „✓ Mietvertrag.pdf“ –
   * und musste raten, ob das gerade eben passiert war. Beim Wechsel in eine
   * andere Sammlung war es sogar falsch: Die Dateien liegen dort nicht.
   *
   * `laeuft` gehört AUSDRÜCKLICH nicht ins Abhängigkeitsfeld: Am Ende von
   * `hochladen` fällt es auf false, und der Effekt würde genau die Fehlerzeile
   * wegwischen, die unten mit Bedacht stehen bleibt.
   */
  useEffect(() => {
    setPosten([]);
  }, [open, collectionId]);

  async function hochladen(dateien: File[]) {
    const erlaubt = dateien.filter((datei) =>
      withinUploadLimit(kindForFile(datei), datei.size, datei.name),
    );
    if (erlaubt.length === 0) return;

    setPosten(erlaubt.map((datei) => ({ datei, zustand: 'wartet' })));
    setLaeuft(true);
    let geschafft = 0;

    for (const [index, datei] of erlaubt.entries()) {
      setPosten((liste) =>
        liste.map((eintrag, i) => (i === index ? { ...eintrag, zustand: 'laeuft' } : eintrag)),
      );
      try {
        // Nacheinander, nicht alle auf einmal: Ein Handy im Zug bekommt sonst
        // fünf halbe Uploads statt zwei ganze.
        const kind = kindForFile(datei);

        // Bild und Video bekommen ein Vorschaubild – ohne das zeigt die Kachel
        // in der Sammlung nur ein Symbol. Ein Bild wird dabei zugleich auf
        // vertretbare Kantenlänge gebracht.
        const bild = kind === 'image' ? await prepareImage(datei) : null;
        const video = kind === 'video' ? await videoPreview(datei) : null;

        const vorbereitet = {
          kind,
          mime: bild?.mime ?? mimeForFile(datei),
          fileName: datei.name,
          blob: bild?.blob ?? datei,
          width: bild?.width ?? video?.width,
          height: bild?.height ?? video?.height,
          durationMs: video?.durationMs,
          previewDataUrl: bild?.previewDataUrl ?? video?.previewDataUrl,
        };
        // Verschlüsselte Sammlung: auf dem Gerät verschlüsseln, der Klartext
        // verlässt es nie (lib/e2e/dateiTausch.ts).
        const { inSammlungHochladen } = await import('../../lib/e2e/dateiTausch.js');
        const geheim = await inSammlungHochladen(collectionId, vorbereitet, datei.name);
        let neuId = geheim?.id ?? null;
        if (!geheim && haekchen.wahl.verschluesseln) {
          // Häkchen „Verschlüsseln“: eine einzelne verschlüsselte Datei, ohne Titel.
          const { eigenVerschluesseltHochladen } = await import('../../lib/e2e/dateiTausch.js');
          const eigen = await eigenVerschluesseltHochladen(vorbereitet);
          await api.collections.addItem(collectionId, { attachmentId: eigen.id });
          neuId = eigen.id;
        } else if (!geheim) {
          const attachment = await uploadBlob(vorbereitet);
          await api.collections.addItem(collectionId, {
            attachmentId: attachment.id,
            title: datei.name,
          });
          neuId = attachment.id;
        }
        const { sucheAus: normalAus, kontextAus } = haekchen.wahl;
        if (neuId && (normalAus || kontextAus)) {
          await sucheAus.setzen([neuId], {
            normal: normalAus || undefined,
            kontext: kontextAus || undefined,
          });
        }
        geschafft += 1;
        setPosten((liste) =>
          liste.map((eintrag, i) => (i === index ? { ...eintrag, zustand: 'fertig' } : eintrag)),
        );
      } catch (error) {
        setPosten((liste) =>
          liste.map((eintrag, i) =>
            i === index
              ? {
                  ...eintrag,
                  zustand: 'fehler',
                  meldung: error instanceof Error ? error.message : tr('Fehlgeschlagen'),
                }
              : eintrag,
          ),
        );
      }
    }

    setLaeuft(false);
    if (geschafft > 0) {
      await useFiles.getState().loadItems(collectionId, true);
      toast(
        geschafft === 1
          ? tr('Datei hinzugefügt.')
          : tr('{geschafft} Dateien hinzugefügt.', { geschafft }),
        'success',
      );
      // Nur schliessen, wenn wirklich alles durchlief – sonst verschwaende
      // die Meldung, welche Datei haengen blieb.
      if (geschafft === erlaubt.length) onClose();
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('Dateien hinzufügen')}>
      <div className="stack">
        {haekchen.steuerung}
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={laeuft}
          onClick={() => feld.current?.click()}
        >
          {laeuft ? tr('Lädt hoch …') : tr('Dateien auswählen')}
        </button>
        <input
          ref={feld}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          onChange={(änderung) => {
            const dateien = Array.from(änderung.target.files ?? []);
            änderung.target.value = '';
            if (dateien.length > 0) void hochladen(dateien);
          }}
        />
        {posten.length > 0 && (
          <ul className="fil-upload-liste">
            {posten.map((eintrag, index) => (
              <li key={`${eintrag.datei.name}-${index}`} className="fil-upload-zeile">
                <span className="truncate">{eintrag.datei.name}</span>
                <span className="fil-upload-groesse">{formatBytes(eintrag.datei.size)}</span>
                <span className={`fil-upload-zustand is-${eintrag.zustand}`}>
                  {eintrag.zustand === 'wartet' && tr('wartet')}
                  {eintrag.zustand === 'laeuft' && '…'}
                  {eintrag.zustand === 'fertig' && '✓'}
                  {eintrag.zustand === 'fehler' && (eintrag.meldung ?? tr('Fehler'))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="fil-hint">
          {tr(
            'Die Datei landet nur in dieser Sammlung – nicht in einem Chat. Wer die Sammlung sehen darf, sieht sie.',
          )}
        </p>
      </div>
    </Sheet>
  );
}
