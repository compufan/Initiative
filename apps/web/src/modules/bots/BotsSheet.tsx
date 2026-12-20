/**
 * Bots eines Chats: Liste, Vorlagen-Galerie, Assistent „Wenn … / Und … /
 * Dann …“, Wortfilter, Probelauf, Laufprotokoll und Webhook-Adresse.
 *
 * Für Gelegenheitsnutzer gebaut: Jede Regel steht oben als ein deutscher
 * Satz („Jeden Montag um 18:00 sendet der Bot: …“), die Felder darunter
 * ändern genau diesen Satz. Der Probelauf zeigt, was der Bot schreiben
 * würde – ohne zu senden. Die Daten sind schon ein Graph (Knoten mit
 * `weiter`); dieser Assistent baut lineare Ketten, der Knoten-Editor folgt.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AKTION_AUSWAHL,
  AUSLOESER_AUSWAHL,
  BOT_GRENZEN,
  BOT_VORLAGEN,
  PLATZHALTER,
  aktionText,
  neueKennung,
  regelZusammenfassung,
  regelnPruefen,
  wortfilterAnwenden,
  type Aktion,
  type AktionArt,
  type Ausloeser,
  type Bedingung,
  type BotDto,
  type BotLaufDto,
  type BotRegeln,
  type BotTestErgebnis,
  type ConversationDto,
  type FilterAktion,
  type Regel,
  type Wortfilter,
} from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { errorMessage } from '../profile/helpers.js';
import { realtime } from '../../lib/realtime.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { botsApi } from './botsApi.js';
import './bots.css';

interface BotsSheetProps {
  open: boolean;
  conversation: ConversationDto;
  onClose: () => void;
}

type Ansicht =
  | { art: 'liste' }
  | { art: 'galerie' }
  | { art: 'editor'; bot: BotDto | null; vorlage: string | null; name: string; regeln: BotRegeln }
  | { art: 'protokoll'; bot: BotDto };

const TAGE_KURZ = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const FILTER_AKTIONEN: { wert: FilterAktion; label: string }[] = [
  { wert: 'ersetzen', label: 'ersetzen' },
  { wert: 'markieren', label: 'markieren' },
  { wert: 'ausblenden', label: 'ausblenden' },
  { wert: 'blockieren', label: 'blockieren' },
];

function klonen<T>(wert: T): T {
  return JSON.parse(JSON.stringify(wert)) as T;
}

export function BotsSheet({ open, conversation, onClose }: BotsSheetProps) {
  const [bots, setBots] = useState<BotDto[] | null>(null);
  const [ansicht, setAnsicht] = useState<Ansicht>({ art: 'liste' });
  const [loeschen, setLoeschen] = useState<BotDto | null>(null);
  const myId = useMyId();
  const meinRang = conversation.members.find((m) => m.userId === myId)?.role;
  const darfAnlegen = conversation.type === 'direct' || (meinRang && meinRang !== 'member');

  const laden = useCallback(async () => {
    try {
      setBots(await botsApi.liste(conversation.id));
    } catch (error) {
      toast(errorMessage(error, 'Bots konnten nicht geladen werden'), 'error');
    }
  }, [conversation.id]);

  useEffect(() => {
    if (!open) {
      setAnsicht({ art: 'liste' });
      return;
    }
    void laden();
    return realtime.on('bots.updated', ({ conversationId }) => {
      if (conversationId === conversation.id) void laden();
    });
  }, [open, laden, conversation.id]);

  async function umschalten(bot: BotDto) {
    try {
      await botsApi.aendern(bot.id, { aktiv: !bot.aktiv });
      toast(bot.aktiv ? `„${bot.name}“ pausiert` : `„${bot.name}“ läuft wieder`, 'success');
      void laden();
    } catch (error) {
      toast(errorMessage(error, 'Ändern fehlgeschlagen'), 'error');
    }
  }

  async function wegdamit(bot: BotDto) {
    setLoeschen(null);
    try {
      await botsApi.loeschen(bot.id);
      toast(`„${bot.name}“ gelöscht`, 'success');
      void laden();
    } catch (error) {
      toast(errorMessage(error, 'Löschen fehlgeschlagen'), 'error');
    }
  }

  const titel =
    ansicht.art === 'galerie'
      ? 'Bot hinzufügen'
      : ansicht.art === 'editor'
        ? ansicht.bot
          ? `Bot „${ansicht.bot.name}“`
          : 'Neuer Bot'
        : ansicht.art === 'protokoll'
          ? `Protokoll: ${ansicht.bot.name}`
          : 'Bots';

  return (
    <Sheet open={open} onClose={onClose} title={titel}>
      {ansicht.art !== 'liste' && (
        <button
          type="button"
          className="btn btn-ghost btn-sm bot-zurueck"
          onClick={() =>
            setAnsicht(
              ansicht.art === 'editor' && !ansicht.bot ? { art: 'galerie' } : { art: 'liste' },
            )
          }
        >
          ← Zurück
        </button>
      )}

      {ansicht.art === 'liste' && (
        <div className="stack">
          <p className="muted bot-hinweis">
            Bots erledigen Wiederkehrendes: erinnern, begrüßen, abstimmen lassen, würfeln, Wörter
            filtern. Sie laufen auf unserem Server, ohne fremden Code. Jede Bot-Nachricht ist als
            solche gekennzeichnet.
          </p>
          {bots === null && <p className="muted">Lädt …</p>}
          {bots?.length === 0 && <p className="muted">In diesem Chat gibt es noch keine Bots.</p>}
          <ul className="bot-liste" aria-label="Bots in diesem Chat">
            {bots?.map((bot) => {
              const vorlage = BOT_VORLAGEN.find((v) => v.schluessel === bot.vorlage);
              return (
                <li key={bot.id} className="bot-eintrag card">
                  <div className="row bot-eintrag-kopf">
                    <span className="bot-symbol" aria-hidden="true">
                      {vorlage?.symbol ?? '🤖'}
                    </span>
                    <div className="bot-eintrag-text">
                      <strong>{bot.name}</strong>
                      <span className={`bot-status${bot.aktiv ? '' : ' bot-status-aus'}`}>
                        {bot.aktiv ? 'aktiv' : 'pausiert'}
                      </span>
                    </div>
                  </div>
                  {bot.pausiertGrund && <p className="bot-fehler">{bot.pausiertGrund}</p>}
                  {bot.darfVerwalten && bot.regeln && (
                    <ul className="bot-saetze">
                      {bot.regeln.regeln.map((r) => (
                        <li key={r.id}>{regelZusammenfassung(r)}</li>
                      ))}
                      {(bot.regeln.wortfilter?.length ?? 0) + (bot.regeln.schimpfwoerter ? 1 : 0) >
                        0 && <li>Filtert Wörter, bevor eine Nachricht gespeichert wird.</li>}
                    </ul>
                  )}
                  {bot.darfVerwalten && (
                    <div className="row bot-knoepfe">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setAnsicht({
                            art: 'editor',
                            bot,
                            vorlage: bot.vorlage,
                            name: bot.name,
                            regeln: klonen(bot.regeln ?? { version: 1, regeln: [] }),
                          })
                        }
                      >
                        Bearbeiten
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void umschalten(bot)}
                      >
                        {bot.aktiv ? 'Pausieren' : 'Fortsetzen'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setAnsicht({ art: 'protokoll', bot })}
                      >
                        Protokoll
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setLoeschen(bot)}
                      >
                        Löschen
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {darfAnlegen ? (
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={(bots?.length ?? 0) >= BOT_GRENZEN.botsJeChat}
              onClick={() => setAnsicht({ art: 'galerie' })}
            >
              ＋ Bot hinzufügen
            </button>
          ) : (
            <p className="muted bot-hinweis">Bots einrichten können die Admins der Gruppe.</p>
          )}
        </div>
      )}

      {ansicht.art === 'galerie' && (
        <div className="bot-galerie" role="list">
          {BOT_VORLAGEN.map((v) => (
            <button
              key={v.schluessel}
              type="button"
              role="listitem"
              className="bot-vorlage card"
              onClick={() =>
                setAnsicht({
                  art: 'editor',
                  bot: null,
                  vorlage: v.schluessel,
                  name: v.name,
                  regeln: klonen(v.regeln),
                })
              }
            >
              <span className="bot-symbol" aria-hidden="true">
                {v.symbol}
              </span>
              <span className="bot-vorlage-text">
                <strong>{v.titel}</strong>
                <span className="muted">{v.beschreibung}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {ansicht.art === 'editor' && (
        <BotEditor
          conversation={conversation}
          bot={ansicht.bot}
          vorlage={ansicht.vorlage}
          name={ansicht.name}
          regeln={ansicht.regeln}
          onGespeichert={() => {
            setAnsicht({ art: 'liste' });
            void laden();
          }}
        />
      )}

      {ansicht.art === 'protokoll' && <Protokoll bot={ansicht.bot} />}

      {loeschen && (
        <ConfirmDialog
          open
          title={`„${loeschen.name}“ löschen?`}
          description="Regeln, gemerkte Werte und das Protokoll sind danach fort. Nachrichten des Bots bleiben im Chat."
          confirmLabel="Löschen"
          cancelLabel="Behalten"
          danger
          onCancel={() => setLoeschen(null)}
          onConfirm={() => void wegdamit(loeschen)}
        />
      )}
    </Sheet>
  );
}

/* ---------- Protokoll ------------------------------------------------------ */

function Protokoll({ bot }: { bot: BotDto }) {
  const [laeufe, setLaeufe] = useState<BotLaufDto[] | null>(null);
  useEffect(() => {
    botsApi
      .laeufe(bot.id)
      .then(setLaeufe)
      .catch((error: unknown) => toast(errorMessage(error, 'Protokoll nicht verfügbar'), 'error'));
  }, [bot.id]);
  if (laeufe === null) return <p className="muted">Lädt …</p>;
  if (laeufe.length === 0) return <p className="muted">Der Bot ist noch nicht gelaufen.</p>;
  return (
    <ul className="bot-protokoll" aria-label="Letzte Läufe">
      {laeufe.map((l) => (
        <li key={l.id} className={`bot-lauf bot-lauf-${l.ergebnis}`}>
          <span className="bot-lauf-kopf">
            <span aria-hidden="true">
              {l.ergebnis === 'ok' ? '✅' : l.ergebnis === 'fehler' ? '⚠️' : '•'}
            </span>
            <time dateTime={l.createdAt}>{new Date(l.createdAt).toLocaleString('de-DE')}</time>
            <span className="muted">{l.ausloeser}</span>
          </span>
          {l.meldung && <span className="bot-lauf-text">{l.meldung}</span>}
        </li>
      ))}
    </ul>
  );
}

/* ---------- Assistent ------------------------------------------------------ */

interface EditorProps {
  conversation: ConversationDto;
  bot: BotDto | null;
  vorlage: string | null;
  name: string;
  regeln: BotRegeln;
  onGespeichert: () => void;
}

function BotEditor({
  conversation,
  bot,
  vorlage,
  name: startName,
  regeln: start,
  onGespeichert,
}: EditorProps) {
  const [name, setName] = useState(startName);
  const [werk, setWerk] = useState<BotRegeln>(start);
  const [busy, setBusy] = useState(false);
  const [webhook, setWebhook] = useState(bot?.webhookUrl ?? null);
  const fehler = useMemo(() => regelnPruefen(werk), [werk]);
  const filterSichtbar =
    vorlage === 'moderation' || (werk.wortfilter?.length ?? 0) > 0 || Boolean(werk.schimpfwoerter);
  const [filterOffen, setFilterOffen] = useState(filterSichtbar);
  const hatWebhook = werk.regeln.some((r) => r.ausloeser.art === 'webhook');

  function regelSetzen(index: number, regel: Regel) {
    setWerk((alt) => ({ ...alt, regeln: alt.regeln.map((r, i) => (i === index ? regel : r)) }));
  }

  async function speichern() {
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    setBusy(true);
    try {
      if (bot) await botsApi.aendern(bot.id, { name, regeln: werk });
      else await botsApi.anlegen(conversation.id, { name, vorlage, regeln: werk });
      toast(bot ? 'Bot gespeichert' : 'Bot angelegt', 'success');
      onGespeichert();
    } catch (error) {
      toast(errorMessage(error, 'Speichern fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function webhookNeu() {
    if (!bot) return;
    try {
      const neu = await botsApi.webhookNeu(bot.id);
      setWebhook(neu.webhookUrl ?? null);
      toast('Neue Adresse erzeugt – die alte gilt nicht mehr', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Fehlgeschlagen'), 'error');
    }
  }

  return (
    <div className="stack bot-editor">
      <label className="stack bot-feld">
        <span className="bot-label">Name des Bots</span>
        <input
          className="input"
          value={name}
          maxLength={BOT_GRENZEN.name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>

      {werk.regeln.map((regel, index) => (
        <RegelKarte
          key={regel.id}
          regel={regel}
          conversation={conversation}
          name={name}
          werk={werk}
          onChange={(r) => regelSetzen(index, r)}
          onEntfernen={() =>
            setWerk((alt) => ({ ...alt, regeln: alt.regeln.filter((_, i) => i !== index) }))
          }
        />
      ))}
      {werk.regeln.length < BOT_GRENZEN.regeln && (
        <button
          type="button"
          className="btn btn-block"
          onClick={() =>
            setWerk((alt) => ({
              ...alt,
              regeln: [
                ...alt.regeln,
                {
                  id: neueKennung(
                    'r',
                    alt.regeln.map((r) => r.id),
                  ),
                  name: '',
                  ausloeser: { art: 'befehl', befehl: 'befehl' },
                  aktionen: [{ id: 'a1', art: 'senden', text: 'Hallo {name}!' }],
                },
              ],
            }))
          }
        >
          ＋ Weitere Regel
        </button>
      )}

      <details
        className="card bot-filter"
        open={filterOffen}
        onToggle={(e) => setFilterOffen((e.target as HTMLDetailsElement).open)}
      >
        <summary className="bot-label">Wortfilter</summary>
        <WortfilterEditor werk={werk} onChange={setWerk} />
      </details>

      {hatWebhook && (
        <section className="card stack bot-webhook" aria-label="Webhook-Adresse">
          <span className="bot-label">Webhook-Adresse</span>
          {webhook ? (
            <>
              <code className="bot-url">{webhook}</code>
              <p className="muted bot-hinweis">
                Ein anderer Dienst schickt per POST ein JSON-Objekt an diese geheime Adresse, etwa{' '}
                <code>{'{"titel":"Server","text":"down"}'}</code>. Felder stehen als{' '}
                <code>{'{webhook.titel}'}</code> bereit. Wer die Adresse kennt, kann hier posten –
                teile sie nur mit dem Dienst.
              </p>
              <div className="row bot-knoepfe">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void navigator.clipboard
                      ?.writeText(webhook)
                      .then(() => toast('Adresse kopiert', 'success'))
                      .catch(() => toast('Kopieren nicht möglich', 'error'))
                  }
                >
                  Kopieren
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void webhookNeu()}>
                  Neu erzeugen
                </button>
              </div>
            </>
          ) : (
            <p className="muted bot-hinweis">Die geheime Adresse erscheint nach dem Speichern.</p>
          )}
        </section>
      )}

      {fehler && (
        <p className="bot-fehler" role="alert">
          {fehler}
        </p>
      )}
      <button
        type="button"
        className="btn btn-primary btn-block"
        disabled={busy || Boolean(fehler)}
        onClick={() => void speichern()}
      >
        {bot ? 'Speichern' : 'Bot anlegen'}
      </button>
    </div>
  );
}

/* ---------- Eine Regel ----------------------------------------------------- */

interface RegelKarteProps {
  regel: Regel;
  conversation: ConversationDto;
  name: string;
  werk: BotRegeln;
  onChange: (regel: Regel) => void;
  onEntfernen: () => void;
}

function RegelKarte({ regel, conversation, name, werk, onChange, onEntfernen }: RegelKarteProps) {
  const [test, setTest] = useState<BotTestErgebnis | null>(null);
  const [probeText, setProbeText] = useState(
    regel.ausloeser.art === 'befehl' ? `/${regel.ausloeser.befehl}` : '',
  );
  const bedingungen = regel.bedingungen ?? [];

  function aktionSetzen(index: number, aktion: Aktion) {
    onChange({ ...regel, aktionen: regel.aktionen.map((a, i) => (i === index ? aktion : a)) });
  }

  function verschieben(index: number, um: number) {
    const ziel = index + um;
    if (ziel < 0 || ziel >= regel.aktionen.length) return;
    const neu = [...regel.aktionen];
    const [a] = neu.splice(index, 1);
    if (a) neu.splice(ziel, 0, a);
    onChange({ ...regel, aktionen: neu });
  }

  async function probelauf() {
    const fehler = regelnPruefen(werk);
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    try {
      setTest(
        await botsApi.testen(conversation.id, {
          name: name || 'Bot',
          regeln: werk,
          regelId: regel.id,
          text: probeText || undefined,
          webhook: regel.ausloeser.art === 'webhook' ? { titel: 'Test', text: 'Probe' } : undefined,
        }),
      );
    } catch (error) {
      toast(errorMessage(error, 'Probelauf fehlgeschlagen'), 'error');
    }
  }

  const titelId = `bot-regel-${regel.id}`;
  return (
    <section className="card stack bot-regel" aria-labelledby={titelId}>
      <div className="row row-between">
        <input
          id={titelId}
          className="input bot-regel-name"
          aria-label="Name der Regel"
          placeholder="Name der Regel"
          value={regel.name ?? ''}
          maxLength={BOT_GRENZEN.name}
          onChange={(e) => onChange({ ...regel, name: e.target.value })}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label="Regel entfernen"
          data-tipp="Entfernt diese Regel aus dem Bot"
          onClick={onEntfernen}
        >
          🗑️
        </button>
      </div>
      <p className="bot-satz" aria-live="polite">
        {regelZusammenfassung(regel)}
      </p>

      <fieldset className="bot-block">
        <legend className="bot-label">Wenn …</legend>
        <AusloeserFelder
          ausloeser={regel.ausloeser}
          onChange={(a) => onChange({ ...regel, ausloeser: a })}
        />
      </fieldset>

      <fieldset className="bot-block">
        <legend className="bot-label">Und … (optional)</legend>
        {bedingungen.map((b, i) => (
          <div key={i} className="row bot-zeile">
            <BedingungFelder
              bedingung={b}
              onChange={(neu) =>
                onChange({ ...regel, bedingungen: bedingungen.map((x, k) => (k === i ? neu : x)) })
              }
            />
            <button
              type="button"
              className="icon-btn"
              aria-label="Bedingung entfernen"
              data-tipp="Entfernt diese Bedingung"
              onClick={() =>
                onChange({ ...regel, bedingungen: bedingungen.filter((_, k) => k !== i) })
              }
            >
              ✕
            </button>
          </div>
        ))}
        {bedingungen.length < BOT_GRENZEN.bedingungen && (
          <select
            className="select"
            aria-label="Bedingung hinzufügen"
            value=""
            onChange={(e) => {
              const neu = neueBedingung(e.target.value);
              if (neu) onChange({ ...regel, bedingungen: [...bedingungen, neu] });
            }}
          >
            <option value="">＋ Bedingung hinzufügen …</option>
            <option value="absender_admin">nur wenn Admin</option>
            <option value="uhrzeit">nur zu bestimmten Uhrzeiten</option>
            <option value="wochentag">nur an bestimmten Tagen</option>
            <option value="variable">nur wenn Wert gleich …</option>
            <option value="zufall">nur mit Wahrscheinlichkeit …</option>
          </select>
        )}
      </fieldset>

      <fieldset className="bot-block">
        <legend className="bot-label">Dann …</legend>
        <ol className="bot-aktionen">
          {regel.aktionen.map((a, i) => (
            <li key={a.id} className="bot-aktion">
              <div className="row row-between bot-aktion-kopf">
                <span className="bot-aktion-titel">{aktionText(a)}</span>
                <span className="row bot-aktion-knoepfe">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Nach oben"
                    data-tipp="Schritt früher ausführen"
                    disabled={i === 0}
                    onClick={() => verschieben(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Nach unten"
                    data-tipp="Schritt später ausführen"
                    disabled={i === regel.aktionen.length - 1}
                    onClick={() => verschieben(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Schritt entfernen"
                    data-tipp="Entfernt diesen Schritt"
                    disabled={regel.aktionen.length === 1}
                    onClick={() =>
                      onChange({ ...regel, aktionen: regel.aktionen.filter((_, k) => k !== i) })
                    }
                  >
                    ✕
                  </button>
                </span>
              </div>
              <AktionFelder aktion={a} onChange={(neu) => aktionSetzen(i, neu)} />
            </li>
          ))}
        </ol>
        {regel.aktionen.length < BOT_GRENZEN.aktionen && (
          <select
            className="select"
            aria-label="Schritt hinzufügen"
            value=""
            onChange={(e) => {
              const wahl = AKTION_AUSWAHL.find((x) => x.art === e.target.value);
              if (!wahl) return;
              const id = neueKennung(
                'a',
                regel.aktionen.map((a) => a.id),
              );
              onChange({
                ...regel,
                aktionen: [...regel.aktionen, { ...wahl.neu(), id } as Aktion],
              });
            }}
          >
            <option value="">＋ Schritt hinzufügen …</option>
            {AKTION_AUSWAHL.map((x) => (
              <option key={x.art} value={x.art}>
                {x.label}
              </option>
            ))}
          </select>
        )}
      </fieldset>

      <div className="bot-probe stack">
        <span className="bot-label">Ausprobieren (sendet nichts)</span>
        {(regel.ausloeser.art === 'befehl' || regel.ausloeser.art === 'nachricht') && (
          <input
            className="input"
            aria-label="Probenachricht"
            placeholder="Probenachricht, z. B. /würfeln"
            value={probeText}
            onChange={(e) => setProbeText(e.target.value)}
          />
        )}
        <button type="button" className="btn btn-sm" onClick={() => void probelauf()}>
          ▶ Probelauf
        </button>
        {test && (
          <div className="bot-test" role="status">
            {test.fehler && <p className="bot-fehler">{test.fehler}</p>}
            {test.nachrichten.map((n, i) => (
              <p key={i} className="bot-test-blase">
                <span className="bot-kennung">🤖 {name || 'Bot'}</span>
                {n}
              </p>
            ))}
            {test.schritte.length > 0 && (
              <p className="muted bot-hinweis">{test.schritte.join(' · ')}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function neueBedingung(art: string): Bedingung | null {
  switch (art) {
    case 'absender_admin':
      return { art: 'absender_admin', ist: true };
    case 'uhrzeit':
      return { art: 'uhrzeit', von: '08:00', bis: '22:00', zeitzone: 'Europe/Berlin' };
    case 'wochentag':
      return { art: 'wochentag', tage: [1, 2, 3, 4, 5], zeitzone: 'Europe/Berlin' };
    case 'variable':
      return { art: 'variable', name: 'wert', gleich: 'ja' };
    case 'zufall':
      return { art: 'zufall', prozent: 50 };
    default:
      return null;
  }
}

/* ---------- Felder --------------------------------------------------------- */

function Zahl({
  label,
  wert,
  min,
  max,
  onChange,
}: {
  label: string;
  wert: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="bot-feld bot-feld-zahl">
      <span>{label}</span>
      <input
        className="input"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={wert}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
      />
    </label>
  );
}

function Uhrzeit({
  wert,
  onChange,
  label = 'um',
}: {
  wert: string;
  onChange: (s: string) => void;
  label?: string;
}) {
  return (
    <label className="bot-feld bot-feld-zahl">
      <span>{label}</span>
      <input
        className="input"
        type="time"
        value={wert}
        onChange={(e) => onChange(e.target.value || '00:00')}
      />
    </label>
  );
}

function Tage({ tage, onChange }: { tage: number[]; onChange: (t: number[]) => void }) {
  return (
    <div className="bot-tage" role="group" aria-label="Wochentage">
      {TAGE_KURZ.map((t, i) => {
        const nr = i + 1;
        const an = tage.includes(nr);
        return (
          <button
            key={t}
            type="button"
            className="bot-tag"
            aria-pressed={an}
            onClick={() => onChange(an ? tage.filter((x) => x !== nr) : [...tage, nr].sort())}
          >
            {t}
          </button>
        );
      })}
    </div>
  );
}

/** Textfeld mit Platzhalter-Auswahl darunter. */
function TextMitPlatzhaltern({
  label,
  wert,
  onChange,
  zeilen = 3,
}: {
  label: string;
  wert: string;
  onChange: (s: string) => void;
  zeilen?: number;
}) {
  return (
    <div className="stack bot-feld">
      <label className="stack">
        <span>{label}</span>
        <textarea
          className="textarea"
          rows={zeilen}
          maxLength={BOT_GRENZEN.text}
          value={wert}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <select
        className="select bot-platzhalter"
        aria-label={`Platzhalter in „${label}“ einfügen`}
        value=""
        onChange={(e) => {
          if (e.target.value)
            onChange(`${wert}${wert && !wert.endsWith(' ') ? ' ' : ''}${e.target.value}`);
        }}
      >
        <option value="">Platzhalter einfügen …</option>
        {PLATZHALTER.map((p) => (
          <option key={p.name} value={p.name}>
            {p.name} – {p.erklaerung}
          </option>
        ))}
      </select>
    </div>
  );
}

function AusloeserFelder({
  ausloeser: a,
  onChange,
}: {
  ausloeser: Ausloeser;
  onChange: (a: Ausloeser) => void;
}) {
  return (
    <div className="stack">
      <select
        className="select"
        aria-label="Auslöser"
        value={a.art}
        onChange={(e) => {
          const wahl = AUSLOESER_AUSWAHL.find((x) => x.art === e.target.value);
          if (wahl) onChange(wahl.neu());
        }}
      >
        {AUSLOESER_AUSWAHL.map((x) => (
          <option key={x.art} value={x.art}>
            {x.label}
          </option>
        ))}
      </select>
      {a.art === 'befehl' && (
        <label className="bot-feld">
          <span>Befehl</span>
          <span className="row bot-befehl">
            <span aria-hidden="true">/</span>
            <input
              className="input"
              value={a.befehl.replace(/^\//, '')}
              maxLength={32}
              onChange={(e) => onChange({ ...a, befehl: e.target.value.replace(/\s/g, '') })}
            />
          </span>
        </label>
      )}
      {a.art === 'nachricht' && (
        <>
          <label className="bot-feld">
            <span>Wort oder Ausdruck (* und ? als Platzhalter)</span>
            <input
              className="input"
              value={a.muster}
              maxLength={BOT_GRENZEN.muster}
              onChange={(e) => onChange({ ...a, muster: e.target.value })}
            />
          </label>
          <select
            className="select"
            aria-label="Vergleich"
            value={a.modus ?? 'enthaelt'}
            onChange={(e) => onChange({ ...a, modus: e.target.value as typeof a.modus })}
          >
            <option value="wort">als ganzes Wort</option>
            <option value="enthaelt">irgendwo enthalten</option>
            <option value="beginnt">am Anfang</option>
            <option value="genau">genau die ganze Nachricht</option>
          </select>
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={a.grossKlein ?? false}
              onChange={(e) => onChange({ ...a, grossKlein: e.target.checked })}
            />
            Groß-/Kleinschreibung beachten
          </label>
        </>
      )}
      {a.art === 'zeitplan' && (
        <>
          <select
            className="select"
            aria-label="Wie oft"
            value={a.rhythmus}
            onChange={(e) => onChange({ ...a, rhythmus: e.target.value as typeof a.rhythmus })}
          >
            <option value="taeglich">täglich</option>
            <option value="woechentlich">wöchentlich</option>
            <option value="monatlich">monatlich</option>
            <option value="einmalig">einmalig</option>
          </select>
          {a.rhythmus === 'woechentlich' && (
            <Tage tage={a.wochentage ?? []} onChange={(t) => onChange({ ...a, wochentage: t })} />
          )}
          {a.rhythmus === 'monatlich' && (
            <Zahl
              label="am Tag"
              wert={a.tagImMonat ?? 1}
              min={1}
              max={31}
              onChange={(n) => onChange({ ...a, tagImMonat: n })}
            />
          )}
          {a.rhythmus === 'einmalig' && (
            <label className="bot-feld bot-feld-zahl">
              <span>am</span>
              <input
                className="input"
                type="date"
                value={a.datum ?? ''}
                onChange={(e) => onChange({ ...a, datum: e.target.value })}
              />
            </label>
          )}
          <Uhrzeit wert={a.uhrzeit} onChange={(u) => onChange({ ...a, uhrzeit: u })} />
        </>
      )}
      {(a.art === 'monatsende' || a.art === 'geburtstag') && (
        <Uhrzeit wert={a.uhrzeit} onChange={(u) => onChange({ ...a, uhrzeit: u })} />
      )}
      {a.art === 'geburtstag' && (
        <p className="muted bot-hinweis">Nur wer seinen Geburtstag im Profil eingetragen hat.</p>
      )}
      {a.art === 'termin_naht' && (
        <Zahl
          label="Minuten vorher"
          wert={a.minuten ?? 60}
          min={5}
          max={10080}
          onChange={(n) => onChange({ ...a, minuten: n })}
        />
      )}
      {a.art === 'spam' && (
        <div className="row bot-zeile">
          <Zahl
            label="Nachrichten"
            wert={a.anzahl}
            min={2}
            max={100}
            onChange={(n) => onChange({ ...a, anzahl: n })}
          />
          <Zahl
            label="in Sekunden"
            wert={a.sekunden}
            min={5}
            max={600}
            onChange={(n) => onChange({ ...a, sekunden: n })}
          />
        </div>
      )}
    </div>
  );
}

function BedingungFelder({
  bedingung: b,
  onChange,
}: {
  bedingung: Bedingung;
  onChange: (b: Bedingung) => void;
}) {
  switch (b.art) {
    case 'absender_admin':
      return (
        <select
          className="select"
          aria-label="Admin"
          value={b.ist === false ? 'nein' : 'ja'}
          onChange={(e) => onChange({ ...b, ist: e.target.value === 'ja' })}
        >
          <option value="ja">die Person ist Admin</option>
          <option value="nein">die Person ist kein Admin</option>
        </select>
      );
    case 'uhrzeit':
      return (
        <div className="row bot-zeile">
          <Uhrzeit label="von" wert={b.von} onChange={(v) => onChange({ ...b, von: v })} />
          <Uhrzeit label="bis" wert={b.bis} onChange={(v) => onChange({ ...b, bis: v })} />
        </div>
      );
    case 'wochentag':
      return <Tage tage={b.tage} onChange={(t) => onChange({ ...b, tage: t })} />;
    case 'variable':
      return (
        <div className="row bot-zeile">
          <input
            className="input"
            aria-label="Variable"
            value={b.name}
            onChange={(e) => onChange({ ...b, name: e.target.value })}
          />
          <span>=</span>
          <input
            className="input"
            aria-label="Wert"
            value={b.gleich}
            onChange={(e) => onChange({ ...b, gleich: e.target.value })}
          />
        </div>
      );
    case 'zufall':
      return (
        <Zahl
          label="Wahrscheinlichkeit %"
          wert={b.prozent}
          min={0}
          max={100}
          onChange={(n) => onChange({ ...b, prozent: n })}
        />
      );
  }
}

function AktionFelder({ aktion: a, onChange }: { aktion: Aktion; onChange: (a: Aktion) => void }) {
  const setze = (teil: Partial<AktionArt>) => onChange({ ...a, ...teil } as Aktion);
  switch (a.art) {
    case 'senden':
    case 'antworten':
    case 'erinnern':
      return (
        <div className="stack">
          <TextMitPlatzhaltern label="Text" wert={a.text} onChange={(t) => setze({ text: t })} />
          {a.art === 'erinnern' && (
            <Zahl
              label="nach Minuten"
              wert={a.inMinuten}
              min={1}
              max={525600}
              onChange={(n) => setze({ inMinuten: n })}
            />
          )}
        </div>
      );
    case 'reagieren':
      return (
        <label className="bot-feld bot-feld-zahl">
          <span>Emoji</span>
          <input
            className="input"
            value={a.emoji}
            maxLength={16}
            onChange={(e) => setze({ emoji: e.target.value })}
          />
        </label>
      );
    case 'umfrage':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label="Frage"
            wert={a.frage}
            zeilen={2}
            onChange={(t) => setze({ frage: t })}
          />
          <label className="stack bot-feld">
            <span>Antworten (eine je Zeile)</span>
            <textarea
              className="textarea"
              rows={3}
              value={a.optionen.join('\n')}
              onChange={(e) =>
                setze({ optionen: e.target.value.split('\n').slice(0, BOT_GRENZEN.optionen) })
              }
            />
          </label>
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={a.mehrfach ?? false}
              onChange={(e) => setze({ mehrfach: e.target.checked })}
            />
            Mehrere Antworten erlaubt
          </label>
          <Zahl
            label="endet nach Stunden"
            wert={a.endetNachStunden ?? 24}
            min={1}
            max={720}
            onChange={(n) => setze({ endetNachStunden: n })}
          />
        </div>
      );
    case 'termin':
      return (
        <div className="stack">
          <label className="bot-feld">
            <span>Titel</span>
            <input
              className="input"
              value={a.titel}
              maxLength={200}
              onChange={(e) => setze({ titel: e.target.value })}
            />
          </label>
          <div className="row bot-zeile">
            <Zahl
              label="in Tagen"
              wert={a.inTagen ?? 0}
              min={0}
              max={365}
              onChange={(n) => setze({ inTagen: n })}
            />
            <Uhrzeit wert={a.uhrzeit} onChange={(u) => setze({ uhrzeit: u })} />
          </div>
        </div>
      );
    case 'markieren':
      return (
        <label className="bot-feld">
          <span>Grund (optional)</span>
          <input
            className="input"
            value={a.grund ?? ''}
            maxLength={200}
            onChange={(e) => setze({ grund: e.target.value || null })}
          />
        </label>
      );
    case 'langsamer_modus':
      return (
        <div className="row bot-zeile">
          <Zahl
            label="Sekunden Abstand"
            wert={a.sekunden}
            min={5}
            max={3600}
            onChange={(n) => setze({ sekunden: n })}
          />
          <Zahl
            label="für Minuten"
            wert={a.minuten}
            min={1}
            max={1440}
            onChange={(n) => setze({ minuten: n })}
          />
        </div>
      );
    case 'warten':
      return (
        <div className="stack">
          <TextMitPlatzhaltern
            label="Frage"
            wert={a.frage}
            zeilen={2}
            onChange={(t) => setze({ frage: t })}
          />
          <div className="row bot-zeile">
            <label className="bot-feld">
              <span>Antwort merken als</span>
              <input
                className="input"
                value={a.variable}
                maxLength={40}
                onChange={(e) => setze({ variable: e.target.value })}
              />
            </label>
            <Zahl
              label="Sekunden Zeit"
              wert={a.sekunden ?? 600}
              min={10}
              max={86400}
              onChange={(n) => setze({ sekunden: n })}
            />
          </div>
          <p className="muted bot-hinweis">
            Später als {`{wert:${a.variable || 'name'}}`} verwendbar.
          </p>
        </div>
      );
    case 'merken':
    case 'zaehlen':
      return (
        <div className="row bot-zeile">
          <label className="bot-feld">
            <span>Variable</span>
            <input
              className="input"
              value={a.name}
              maxLength={40}
              onChange={(e) => setze({ name: e.target.value })}
            />
          </label>
          {a.art === 'merken' ? (
            <label className="bot-feld">
              <span>Wert</span>
              <input
                className="input"
                value={a.wert}
                maxLength={500}
                onChange={(e) => setze({ wert: e.target.value })}
              />
            </label>
          ) : (
            <Zahl
              label="um"
              wert={a.um ?? 1}
              min={-1000}
              max={1000}
              onChange={(n) => setze({ um: n })}
            />
          )}
          <select
            className="select"
            aria-label="Für wen"
            value={a.bereich ?? 'chat'}
            onChange={(e) => setze({ bereich: e.target.value as 'chat' | 'person' })}
          >
            <option value="chat">für den Chat</option>
            <option value="person">je Person</option>
          </select>
        </div>
      );
    case 'liste':
      return (
        <div className="row bot-zeile">
          <label className="bot-feld">
            <span>Liste</span>
            <input
              className="input"
              value={a.name}
              maxLength={40}
              onChange={(e) => setze({ name: e.target.value })}
            />
          </label>
          <select
            className="select"
            aria-label="Was tun"
            value={a.tun}
            onChange={(e) => setze({ tun: e.target.value as typeof a.tun })}
          >
            <option value="eintragen">Person eintragen</option>
            <option value="austragen">Person austragen</option>
            <option value="zeigen">Liste zeigen</option>
            <option value="leeren">Liste leeren</option>
          </select>
        </div>
      );
    case 'wuerfeln':
    case 'zufall':
    case 'ausgaben':
      return (
        <div className="stack">
          {a.art === 'wuerfeln' && (
            <Zahl
              label="Seiten"
              wert={a.seiten ?? 6}
              min={2}
              max={1000}
              onChange={(n) => setze({ seiten: n })}
            />
          )}
          {a.art === 'zufall' && (
            <label className="stack bot-feld">
              <span>Möglichkeiten (eine je Zeile; leer = ein Mitglied)</span>
              <textarea
                className="textarea"
                rows={3}
                value={(a.optionen ?? []).join('\n')}
                onChange={(e) =>
                  setze({
                    optionen: e.target.value
                      .split('\n')
                      .filter((x, i, l) => x.trim() || i < l.length - 1),
                  })
                }
              />
            </label>
          )}
          <TextMitPlatzhaltern
            label={a.art === 'ausgaben' ? 'Text (leer = Standard)' : 'Text mit {ergebnis}'}
            wert={a.text ?? ''}
            zeilen={2}
            onChange={(t) => setze({ text: t || null })}
          />
        </div>
      );
    case 'http':
      return (
        <div className="stack">
          <label className="bot-feld">
            <span>Adresse (nur vom Betreiber freigegebene Ziele)</span>
            <input
              className="input"
              type="url"
              value={a.url}
              maxLength={500}
              onChange={(e) => setze({ url: e.target.value })}
            />
          </label>
          <TextMitPlatzhaltern
            label="Text"
            wert={a.text ?? ''}
            zeilen={2}
            onChange={(t) => setze({ text: t || null })}
          />
        </div>
      );
    case 'ausblenden':
    case 'verzweigen':
      return null;
  }
}

/* ---------- Wortfilter ----------------------------------------------------- */

function WortfilterEditor({
  werk,
  onChange,
}: {
  werk: BotRegeln;
  onChange: (w: BotRegeln) => void;
}) {
  const filter = werk.wortfilter ?? [];
  const [probe, setProbe] = useState('');
  const vorschau = probe ? wortfilterAnwenden(probe, filter) : null;

  function setze(index: number, teil: Partial<Wortfilter>) {
    onChange({ ...werk, wortfilter: filter.map((f, i) => (i === index ? { ...f, ...teil } : f)) });
  }

  return (
    <div className="stack">
      <p className="muted bot-hinweis">
        Greift, bevor eine Nachricht gespeichert wird: Ersetzte Wörter stehen nie im Verlauf,
        blockierte Nachrichten werden gar nicht gesendet. Die Blase zeigt „bearbeitet durch
        Bot-Filter“.
      </p>
      <label className="row bot-haken">
        <input
          type="checkbox"
          checked={Boolean(werk.schimpfwoerter)}
          onChange={(e) =>
            onChange({ ...werk, schimpfwoerter: e.target.checked ? { aktion: 'ersetzen' } : null })
          }
        />
        Eingebaute Schimpfwortliste (Deutsch/Englisch)
      </label>
      {werk.schimpfwoerter && (
        <select
          className="select"
          aria-label="Was mit Schimpfwörtern passiert"
          value={werk.schimpfwoerter.aktion}
          onChange={(e) =>
            onChange({ ...werk, schimpfwoerter: { aktion: e.target.value as FilterAktion } })
          }
        >
          {FILTER_AKTIONEN.map((f) => (
            <option key={f.wert} value={f.wert}>
              Schimpfwörter {f.label}
            </option>
          ))}
        </select>
      )}
      <ul className="bot-filterliste" aria-label="Eigene Wörter">
        {filter.map((f, i) => (
          <li key={i} className="bot-filtereintrag stack">
            <div className="row bot-zeile">
              <input
                className="input"
                aria-label="Wort oder Ausdruck"
                placeholder="Wort oder Ausdruck"
                value={f.muster}
                maxLength={BOT_GRENZEN.muster}
                onChange={(e) => setze(i, { muster: e.target.value })}
              />
              <select
                className="select"
                aria-label="Aktion"
                value={f.aktion}
                onChange={(e) => setze(i, { aktion: e.target.value as FilterAktion })}
              >
                {FILTER_AKTIONEN.map((a) => (
                  <option key={a.wert} value={a.wert}>
                    {a.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="icon-btn"
                aria-label="Eintrag entfernen"
                data-tipp="Entfernt dieses Wort aus dem Filter"
                onClick={() => onChange({ ...werk, wortfilter: filter.filter((_, k) => k !== i) })}
              >
                ✕
              </button>
            </div>
            {f.aktion === 'ersetzen' && (
              <input
                className="input"
                aria-label="Ersetzen durch"
                placeholder="Ersetzen durch (leer = ***)"
                value={f.ersatz ?? ''}
                maxLength={BOT_GRENZEN.muster}
                onChange={(e) => setze(i, { ersatz: e.target.value || null })}
              />
            )}
            <div className="row bot-zeile">
              <label className="row bot-haken">
                <input
                  type="checkbox"
                  checked={f.ganzesWort ?? true}
                  onChange={(e) => setze(i, { ganzesWort: e.target.checked })}
                />
                nur ganze Wörter
              </label>
              <label className="row bot-haken">
                <input
                  type="checkbox"
                  checked={f.grossKlein ?? false}
                  onChange={(e) => setze(i, { grossKlein: e.target.checked })}
                />
                Groß/Klein beachten
              </label>
            </div>
          </li>
        ))}
      </ul>
      {filter.length < BOT_GRENZEN.wortfilter && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            onChange({
              ...werk,
              wortfilter: [...filter, { muster: '', aktion: 'ersetzen', ganzesWort: true }],
            })
          }
        >
          ＋ Wort hinzufügen
        </button>
      )}
      {filter.length > 0 && (
        <label className="stack bot-feld">
          <span>Probetext</span>
          <input
            className="input"
            value={probe}
            placeholder="Probiere einen Satz aus"
            onChange={(e) => setProbe(e.target.value)}
          />
          {vorschau && (
            <span className="bot-hinweis" role="status">
              {vorschau.aktion === null
                ? 'Kein Treffer.'
                : vorschau.aktion === 'blockieren'
                  ? 'Würde nicht gesendet.'
                  : vorschau.aktion === 'ausblenden'
                    ? 'Würde ausgeblendet.'
                    : `${vorschau.aktion === 'markieren' ? 'Markiert: ' : ''}${vorschau.text}`}
            </span>
          )}
        </label>
      )}
    </div>
  );
}
