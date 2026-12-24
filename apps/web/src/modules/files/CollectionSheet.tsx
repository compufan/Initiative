import { useEffect, useState } from 'react';
import { SammlungVerschluesselung } from './SammlungVerschluesselung.js';
import { SammlungSucheAus } from './SucheAusnehmen.js';
import { LIMITS, MEMBER_LEVELS, type CollectionDto, type MemberLevel } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

interface CollectionSheetProps {
  open: boolean;
  onClose: () => void;
  /** Zum Bearbeiten – sonst wird eine neue Sammlung angelegt. */
  collection?: CollectionDto | null;
  /** In welchem Ordner die neue Sammlung liegen soll. */
  parentId?: string | null;
  /** Aus welchem Chat sie stammt (nur beim Anlegen). */
  conversationId?: string | null;
  onSaved?: (collection: CollectionDto) => void;
}

const STUFEN_TEXT: Record<MemberLevel, string> = {
  none: tr('gar nichts – nur wer ausdrücklich ein Recht bekommt'),
  view: tr('ansehen und herunterladen'),
  edit: tr('ansehen und Dateien hinzufügen'),
};

export function CollectionSheet({
  open,
  onClose,
  collection,
  parentId,
  conversationId,
  onSaved,
}: CollectionSheetProps) {
  const [name, setName] = useState(collection?.name ?? '');
  const [description, setDescription] = useState(collection?.description ?? '');
  const [memberLevel, setMemberLevel] = useState<MemberLevel>(collection?.memberLevel ?? 'edit');
  const [busy, setBusy] = useState(false);

  /*
   * Beim Öffnen frisch – nicht nur beim ersten Einhängen.
   *
   * `useState(collection?.name ?? '')` liest den Anfangswert genau einmal. Das
   * Blatt bleibt aber dauerhaft eingehängt und wird nur über `open`
   * eingeblendet: Nach Speichern oder Abbrechen standen beim nächsten Öffnen
   * noch die alten Eingaben da. Wer eine Sammlung anlegte und gleich die
   * nächste wollte, fand den Namen der vorigen im Feld – und legte sie mit
   * etwas Pech ein zweites Mal an.
   */
  useEffect(() => {
    if (!open) return;
    setName(collection?.name ?? '');
    setDescription(collection?.description ?? '');
    setMemberLevel(collection?.memberLevel ?? 'edit');
  }, [open, collection?.name, collection?.description, collection?.memberLevel]);

  const bearbeiten = Boolean(collection);
  const chat = collection?.conversationId ?? conversationId ?? null;
  // Die Stufe für alle im Chat darf nur ändern, wem die Sammlung gehört –
  // der Server sagt dasselbe noch einmal, das hier ist nur die Anzeige.
  const darfStufeAendern = !bearbeiten || collection?.myLevel === 'own';

  async function speichern() {
    const sauber = name.trim();
    if (!sauber) {
      toast(tr('Die Sammlung braucht einen Namen.'));
      return;
    }
    setBusy(true);
    try {
      const ergebnis = collection
        ? await api.collections.update(collection.id, {
            name: sauber,
            description: description.trim() || null,
            ...(darfStufeAendern ? { memberLevel } : {}),
          })
        : await api.collections.create({
            name: sauber,
            description: description.trim() || undefined,
            parentId: parentId ?? undefined,
            conversationId: conversationId ?? undefined,
            memberLevel,
          });
      useFiles.getState().upsert(ergebnis);
      onSaved?.(ergebnis);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={bearbeiten ? tr('Sammlung bearbeiten') : tr('Neue Sammlung')}
      actions={
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void speichern()}
        >
          {busy ? tr('Speichert …') : tr('Speichern')}
        </button>
      }
    >
      <div className="stack">
        <div className="field">
          <label htmlFor="col-name">{tr('Name')}</label>
          <input
            id="col-name"
            className="input"
            type="text"
            value={name}
            maxLength={LIMITS.collectionNameMax}
            placeholder={tr('Urlaubsbilder')}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="col-desc">{tr('Beschreibung (freiwillig)')}</label>
          <textarea
            id="col-desc"
            className="textarea"
            rows={2}
            value={description}
            maxLength={LIMITS.collectionDescriptionMax}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {chat && (
          <fieldset className="field">
            <legend>{tr('Wer im Chat ist, darf …')}</legend>
            {MEMBER_LEVELS.map((stufe) => (
              <label key={stufe} className="fil-radio">
                <input
                  type="radio"
                  name="memberLevel"
                  checked={memberLevel === stufe}
                  disabled={!darfStufeAendern}
                  onChange={() => setMemberLevel(stufe)}
                />
                <span>{STUFEN_TEXT[stufe]}</span>
              </label>
            ))}
            {!darfStufeAendern && (
              <p className="fil-hint">{tr('Das darf nur ändern, wem die Sammlung gehört.')}</p>
            )}
          </fieldset>
        )}
        {collection && <SammlungVerschluesselung collection={collection} />}
        {collection && <SammlungSucheAus collectionId={collection.id} />}
        {!chat && !bearbeiten && (
          <p className="fil-hint">
            {tr(
              'Diese Sammlung gehört zunächst nur dir. Über „Teilen“ kannst du einzelne Personen oder einen ganzen Chat dazunehmen.',
            )}
          </p>
        )}
      </div>
    </Sheet>
  );
}
