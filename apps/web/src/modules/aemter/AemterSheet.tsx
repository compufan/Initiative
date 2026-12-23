import { useMemo, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { memberName } from '../messenger/helpers.js';
import { aemterApi, type AmtDto, type AmtsRecht, type RechtDto } from './aemterApi.js';
import { EMOJI_MAX, NAME_MAX, amtText, eingabeFehler } from './logik.js';
import { aemterNeuLaden, aemterSetzen, useAemter } from './useAemter.js';
import './aemter.css';

function fehlertext(fehler: unknown, sonst: string): string {
  if (fehler instanceof ApiError && fehler.isOffline) return 'Keine Verbindung';
  if (fehler instanceof Error && fehler.message) return fehler.message;
  return sonst;
}

const EMOJI_VORSCHLAEGE = ['🎖️', '🎩', '🧭', '🍺', '🧹', '🎨', '📣', '🛠️', '🧑‍🍳', '🎉'];

/**
 * Ämter eines Gruppenchats: Vorlagen und eigene Ämter anlegen, an Mitglieder
 * vergeben, wieder entziehen. Nur Admins verwalten; jeder sieht, wer welches
 * Amt hat, und kann ein eigenes Amt abgeben.
 */
export function AemterSheet({
  open,
  chat,
  onClose,
}: {
  open: boolean;
  chat: ConversationDto;
  onClose: () => void;
}) {
  const myId = useMyId();
  const { daten, aemter } = useAemter(chat.id, open);
  const [busy, setBusy] = useState(false);
  const [bearbeiten, setBearbeiten] = useState<AmtDto | 'neu' | null>(null);
  const darf = daten?.darfVerwalten ?? false;
  const rechteText = useMemo(
    () => new Map((daten?.rechte ?? []).map((r) => [r.schluessel, r.bezeichnung])),
    [daten],
  );

  async function ausfuehren(arbeit: () => Promise<unknown>, sonst: string) {
    setBusy(true);
    try {
      await arbeit();
      await aemterNeuLaden(chat.id);
    } catch (fehler) {
      toast(fehlertext(fehler, sonst), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function vorlageAnlegen(schluessel: NonNullable<AmtDto['vorlage']>) {
    setBusy(true);
    try {
      aemterSetzen(await aemterApi.anlegen(chat.id, { vorlage: schluessel }));
    } catch (fehler) {
      toast(fehlertext(fehler, 'Das Amt wurde nicht angelegt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  function aufloesen(amt: AmtDto) {
    const wer = amt.inhaber.length > 0 ? ' Wer es hat, verliert es.' : '';
    if (!window.confirm(`Das Amt „${amtText(amt)}“ auflösen?${wer}`)) return;
    void ausfuehren(() => aemterApi.aufloesen(chat.id, amt.id), 'Das Amt wurde nicht aufgelöst');
  }

  const offeneVorlagen = (daten?.vorlagen ?? []).filter(
    (v) => !aemter.some((a) => a.vorlage === v.schluessel),
  );

  if (bearbeiten && daten) {
    return (
      <AmtFormular
        chat={chat.id}
        amt={bearbeiten === 'neu' ? null : bearbeiten}
        rechte={daten.rechte}
        onClose={() => setBearbeiten(null)}
      />
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title="Ämter">
      <div className="stack" data-testid="aemter-sheet">
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Ein Amt gibt genau die Rechte, die seine Aufgabe braucht – Kasse, Protokoll, Dienstpläne,
          Inventar oder Termine. Es macht niemanden zum Admin: Mitglieder entfernen oder fremde
          Nachrichten löschen bleibt den Admins.
        </p>

        {!daten && <p className="muted">Ämter werden geladen …</p>}
        {daten && aemter.length === 0 && (
          <p className="muted">
            {darf
              ? 'Noch keine Ämter. Leg unten eins aus einer Vorlage an oder ein eigenes.'
              : 'In dieser Gruppe gibt es noch keine Ämter.'}
          </p>
        )}

        {aemter.map((amt) => {
          const frei = chat.members.filter((m) => !amt.inhaber.includes(m.userId));
          return (
            <section key={amt.id} className="amt-karte" aria-label={amt.name}>
              <div className="amt-kopf">
                <span className="amt-emoji" aria-hidden="true">
                  {amt.emoji}
                </span>
                <strong>{amt.name}</strong>
                {darf && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() => setBearbeiten(amt)}
                    >
                      Bearbeiten
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() => aufloesen(amt)}
                    >
                      Auflösen
                    </button>
                  </>
                )}
              </div>
              <span className="muted" style={{ fontSize: '0.8rem' }}>
                {amt.rechte.length > 0
                  ? `Darf: ${amt.rechte.map((r) => rechteText.get(r) ?? r).join(', ')}`
                  : 'Nur ein Abzeichen, keine zusätzlichen Rechte'}
              </span>
              <div className="amt-inhaber">
                {amt.inhaber.length === 0 && <span className="muted">Noch niemand</span>}
                {amt.inhaber.map((id) => {
                  const m = chat.members.find((x) => x.userId === id);
                  if (!m) return null;
                  const name = memberName(m);
                  const weg = darf || id === myId;
                  return (
                    <span key={id} className="amt-person">
                      <Avatar name={name} id={id} url={m.user.avatarUrl} size={22} />
                      {id === myId ? `${name} (du)` : name}
                      {weg && (
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={busy}
                          aria-label={
                            id === myId
                              ? `Amt ${amt.name} abgeben`
                              : `${name}: Amt ${amt.name} entziehen`
                          }
                          onClick={() =>
                            void ausfuehren(
                              () => aemterApi.entziehen(chat.id, amt.id, id),
                              'Das hat nicht geklappt',
                            )
                          }
                        >
                          ✕
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
              {darf && frei.length > 0 && (
                <select
                  className="input"
                  aria-label={`${amt.name} vergeben an`}
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    const person = e.target.value;
                    if (person) {
                      void ausfuehren(
                        () => aemterApi.vergeben(chat.id, amt.id, person),
                        'Das Amt wurde nicht vergeben',
                      );
                    }
                  }}
                >
                  <option value="">＋ Vergeben an …</option>
                  {frei.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {memberName(m)}
                      {m.userId === myId ? ' (du)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </section>
          );
        })}

        {darf && (
          <section className="stack">
            {offeneVorlagen.length > 0 && (
              <>
                <span className="msg-info-label">Aus einer Vorlage</span>
                <div className="amt-vorlagen">
                  {offeneVorlagen.map((v) => (
                    <button
                      key={v.schluessel}
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void vorlageAnlegen(v.schluessel)}
                    >
                      ＋ {amtText(v)}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button
              type="button"
              className="btn btn-block"
              disabled={busy}
              onClick={() => setBearbeiten('neu')}
            >
              ＋ Eigenes Amt
            </button>
          </section>
        )}
      </div>
    </Sheet>
  );
}

/** Ein eigenes Amt anlegen oder ein Amt umbenennen (Rechte nur bei eigenen). */
function AmtFormular({
  chat,
  amt,
  rechte,
  onClose,
}: {
  chat: string;
  amt: AmtDto | null;
  rechte: RechtDto[];
  onClose: () => void;
}) {
  const [name, setName] = useState(amt?.name ?? '');
  const [emoji, setEmoji] = useState(amt?.emoji ?? '🎖️');
  const [gewaehlt, setGewaehlt] = useState<Set<AmtsRecht>>(() => new Set(amt?.rechte ?? []));
  const [busy, setBusy] = useState(false);
  const vorlage = Boolean(amt?.vorlage);

  async function speichern() {
    const fehler = eingabeFehler(name, emoji);
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    const body = {
      name: name.trim(),
      emoji: emoji.trim(),
      ...(vorlage
        ? {}
        : { rechte: rechte.map((r) => r.schluessel).filter((r) => gewaehlt.has(r)) }),
    };
    setBusy(true);
    try {
      aemterSetzen(
        amt ? await aemterApi.aendern(chat, amt.id, body) : await aemterApi.anlegen(chat, body),
      );
      onClose();
    } catch (e) {
      toast(fehlertext(e, 'Das Amt wurde nicht gespeichert'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={amt ? 'Amt bearbeiten' : 'Eigenes Amt'}
      actions={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void speichern()}
          >
            {amt ? 'Speichern' : 'Amt anlegen'}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="amt-name">Name</label>
        <input
          id="amt-name"
          className="input"
          value={name}
          maxLength={NAME_MAX}
          placeholder="z. B. Vorsitz, Thekenwart, Pressewart"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="amt-emoji">Emoji</label>
        <input
          id="amt-emoji"
          className="input"
          value={emoji}
          maxLength={EMOJI_MAX}
          onChange={(e) => setEmoji(e.target.value)}
        />
        <div className="amt-vorlagen" style={{ marginTop: '0.4rem' }}>
          {EMOJI_VORSCHLAEGE.map((e) => (
            <button
              key={e}
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label={`Emoji ${e}`}
              aria-pressed={emoji === e}
              onClick={() => setEmoji(e)}
            >
              {e}
            </button>
          ))}
        </div>
      </div>
      {vorlage ? (
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Die Rechte einer Vorlage stehen fest. Für andere Rechte leg ein eigenes Amt an.
        </p>
      ) : (
        <fieldset className="amt-rechte">
          <legend className="msg-info-label">Rechte des Amts</legend>
          {rechte.map((r) => (
            <label key={r.schluessel} className="amt-recht">
              <input
                type="checkbox"
                checked={gewaehlt.has(r.schluessel)}
                onChange={(e) =>
                  setGewaehlt((alt) => {
                    const neu = new Set(alt);
                    if (e.target.checked) neu.add(r.schluessel);
                    else neu.delete(r.schluessel);
                    return neu;
                  })
                }
              />
              <span>
                {r.bezeichnung}
                <small className="muted">{r.beschreibung}</small>
              </span>
            </label>
          ))}
          <span className="muted" style={{ fontSize: '0.8rem' }}>
            Ohne Häkchen ist das Amt nur ein Abzeichen.
          </span>
        </fieldset>
      )}
    </Sheet>
  );
}
