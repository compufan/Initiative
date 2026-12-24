import { useEffect, useMemo, useState } from 'react';
import { LIMITS, type AttachmentDto, type CollectionItemDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { miniaturSrc } from '../media/helpers.js';
import type { ComposerActionProps } from '../types.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

/**
 * „+ → Aus Sammlung“: Fotos und Videos aus einer Sammlung in den Chat stellen.
 *
 * Es wird nichts hochgeladen und nichts kopiert – der Server legt einen
 * Verweis auf dieselbe Datei an (`/media/teilen`). Die Zugriffsregeln des
 * Bildes gelten weiter: Gehört es dir, sieht es der Chat. Gehört es jemand
 * anderem, sehen es nur die im Chat, die die Sammlung ohnehin sehen dürfen –
 * alle anderen bekommen „🔒 Freigabe fehlt“.
 */
export function AusSammlungSheet({
  conversationId,
  onClose,
  onWaehlen,
  hinweis,
}: Omit<ComposerActionProps, 'conversationId'> & {
  /** Wohin gesendet wird; mit `onWaehlen` nicht nötig. */
  conversationId?: string;
  /**
   * Ein einzelnes Foto auswählen, statt zu senden – für den Hintergrund
   * eines Chats. Dann zählen nur Fotos, die dieses Gerät lesen kann
   * (verschlüsselte bleiben verschlüsselt und damit draussen).
   */
  onWaehlen?: (anhang: AttachmentDto) => void;
  /** Was mit dem gewählten Foto geschieht (Vorgabe: Hintergrund). */
  hinweis?: string;
}) {
  const collections = useFiles((state) => state.collections);
  const load = useFiles((state) => state.load);
  const status = useFiles((state) => state.status);
  const alleItems = useFiles((state) => state.items);
  const loadItems = useFiles((state) => state.loadItems);
  const [sammlung, setSammlung] = useState<string | null>(null);
  const [gewaehlt, setGewaehlt] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (sammlung) void loadItems(sammlung, true);
  }, [sammlung, loadItems]);

  const sortiert = useMemo(
    // Aus dem Tresor geht nichts in einen Chat (Migration 0116).
    () =>
      collections
        .filter((c) => c.art !== 'tresor')
        .sort((a, b) => a.name.localeCompare(b.name, 'de')),
    [collections],
  );
  const medien: CollectionItemDto[] = (sammlung ? (alleItems[sammlung] ?? []) : []).filter(
    (item) =>
      (onWaehlen
        ? item.attachment.kind === 'image' &&
          !item.attachment.url.startsWith('/e2e-medien/') &&
          !item.attachment.url.startsWith('blob:')
        : item.attachment.kind === 'image' || item.attachment.kind === 'video') &&
      item.attachment.status === 'ready' &&
      // Ohne eigene Freigabe gibt es nichts zu zeigen und nichts zu teilen –
      // die Kachel bliebe leer, und der Server lehnte das Senden ab.
      !item.attachment.freigabeFehlt,
  );
  const geladen = useFiles((state) => (sammlung ? Boolean(state.loaded[sammlung]) : false));
  const name = collections.find((c) => c.id === sammlung)?.name;

  function umschalten(id: string) {
    setGewaehlt((liste) => {
      if (liste.includes(id)) return liste.filter((x) => x !== id);
      if (liste.length >= LIMITS.attachmentsPerMessage) {
        toast(
          tr('Höchstens {attachmentsPerMessage} auf einmal', {
            attachmentsPerMessage: LIMITS.attachmentsPerMessage,
          }),
          'info',
        );
        return liste;
      }
      return [...liste, id];
    });
  }

  async function senden() {
    if (gewaehlt.length === 0 || busy || !conversationId) return;
    setBusy(true);
    try {
      await api.media.teilen(gewaehlt, conversationId);
      toast(
        gewaehlt.length === 1
          ? tr('Geschickt.')
          : tr('{anzahl} geschickt.', { anzahl: gewaehlt.length }),
        'success',
      );
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Senden fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        name
          ? tr('Aus „{name}“', { name })
          : onWaehlen
            ? tr('Foto aus Sammlung')
            : tr('Aus Sammlung')
      }
    >
      <div className="stack">
        {!sammlung ? (
          status === 'loading' && collections.length === 0 ? (
            <Spinner label={tr('Sammlungen werden geladen …')} />
          ) : sortiert.length === 0 ? (
            <p className="fil-hint">
              {tr('Du hast noch keine Sammlung, auf die du Zugriff hast.')}
            </p>
          ) : (
            <ul className="list">
              {sortiert.map((collection) => (
                <li key={collection.id}>
                  <button
                    type="button"
                    className="list-row"
                    onClick={() => {
                      setGewaehlt([]);
                      setSammlung(collection.id);
                    }}
                  >
                    <span aria-hidden="true">📁</span>
                    <span className="truncate">{collection.name}</span>
                    <span className="fil-meta">{collection.itemCount}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <>
            <button type="button" className="list-row" onClick={() => setSammlung(null)}>
              <span aria-hidden="true">‹</span>
              <span>{tr('Andere Sammlung')}</span>
            </button>
            <p className="fil-hint">
              {onWaehlen
                ? (hinweis ??
                  tr(
                    'Das Foto wird für den Hintergrund zugeschnitten und neu abgelegt – das Original bleibt, wie es ist.',
                  ))
                : tr(
                    'Wird nur verlinkt, nicht kopiert. Wer im Chat keinen Zugriff auf das Bild hat, sieht statt der Vorschau nur „Freigabe fehlt“.',
                  )}
            </p>
            {!geladen ? (
              <Spinner label={tr('Inhalt wird geladen …')} />
            ) : medien.length === 0 ? (
              <p className="fil-hint">
                {onWaehlen
                  ? tr('In dieser Sammlung liegen keine Fotos.')
                  : tr('In dieser Sammlung liegen keine Fotos oder Videos.')}
              </p>
            ) : (
              <div className="fil-grid">
                {medien.map((item) => {
                  const an = gewaehlt.includes(item.attachment.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="fil-tile fil-tile-wahl"
                      aria-pressed={an}
                      aria-label={tr('{title} auswählen', {
                        title: item.title ?? item.attachment.fileName ?? tr('Foto'),
                      })}
                      onClick={() =>
                        onWaehlen ? onWaehlen(item.attachment) : umschalten(item.attachment.id)
                      }
                      style={{ outline: an ? '3px solid var(--accent, #2a7)' : undefined }}
                    >
                      {item.attachment.kind === 'image' ? (
                        <img src={miniaturSrc(item.attachment, 160)} alt="" loading="lazy" />
                      ) : (
                        <span aria-hidden="true">🎬</span>
                      )}
                      {an && <span aria-hidden="true">✅</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {!onWaehlen && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={gewaehlt.length === 0 || busy}
                onClick={() => void senden()}
              >
                {gewaehlt.length > 0
                  ? tr('Senden ({anzahl})', { anzahl: gewaehlt.length })
                  : tr('Senden')}
              </button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
