import { useEffect, useMemo, useState } from 'react';
import { allowsLevel, istFesteSammlung, type AttachmentDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import type { MessageActionProps } from '../types.js';
import { CollectionSheet } from './CollectionSheet.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

/**
 * „Zur Sammlung hinzufügen“ – aus dem Chat heraus, für alle im Chat.
 *
 * Es wird nichts noch einmal hochgeladen: Die Datei liegt bereits als Anhang
 * auf dem Server, sie bekommt hier nur einen zweiten Platz. Deshalb geht das
 * auch mit einer Datei, die jemand anderes geschickt hat.
 */
export function AddToCollectionSheet({ message, conversation, onClose }: MessageActionProps) {
  return (
    <SammlungAblegenSheet
      eintraege={message.attachments
        .filter((anhang) => !anhang.freigabeFehlt)
        .map((anhang) => ({ anhang, messageId: message.id }))}
      conversationId={conversation?.id ?? null}
      onClose={onClose}
    />
  );
}

export interface AblageEintrag {
  anhang: AttachmentDto;
  /** Aus welcher Nachricht – für den Rücksprung in den Chat. */
  messageId?: string;
}

/**
 * Dasselbe Blatt für eine Nachricht, ein geöffnetes Foto und eine
 * Mehrfachauswahl im Chat: eine Liste von Dateien, eine Sammlung.
 */
export function SammlungAblegenSheet({
  eintraege,
  conversationId,
  onClose,
}: {
  eintraege: AblageEintrag[];
  conversationId: string | null;
  onClose: () => void;
}) {
  const conversation = conversationId ? { id: conversationId } : null;
  const collections = useFiles((state) => state.collections);
  const load = useFiles((state) => state.load);
  const status = useFiles((state) => state.status);
  const [busy, setBusy] = useState<string | null>(null);
  const [neu, setNeu] = useState(false);
  const [erledigt, setErledigt] = useState<string[]>([]);

  const anhaenge: AttachmentDto[] = eintraege.map((eintrag) => eintrag.anhang);

  useEffect(() => {
    void load();
  }, [load]);

  // Nur Ordner, in die man auch etwas legen darf. Ein Ordner, den man nur
  // ansehen darf, gehört hier nicht in die Liste – der Server lehnte ab, und
  // der Anwender hätte den Knopf umsonst gedrückt.
  const moeglich = useMemo(
    () =>
      collections
        // Chat-Sammlungen füllt der Chat, „Meine Uploads“ das Hochladen.
        .filter((collection) => !istFesteSammlung(collection))
        .filter((collection) => allowsLevel(collection.myLevel, 'edit'))
        .sort((a, b) => {
          // Sammlungen aus genau diesem Chat zuerst – das ist fast immer die
          // gemeinte.
          const aHier = a.conversationId === conversation?.id ? 0 : 1;
          const bHier = b.conversationId === conversation?.id ? 0 : 1;
          return aHier - bHier || a.name.localeCompare(b.name, 'de');
        }),
    [collections, conversation?.id],
  );

  async function hinzufuegen(collectionId: string) {
    setBusy(collectionId);
    try {
      for (const { anhang, messageId } of eintraege) {
        await api.collections.addItem(collectionId, {
          attachmentId: anhang.id,
          ...(messageId ? { messageId } : {}),
        });
      }
      // Verschlüsselte Sammlung: Klartext-Dateien gleich verschlüsseln,
      // schon verschlüsselte bekommen ihr Päckchen für diese Sammlung.
      await import('../../lib/e2e/dateiTausch.js')
        .then(async (m) => {
          await m.hintergrundDurchgang();
          await m.sammlungPflegen(collectionId);
        })
        .catch(() => undefined);
      // Der Inhalt dieses Ordners ist jetzt veraltet.
      await useFiles.getState().loadItems(collectionId, true);
      setErledigt((liste) => [...liste, collectionId]);
      toast(
        anhaenge.length === 1
          ? tr('Zur Sammlung hinzugefügt.')
          : tr('{anzahl} Dateien hinzugefügt.', { anzahl: anhaenge.length }),
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Hinzufügen fehlgeschlagen'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Sheet open={!neu} onClose={onClose} title={tr('Zur Sammlung hinzufügen')}>
        <div className="stack">
          <p className="fil-hint">
            {anhaenge.length === 1
              ? tr('Diese Datei bekommt einen zweiten Platz – im Chat bleibt sie stehen.')
              : tr('{anzahl} Dateien bekommen einen zweiten Platz – im Chat bleiben sie stehen.', {
                  anzahl: anhaenge.length,
                })}
          </p>
          <button type="button" className="list-row" onClick={() => setNeu(true)}>
            <span aria-hidden="true">➕</span>
            <span>{tr('Neue Sammlung anlegen')}</span>
          </button>
          {status === 'loading' && collections.length === 0 ? (
            <Spinner label={tr('Sammlungen werden geladen …')} />
          ) : moeglich.length === 0 ? (
            <p className="fil-hint">
              {tr('Es gibt noch keine Sammlung, in die du etwas legen darfst. Leg oben eine an.')}
            </p>
          ) : (
            <ul className="list">
              {moeglich.map((collection) => (
                <li key={collection.id}>
                  <button
                    type="button"
                    className="list-row"
                    disabled={busy != null}
                    onClick={() => void hinzufuegen(collection.id)}
                  >
                    <span aria-hidden="true">{erledigt.includes(collection.id) ? '✅' : '📁'}</span>
                    <span className="truncate">
                      {collection.name}
                      {collection.conversationId === conversation?.id && (
                        <span className="fil-badge">{tr('aus diesem Chat')}</span>
                      )}
                    </span>
                    {busy === collection.id && <span className="fil-meta">…</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Sheet>
      <CollectionSheet
        open={neu}
        onClose={() => setNeu(false)}
        conversationId={conversation?.id ?? null}
        onSaved={(collection) => void hinzufuegen(collection.id)}
      />
    </>
  );
}
