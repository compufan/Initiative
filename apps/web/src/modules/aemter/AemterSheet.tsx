import { LangText } from '../../components/LangText.js';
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
import { tr } from '../../lib/sprache.js';

function fehlertext(fehler: unknown, sonst: string): string {
  if (fehler instanceof ApiError && fehler.isOffline) return tr('Keine Verbindung');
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
      toast(fehlertext(fehler, tr('Das Amt wurde nicht angelegt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  function aufloesen(amt: AmtDto) {
    const wer = amt.inhaber.length > 0 ? tr(' Wer es hat, verliert es.') : '';
    if (!window.confirm(tr('Das Amt „{amtText}“ auflösen?{wer}', { amtText: amtText(amt), wer })))
      return;
    void ausfuehren(
      () => aemterApi.aufloesen(chat.id, amt.id),
      tr('Das Amt wurde nicht aufgelöst'),
    );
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
    <Sheet open={open} onClose={onClose} title={tr('Ämter')}>
      <div className="stack" data-testid="aemter-sheet">
        <LangText className="muted" style={{ fontSize: '0.85rem' }}>
          {tr(
            'Ein Amt gibt genau die Rechte, die seine Aufgabe braucht – Kasse, Protokoll, Dienstpläne, Inventar oder Termine. Es macht niemanden zum Admin: Mitglieder entfernen oder fremde Nachrichten löschen bleibt den Admins.',
          )}
        </LangText>
        {!daten && <p className="muted">{tr('Ämter werden geladen …')}</p>}
        {daten && aemter.length === 0 && (
          <p className="muted">
            {darf
              ? tr('Noch keine Ämter. Leg unten eins aus einer Vorlage an oder ein eigenes.')
              : tr('In dieser Gruppe gibt es noch keine Ämter.')}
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
                      {tr('Bearbeiten')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() => aufloesen(amt)}
                    >
                      {tr('Auflösen')}
                    </button>
                  </>
                )}
              </div>
              <span className="muted" style={{ fontSize: '0.8rem' }}>
                {amt.rechte.length > 0
                  ? tr('Darf: {map}', {
                      map: amt.rechte.map((r) => rechteText.get(r) ?? r).join(', '),
                    })
                  : tr('Nur ein Abzeichen, keine zusätzlichen Rechte')}
              </span>
              <div className="amt-inhaber">
                {amt.inhaber.length === 0 && <span className="muted">{tr('Noch niemand')}</span>}
                {amt.inhaber.map((id) => {
                  const m = chat.members.find((x) => x.userId === id);
                  if (!m) return null;
                  const name = memberName(m);
                  const weg = darf || id === myId;
                  return (
                    <span key={id} className="amt-person">
                      <Avatar name={name} id={id} url={m.user.avatarUrl} size={22} />
                      {id === myId ? tr('{name} (du)', { name }) : name}
                      {weg && (
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={busy}
                          aria-label={
                            id === myId
                              ? tr('Amt {name} abgeben', { name: amt.name })
                              : tr('{name}: Amt {name2} entziehen', { name, name2: amt.name })
                          }
                          onClick={() =>
                            void ausfuehren(
                              () => aemterApi.entziehen(chat.id, amt.id, id),
                              tr('Das hat nicht geklappt'),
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
                  aria-label={tr('{name} vergeben an', { name: amt.name })}
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    const person = e.target.value;
                    if (person) {
                      void ausfuehren(
                        () => aemterApi.vergeben(chat.id, amt.id, person),
                        tr('Das Amt wurde nicht vergeben'),
                      );
                    }
                  }}
                >
                  <option value="">{tr('＋ Vergeben an …')}</option>
                  {frei.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.userId === myId
                        ? tr('{memberName} (du)', { memberName: memberName(m) })
                        : `${memberName(m)}`}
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
                <span className="msg-info-label">{tr('Aus einer Vorlage')}</span>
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
              {tr('＋ Eigenes Amt')}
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
      toast(fehlertext(e, tr('Das Amt wurde nicht gespeichert')), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={amt ? tr('Amt bearbeiten') : tr('Eigenes Amt')}
      actions={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {tr('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void speichern()}
          >
            {amt ? tr('Speichern') : tr('Amt anlegen')}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="amt-name">{tr('Name')}</label>
        <input
          id="amt-name"
          className="input"
          value={name}
          maxLength={NAME_MAX}
          placeholder={tr('z. B. Vorsitz, Thekenwart, Pressewart')}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="amt-emoji">{tr('Emoji')}</label>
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
              aria-label={tr('Emoji {e}', { e })}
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
          {tr('Die Rechte einer Vorlage stehen fest. Für andere Rechte leg ein eigenes Amt an.')}
        </p>
      ) : (
        <fieldset className="amt-rechte">
          <legend className="msg-info-label">{tr('Rechte des Amts')}</legend>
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
            {tr('Ohne Häkchen ist das Amt nur ein Abzeichen.')}
          </span>
        </fieldset>
      )}
    </Sheet>
  );
}
