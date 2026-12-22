import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { Sheet } from '../../../components/Sheet.js';
import { realtime } from '../../../lib/realtime.js';
import { useMyId } from '../../../state/session.js';
import { toast } from '../../../state/ui.js';
import { ConfirmDialog } from '../../profile/ConfirmDialog.js';
import { mediaSrc } from '../../media/helpers.js';
import { memberName } from '../helpers.js';
import {
  waehlbar,
  zuordnungApi,
  type ImportInfo,
  type ImportName,
  type OffeneDatei,
} from './zuordnung.js';

const OFFEN = '';

const fehlerText = (fehler: unknown, sonst: string) =>
  fehler instanceof Error && fehler.message ? fehler.message : sonst;

/**
 * „💬 WhatsApp-Import“ in der Chat-Info – nur, wenn in diesen Chat schon
 * einmal importiert wurde.
 *
 * Je Import die WhatsApp-Namen: wem sie zugeordnet sind oder dass sie offen
 * sind. Wer importiert hat und die Admins der Gruppe ordnen zu (auch später,
 * etwa wenn jemand neu dazukommt); wem ein Name zugeordnet ist, kann „Das bin
 * ich nicht“ sagen – oder „Ja, das bin ich“: Dann ändert die Zuordnung nur
 * noch die Person selbst (der Server prüft das). Die Dateien offener Namen
 * gehören niemandem – sie lassen sich hier ansehen und löschen.
 */
export function WhatsappImporteEintrag({ conversation }: { conversation: ConversationDto }) {
  const myId = useMyId();
  const [importe, setImporte] = useState<ImportInfo[] | null>(null);
  const [offen, setOffen] = useState(false);
  const chat = conversation.id;

  const laden = useCallback(() => {
    zuordnungApi
      .liste(chat)
      .then(setImporte)
      .catch(() => setImporte([]));
  }, [chat]);

  useEffect(() => {
    laden();
    return realtime.on('whatsapp.zuordnung', (e) => {
      if (e.conversationId === chat) laden();
    });
  }, [laden, chat]);

  if (!importe || importe.length === 0) return null;
  const mirZugeordnet = importe.flatMap((i) => i.namen).filter((n) => n.userId === myId);
  const zuBestaetigen = mirZugeordnet.filter((n) => !n.bestaetigt).length;
  const offeneNamen = importe.flatMap((i) => i.namen).filter((n) => !n.userId).length;

  return (
    <section className="stack" aria-label="WhatsApp-Import">
      <button
        type="button"
        className="btn btn-block"
        data-testid="whatsapp-importe-oeffnen"
        onClick={() => setOffen(true)}
      >
        💬 WhatsApp-Import
        {offeneNamen > 0 && <span className="muted"> · {offeneNamen} nicht zugeordnet</span>}
      </button>
      {mirZugeordnet.length > 0 && (
        <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
          Dir zugeordnet: {mirZugeordnet.map((n) => `„${n.name}“`).join(', ')}
          {zuBestaetigen > 0 && ' · bitte bestätigen'}
        </p>
      )}
      <WhatsappImporteSheet
        open={offen}
        onClose={() => setOffen(false)}
        conversation={conversation}
        importe={importe}
        onGeaendert={laden}
      />
    </section>
  );
}

function WhatsappImporteSheet({
  open,
  onClose,
  conversation,
  importe,
  onGeaendert,
}: {
  open: boolean;
  onClose: () => void;
  conversation: ConversationDto;
  importe: ImportInfo[];
  onGeaendert: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="WhatsApp-Import">
      <div className="stack whatsapp-importe" data-testid="whatsapp-importe">
        <p className="muted" style={{ margin: 0 }}>
          Wer in WhatsApp wer war. Zugeordnete Nachrichten zeigen die Person, ihre Fotos und Dateien
          gehören ihr – als hätte sie sie hochgeladen. Offene Namen stehen mit ihrem WhatsApp-Namen
          da, ihre Dateien liegen nur in der Chat-Sammlung.
        </p>
        {importe.map((imp) => (
          <ImportKarte
            key={imp.id}
            imp={imp}
            conversation={conversation}
            onGeaendert={onGeaendert}
          />
        ))}
      </div>
    </Sheet>
  );
}

function ImportKarte({
  imp,
  conversation,
  onGeaendert,
}: {
  imp: ImportInfo;
  conversation: ConversationDto;
  onGeaendert: () => void;
}) {
  const myId = useMyId();
  const mitglieder = useMemo(
    () =>
      conversation.members.map((m) => ({
        userId: m.userId,
        anzeige: m.userId === myId ? `${memberName(m)} (du)` : memberName(m),
      })),
    [conversation, myId],
  );
  const nameVon = (id: string | null) =>
    id == null
      ? null
      : (mitglieder.find((m) => m.userId === id)?.anzeige ?? 'ein ehemaliges Mitglied');
  const am = new Date(imp.createdAt).toLocaleDateString('de-DE');

  return (
    <div className="card stack" style={{ padding: 'var(--space-3)' }}>
      <strong>
        Importiert von {imp.importerId === myId ? 'dir' : (imp.importerName ?? 'jemandem')} am {am}
      </strong>
      <span className="muted" style={{ fontSize: '0.85rem' }}>
        {imp.anzahl} Nachrichten
      </span>
      {imp.namen.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>
          Keine Absender im Export.
        </p>
      )}
      {imp.namen.map((n) => (
        <NamenZeile
          key={n.name}
          imp={imp}
          eintrag={n}
          conversationId={conversation.id}
          mitglieder={waehlbar(mitglieder, n.name, imp.namen, n.abgelehntVon, myId)}
          nameVon={nameVon}
          onGeaendert={onGeaendert}
        />
      ))}
    </div>
  );
}

function NamenZeile({
  imp,
  eintrag,
  conversationId,
  mitglieder,
  nameVon,
  onGeaendert,
}: {
  imp: ImportInfo;
  eintrag: ImportName;
  conversationId: string;
  mitglieder: { userId: string; anzeige: string }[];
  nameVon: (id: string | null) => string | null;
  onGeaendert: () => void;
}) {
  const myId = useMyId();
  const [busy, setBusy] = useState(false);
  const [fragen, setFragen] = useState(false);
  const [aufhebenFragen, setAufhebenFragen] = useState(false);
  const [dateienOffen, setDateienOffen] = useState(false);
  const ich = eintrag.userId != null && eintrag.userId === myId;
  // Bestätigt: ändern kann es nur die Person selbst.
  const gesperrt = eintrag.bestaetigt && !ich;
  const zugeordnet = nameVon(eintrag.userId);
  const id = `wa-name-${imp.id}-${eintrag.name}`.replace(/[^\w-]/g, '_');

  async function setzen(person: string | null) {
    setBusy(true);
    try {
      await zuordnungApi.setzen(conversationId, imp.id, eintrag.name, person);
      toast(
        person ? `„${eintrag.name}“ ist jetzt ${nameVon(person)}.` : `„${eintrag.name}“ ist offen.`,
        'success',
      );
      onGeaendert();
    } catch (fehler) {
      toast(fehlerText(fehler, 'Zuordnen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function bestaetigen() {
    setBusy(true);
    try {
      await zuordnungApi.bestaetigen(conversationId, imp.id, eintrag.name);
      toast(`Bestätigt: „${eintrag.name}“ bist du.`, 'success');
      onGeaendert();
    } catch (fehler) {
      toast(fehlerText(fehler, 'Bestätigen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function ablehnen() {
    setBusy(true);
    try {
      await zuordnungApi.ablehnen(conversationId, imp.id, eintrag.name);
      toast(`Die Zuordnung zu „${eintrag.name}“ ist aufgehoben.`, 'success');
      setFragen(false);
      onGeaendert();
    } catch (fehler) {
      toast(fehlerText(fehler, 'Ablehnen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const zahlen = `${eintrag.nachrichten} Nachrichten${
    eintrag.dateien > 0 ? `, ${eintrag.dateien} Dateien` : ''
  }`;

  return (
    <div className="stack" data-testid="whatsapp-name" data-name={eintrag.name}>
      {imp.darfZuordnen ? (
        <div className="field">
          <label htmlFor={id}>
            {eintrag.name} <span className="muted">· {zahlen}</span>
          </label>
          <select
            id={id}
            className="input"
            disabled={busy || gesperrt}
            title={gesperrt ? 'Bestätigt – ändern kann das nur die Person selbst' : undefined}
            value={eintrag.userId ?? OFFEN}
            onChange={(event) => void setzen(event.target.value || null)}
          >
            <option value={OFFEN}>Nicht zugeordnet – als „{eintrag.name}“ anzeigen</option>
            {eintrag.userId && !mitglieder.some((m) => m.userId === eintrag.userId) && (
              <option value={eintrag.userId}>{zugeordnet}</option>
            )}
            {mitglieder.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.anzeige}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div>
          <strong>{eintrag.name}</strong> <span className="muted">· {zahlen}</span>
        </div>
      )}
      <span className="muted" style={{ fontSize: '0.85rem' }} data-testid="whatsapp-name-status">
        {eintrag.userId
          ? `Zugeordnet: ${zugeordnet}${
              eintrag.zugeordnetVonName ? ` (von ${eintrag.zugeordnetVonName})` : ''
            }`
          : 'Nicht zugeordnet'}
        {eintrag.userId && eintrag.bestaetigt && ' · bestätigt'}
        {eintrag.abgelehntVon.length > 0 &&
          ` · abgelehnt von ${eintrag.abgelehntVon.map((p) => nameVon(p) ?? '?').join(', ')}`}
      </span>
      {ich && !eintrag.bestaetigt && (
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => void bestaetigen()}
          >
            Ja, das bin ich
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => setFragen(true)}
          >
            Das bin ich nicht
          </button>
        </div>
      )}
      {ich && eintrag.bestaetigt && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => setAufhebenFragen(true)}
        >
          Bestätigung zurücknehmen und Zuordnung aufheben
        </button>
      )}
      {imp.darfZuordnen && !eintrag.userId && eintrag.dateien > 0 && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setDateienOffen((alt) => !alt)}
          aria-expanded={dateienOffen}
        >
          {dateienOffen ? 'Dateien ausblenden' : `Dateien ansehen (${eintrag.dateien})`}
        </button>
      )}
      {dateienOffen && (
        <OffeneDateien
          conversationId={conversationId}
          importId={imp.id}
          name={eintrag.name}
          onGeaendert={onGeaendert}
        />
      )}
      <ConfirmDialog
        open={fragen}
        title="Das bist du nicht?"
        description={`Die ${eintrag.nachrichten} Nachrichten von „${eintrag.name}“ stehen dann wieder unter diesem Namen, ihre Dateien gehören dir nicht mehr. Andere können dich diesem Namen danach nicht wieder zuordnen.`}
        confirmLabel="Zuordnung aufheben"
        danger
        busy={busy}
        onCancel={() => setFragen(false)}
        onConfirm={() => void ablehnen()}
      />
      <ConfirmDialog
        open={aufhebenFragen}
        title="Zuordnung aufheben?"
        description={`Die ${eintrag.nachrichten} Nachrichten von „${eintrag.name}“ stehen dann wieder unter diesem Namen, ihre Dateien gehören dir nicht mehr und liegen nur in der Chat-Sammlung. Danach kann dich jemand mit Zuordnungsrecht wieder zuordnen.`}
        confirmLabel="Aufheben"
        danger
        busy={busy}
        onCancel={() => setAufhebenFragen(false)}
        onConfirm={() => void setzen(null).then(() => setAufhebenFragen(false))}
      />
    </div>
  );
}

/** Die Dateien eines offenen Namens – ansehen und (überall) löschen. */
function OffeneDateien({
  conversationId,
  importId,
  name,
  onGeaendert,
}: {
  conversationId: string;
  importId: string;
  name: string;
  onGeaendert: () => void;
}) {
  const [items, setItems] = useState<OffeneDatei[]>([]);
  const [weiter, setWeiter] = useState<string | null>(null);
  const [laedt, setLaedt] = useState(true);
  const [loeschen, setLoeschen] = useState<OffeneDatei | null>(null);

  const seite = useCallback(
    (vor: string | null) => {
      setLaedt(true);
      zuordnungApi
        .dateien(conversationId, importId, name, vor)
        .then(({ items: neu, nextCursor }) => {
          setItems((alt) => (vor ? [...alt, ...neu] : neu));
          setWeiter(nextCursor);
        })
        .catch((fehler: unknown) => toast(fehlerText(fehler, 'Dateien nicht geladen'), 'error'))
        .finally(() => setLaedt(false));
    },
    [conversationId, importId, name],
  );
  useEffect(() => seite(null), [seite]);

  async function wirklichLoeschen(datei: OffeneDatei) {
    try {
      await zuordnungApi.dateiLoeschen(conversationId, importId, datei.anhang.id);
      setItems((alt) => alt.filter((d) => d.anhang.id !== datei.anhang.id));
      toast('Datei gelöscht.', 'success');
      onGeaendert();
    } catch (fehler) {
      toast(fehlerText(fehler, 'Löschen fehlgeschlagen'), 'error');
    } finally {
      setLoeschen(null);
    }
  }

  return (
    <div className="stack">
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(72px, 1fr))',
          gap: 'var(--space-2)',
        }}
      >
        {items.map((d) => (
          <div key={d.anhang.id} style={{ position: 'relative' }}>
            {d.anhang.kind === 'image' ? (
              <img
                src={d.anhang.previewDataUrl ?? mediaSrc(d.anhang)}
                alt={d.anhang.fileName ?? 'Foto'}
                style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6 }}
              />
            ) : (
              <span className="card" style={{ display: 'block', padding: 4, fontSize: '0.75rem' }}>
                📎 {d.anhang.fileName ?? 'Datei'}
              </span>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label={`${d.anhang.fileName ?? 'Datei'} löschen`}
              style={{ position: 'absolute', top: 2, right: 2 }}
              onClick={() => setLoeschen(d)}
            >
              🗑
            </button>
          </div>
        ))}
      </div>
      {!laedt && items.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>
          Keine Dateien, die du hier sehen kannst.
        </p>
      )}
      {weiter && (
        <button type="button" className="btn btn-sm" disabled={laedt} onClick={() => seite(weiter)}>
          Weitere laden
        </button>
      )}
      <ConfirmDialog
        open={loeschen != null}
        title="Datei überall löschen?"
        description="Sie gehört niemandem und verschwindet aus dem Chat, aus der Chat-Sammlung und überall, wohin sie weitergegeben wurde."
        confirmLabel="Löschen"
        danger
        onCancel={() => setLoeschen(null)}
        onConfirm={() => loeschen && void wirklichLoeschen(loeschen)}
      />
    </div>
  );
}
