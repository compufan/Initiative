import { useEffect, useState } from 'react';
import type { AttachmentDto, BearbeitungDto } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { FileViewer } from './FileViewer.js';
import { bearbeitungsZeilen } from './bearbeitetZiel.js';
import { tr } from '../../lib/sprache.js';

/**
 * Unter dem Kopf des Betrachters: „Bearbeitete Version von <Name> ›“ und an
 * einer Ausgangsdatei „N bearbeitete Versionen“ (Migration 0113).
 *
 * Der Name der Ausgangsdatei steht nur da, wenn ich sie sehen darf – sonst
 * nur, DASS es eine Ausgangsdatei gibt. Gezählt werden nur die Fassungen, die
 * ich sehe; die Auskunft dafür gibt der Server (`/media/{id}/bearbeitung`).
 */
export function BearbeitungsZeile({
  datei,
  onOffen,
}: {
  datei: AttachmentDto;
  /** Solange ein zweiter Betrachter darüber liegt – damit der erste Tasten ignoriert. */
  onOffen?: (offen: boolean) => void;
}) {
  const [auskunft, setAuskunft] = useState<{ id: string; dto: BearbeitungDto } | null>(null);
  const [zeigen, setZeigen] = useState<AttachmentDto[] | null>(null);

  useEffect(() => {
    let aktiv = true;
    // Platzhalter (Freigabe fehlt) haben nichts zu erzählen.
    if (datei.freigabeFehlt) return undefined;
    api.media
      .bearbeitung(datei.id)
      .then((dto) => aktiv && setAuskunft({ id: datei.id, dto }))
      .catch(() => aktiv && setAuskunft(null));
    return () => {
      aktiv = false;
    };
  }, [datei.id, datei.freigabeFehlt]);

  const dto = auskunft?.id === datei.id ? auskunft.dto : null;
  const zeilen = bearbeitungsZeilen(dto);
  if (!zeilen.quelle && !zeilen.versionen) return null;

  function oeffnen(liste: AttachmentDto[]) {
    setZeigen(liste);
    onOffen?.(true);
  }

  const quelle = dto?.quelle?.sichtbar ? dto.quelle.anhang : undefined;
  return (
    <div className="fv-bearbeitung" data-testid="bearbeitung-zeile">
      {zeilen.quelle &&
        (quelle ? (
          <button type="button" className="fv-bearbeitung-link" onClick={() => oeffnen([quelle])}>
            ✎ {zeilen.quelle} ›
          </button>
        ) : (
          <span>✎ {zeilen.quelle}</span>
        ))}
      {zeilen.versionen && dto && (
        <button
          type="button"
          className="fv-bearbeitung-link"
          onClick={() => oeffnen(dto.versionen.map((v) => v.anhang))}
        >
          {zeilen.versionen} ›
        </button>
      )}
      {zeigen && zeigen.length > 0 && (
        <FileViewer
          items={zeigen}
          index={0}
          onClose={() => {
            setZeigen(null);
            onOffen?.(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * In „Wo ist diese Datei?“: die Herkunft und was daraus wurde – mit Namen der
 * Personen, die bearbeitet haben, und (nur für die Besitzerin) wie viele
 * Fassungen es sonst noch gibt, die sie nicht sieht.
 */
export function BearbeitungsAbschnitt({ attachmentId }: { attachmentId: string }) {
  const [dto, setDto] = useState<BearbeitungDto | null>(null);
  useEffect(() => {
    let aktiv = true;
    api.media
      .bearbeitung(attachmentId)
      .then((d) => aktiv && setDto(d))
      .catch(() => aktiv && setDto(null));
    return () => {
      aktiv = false;
    };
  }, [attachmentId]);
  if (!dto || (!dto.quelle && dto.versionen.length === 0 && dto.weitere === 0)) return null;
  const { quelle } = bearbeitungsZeilen(dto);
  return (
    <section className="stack" aria-label={tr('Bearbeitungen')}>
      <h3 className="fil-abschnitt">{tr('Bearbeitungen')}</h3>
      {quelle && <p className="fil-meta">✎ {quelle}</p>}
      {dto.versionen.length > 0 && (
        <ul className="list">
          {dto.versionen.map((v) => (
            <li key={v.anhang.id} className="list-row">
              <span aria-hidden="true">✎</span>
              <span className="truncate">{v.anhang.fileName ?? tr('Bearbeitete Version')}</span>
              <span className="fil-meta">
                {v.eigen
                  ? tr('von dir')
                  : tr('von {vonName}', { vonName: v.vonName ?? tr('jemandem') })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {dto.weitere > 0 && (
        <p className="fil-hint">
          {dto.weitere === 1
            ? tr(
                'Eine weitere bearbeitete Version liegt bei jemand anderem. „Überall sperren“ sperrt sie mit – für alle ausser der Person, die bearbeitet hat.',
              )
            : tr(
                '{weitere} weitere bearbeitete Versionen liegen bei anderen. „Überall sperren“ sperrt sie mit – für alle ausser der Person, die bearbeitet hat.',
                { weitere: dto.weitere },
              )}
        </p>
      )}
    </section>
  );
}
