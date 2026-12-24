import { useMemo, useRef, useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { uploadBlob } from '../../lib/upload.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { kindForFile, mimeForFile, withinUploadLimit } from '../media/helpers.js';
import { memberName, useMembers } from '../polls/usePoll.js';
import { useAmtsrecht } from '../aemter/useAemter.js';
import { ausleiheApi } from './ausleiheApi.js';
import { KURZ_MAX, MENGE_MAX, NAME_MAX, TEXT_MAX } from './logik.js';
import type { GegenstandDto, GegenstandEingabe } from './typen.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  conversationId: string;
  /** Bearbeiten statt anlegen. */
  gegenstand?: GegenstandDto;
  onClose: () => void;
  onGespeichert?: (g: GegenstandDto) => void;
}

const GRUPPE = '__gruppe__';

/** Anlegen und Bearbeiten eines Gegenstands – ein Blatt für beides. */
export function GegenstandFormular({ conversationId, gegenstand, onClose, onGespeichert }: Props) {
  const myId = useMyId();
  const members = useMembers(conversationId);
  const admin = useChat((s) => {
    const rolle = s.conversations
      .find((c) => c.id === conversationId)
      ?.members.find((m) => m.userId === myId)?.role;
    return rolle === 'admin' || rolle === 'owner';
  });
  const personen = useMemo(
    () =>
      Object.keys(members).sort((a, b) =>
        memberName(members, a, myId).localeCompare(memberName(members, b, myId)),
      ),
    [members, myId],
  );
  const [name, setName] = useState(gegenstand?.name ?? '');
  const [beschreibung, setBeschreibung] = useState(gegenstand?.beschreibung ?? '');
  const [kategorie, setKategorie] = useState(gegenstand?.kategorie ?? '');
  const [menge, setMenge] = useState(String(gegenstand?.menge ?? 1));
  const [lagerort, setLagerort] = useState(gegenstand?.lagerort ?? '');
  const [zustand, setZustand] = useState(gegenstand?.zustand ?? '');
  const [besitzer, setBesitzer] = useState<string>(
    gegenstand ? (gegenstand.besitzerId ?? GRUPPE) : myId,
  );
  const [foto, setFoto] = useState<{ id: string; name: string } | null>(null);
  const [fotoWeg, setFotoWeg] = useState(false);
  const [busy, setBusy] = useState(false);
  const dateiFeld = useRef<HTMLInputElement | null>(null);

  async function hochladen(datei: File) {
    const kind = kindForFile(datei);
    if (kind !== 'image') {
      toast(tr('Bitte ein Bild wählen'), 'error');
      return;
    }
    if (!withinUploadLimit(kind, datei.size, datei.name)) return;
    setBusy(true);
    try {
      const anhang = await uploadBlob({
        kind,
        mime: mimeForFile(datei),
        fileName: datei.name,
        blob: datei,
      });
      setFoto({ id: anhang.id, name: datei.name });
      setFotoWeg(false);
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Hochladen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
      if (dateiFeld.current) dateiFeld.current.value = '';
    }
  }

  async function speichern() {
    const n = name.trim();
    if (!n) {
      toast(tr('Der Gegenstand braucht einen Namen'), 'error');
      return;
    }
    const m = Number(menge);
    if (!Number.isInteger(m) || m < 1 || m > MENGE_MAX) {
      toast(tr('Menge zwischen 1 und {MENGE_MAX}', { MENGE_MAX }), 'error');
      return;
    }
    const body: GegenstandEingabe = {
      name: n,
      beschreibung: beschreibung.trim() || null,
      kategorie: kategorie.trim() || null,
      menge: m,
      lagerort: lagerort.trim() || null,
      zustand: zustand.trim() || null,
    };
    const besitzerId = besitzer === GRUPPE ? null : besitzer;
    if (!gegenstand || besitzerId !== gegenstand.besitzerId) {
      if (gegenstand) body.besitzerId = besitzerId;
      else if (besitzerId === null) body.gruppe = true;
      else body.besitzerId = besitzerId;
    }
    if (foto) body.fotoId = foto.id;
    else if (fotoWeg) body.fotoId = null;
    setBusy(true);
    try {
      const neu = gegenstand
        ? await ausleiheApi.aendern(gegenstand.id, body)
        : await ausleiheApi.anlegen({ ...body, conversationId, name: n });
      onGespeichert?.(neu);
      onClose();
    } catch (fehler) {
      toast(
        fehler instanceof ApiError ? fehler.message : tr('Der Gegenstand wurde nicht gespeichert'),
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  // Für die Gruppe oder andere eintragen dürfen nur Admins (wie im Server);
  // der Inventarwart trägt Neues für die Gruppe oder für sich ein.
  const inventarwart = useAmtsrecht(conversationId, 'inventar') && !admin;
  const wartWaehlt = inventarwart && !gegenstand;
  const besitzerWahl = admin || wartWaehlt || (gegenstand && gegenstand.besitzerId !== myId);

  return (
    <Sheet
      open
      onClose={onClose}
      title={gegenstand ? tr('Gegenstand bearbeiten') : tr('Neuer Gegenstand')}
    >
      <div className="field">
        <label htmlFor="inv-name">{tr('Was ist es?')}</label>
        <input
          id="inv-name"
          className="input"
          value={name}
          maxLength={NAME_MAX}
          placeholder={tr('z. B. Beamer, Bierbank, Schlüssel Vereinsheim')}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="row inv-zwei">
        <div className="field">
          <label htmlFor="inv-menge">{tr('Anzahl')}</label>
          <input
            id="inv-menge"
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={MENGE_MAX}
            value={menge}
            onChange={(e) => setMenge(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="inv-kategorie">{tr('Kategorie')}</label>
          <input
            id="inv-kategorie"
            className="input"
            value={kategorie}
            maxLength={KURZ_MAX}
            placeholder={tr('z. B. Technik')}
            onChange={(e) => setKategorie(e.target.value)}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="inv-lagerort">{tr('Lagerort (optional)')}</label>
        <input
          id="inv-lagerort"
          className="input"
          value={lagerort}
          maxLength={KURZ_MAX}
          placeholder={tr('z. B. Keller, Regal 2')}
          onChange={(e) => setLagerort(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="inv-beschreibung">{tr('Beschreibung (optional)')}</label>
        <textarea
          id="inv-beschreibung"
          className="textarea"
          rows={2}
          value={beschreibung}
          maxLength={TEXT_MAX}
          onChange={(e) => setBeschreibung(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="inv-zustand">{tr('Zustand (optional)')}</label>
        <input
          id="inv-zustand"
          className="input"
          value={zustand}
          maxLength={TEXT_MAX}
          placeholder={tr('z. B. Fernbedienung fehlt')}
          onChange={(e) => setZustand(e.target.value)}
        />
      </div>
      {besitzerWahl && (
        <div className="field">
          <label htmlFor="inv-besitzer">{tr('Gehört')}</label>
          <select
            id="inv-besitzer"
            className="input"
            value={besitzer}
            disabled={!admin && !wartWaehlt}
            onChange={(e) => setBesitzer(e.target.value)}
          >
            <option value={GRUPPE}>{tr('der Gruppe (Admins und Inventarwart verwalten)')}</option>
            {personen
              .filter((id) => !wartWaehlt || id === myId)
              .map((id) => (
                <option key={id} value={id}>
                  {memberName(members, id, myId)}
                </option>
              ))}
            {gegenstand?.besitzerId && !members[gegenstand.besitzerId] && (
              <option value={gegenstand.besitzerId}>
                {gegenstand.besitzerName ?? tr('Ehemaliges Mitglied')}
              </option>
            )}
          </select>
        </div>
      )}
      <div className="row">
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => dateiFeld.current?.click()}
        >
          {foto || (gegenstand?.foto && !fotoWeg) ? tr('Anderes Bild') : tr('Bild hinzufügen')}
        </button>
        {foto && <span className="truncate muted">{foto.name}</span>}
        {!foto && gegenstand?.foto && !fotoWeg && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFotoWeg(true)}>
            {tr('Bild entfernen')}
          </button>
        )}
      </div>
      <span className="muted inv-hinweis">
        {tr('Das Bild sehen alle Mitglieder dieses Chats.')}
      </span>
      <input
        ref={dateiFeld}
        type="file"
        hidden
        aria-hidden="true"
        accept="image/*"
        onChange={(e) => {
          const datei = e.target.files?.[0];
          if (datei) void hochladen(datei);
        }}
      />
      <div className="row inv-knoepfe">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {tr('Abbrechen')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void speichern()}
        >
          {gegenstand ? tr('Speichern') : tr('Anlegen')}
        </button>
      </div>
    </Sheet>
  );
}
