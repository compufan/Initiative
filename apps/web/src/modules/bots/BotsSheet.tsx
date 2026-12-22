/**
 * Bots eines Chats: Liste, Vorlagen-Galerie, Assistent „Wenn … / Und … /
 * Dann …“, Wortfilter, Probelauf, Laufprotokoll und Webhook-Adresse.
 *
 * Für Gelegenheitsnutzer gebaut: Jede Regel steht oben als ein deutscher
 * Satz („Jeden Montag um 18:00 sendet der Bot: …“), die Felder darunter
 * ändern genau diesen Satz. Der Probelauf zeigt, was der Bot schreiben
 * würde – ohne zu senden. Die Daten sind ein Graph (Knoten mit `weiter`);
 * der Assistent baut lineare Ketten, der Knoten-Editor (`KnotenEditor.tsx`)
 * dieselbe Regel als verbindbare Kästchen – umschaltbar je Regel, der
 * Assistent aber nur, solange die Regel linear ist.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AKTION_AUSWAHL,
  BOT_GRENZEN,
  BOT_VORLAGEN,
  aktionText,
  botDatei,
  botDateiLesen,
  neueKennung,
  regelIstLinear,
  regelZusammenfassung,
  regelnPruefen,
  wortfilterAnwenden,
  type Aktion,
  type AktionArt,
  type Ausloeser,
  type Bedingung,
  type BotDatei,
  type BotDto,
  type BotLaufDto,
  type BotRegeln,
  type BotTestErgebnis,
  type ConversationDto,
  type FilterAktion,
  type Regel,
  type Teilablauf,
  type Wortfilter,
} from '@initiative/shared';
import { BotTeilablaeufe } from './FelderFrei.js';
import { Sheet } from '../../components/Sheet.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { errorMessage } from '../profile/helpers.js';
import { realtime } from '../../lib/realtime.js';
import { useMyId } from '../../state/session.js';
import { useChat } from '../../state/chat.js';
import { conversationTitle } from '../messenger/helpers.js';
import { toast } from '../../state/ui.js';
import { botsApi } from './botsApi.js';
import {
  AktionFelder,
  AusloeserFelder,
  BEDINGUNG_AUSWAHL,
  BedingungFelder,
  BotMitglieder,
  neueBedingung,
} from './Felder.js';
import { KnotenEditor } from './KnotenEditor.js';
import { BotsAnleitung } from './BotsAnleitung.js';
import { ANLEITUNG_TITEL } from './anleitung.js';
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
  | { art: 'protokoll'; bot: BotDto }
  | { art: 'anleitung' };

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
  const [kopie, setKopie] = useState<BotDto | null>(null);
  const [einfuhr, setEinfuhr] = useState<{ datei: BotDatei; ziel: string } | null>(null);
  const myId = useMyId();
  const alleChats = useChat((s) => s.conversations);
  // Ziele zum Kopieren: andere Chats, in denen ich Bots verwalten darf
  // (dieselbe Regel wie der Server: Einzelchat oder Admin/Inhaber).
  const ziele = useMemo(
    () =>
      alleChats.filter(
        (c) =>
          c.id !== conversation.id &&
          (c.type === 'direct' ||
            (c.members.find((m) => m.userId === myId)?.role ?? 'member') !== 'member'),
      ),
    [alleChats, conversation.id, myId],
  );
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

  async function kopieren(bot: BotDto, ziel: string) {
    setKopie(null);
    try {
      await botsApi.kopieren(bot.id, ziel);
      const name = alleChats.find((c) => c.id === ziel);
      toast(
        `„${bot.name}“ kopiert${name ? ` nach „${conversationTitle(name, myId ?? '')}“` : ''}`,
        'success',
      );
    } catch (error) {
      toast(errorMessage(error, 'Kopieren fehlgeschlagen'), 'error');
    }
  }

  function exportieren(bot: BotDto) {
    if (!bot.regeln) return;
    const datei = botDatei({ name: bot.name, vorlage: bot.vorlage, regeln: bot.regeln });
    const blob = new Blob([JSON.stringify(datei, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bot.name.replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'bot'}.bot.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function dateiGewaehlt(datei: File | undefined) {
    if (!datei) return;
    if (datei.size > 512 * 1024) {
      toast('Datei zu gross (höchstens 512 KB)', 'error');
      return;
    }
    const gelesen = botDateiLesen(await datei.text());
    if (!gelesen.ok) {
      toast(`Import nicht möglich: ${gelesen.fehler}`, 'error');
      return;
    }
    // Darf ich hier keine Bots anlegen, steht der erste andere Chat vorn – so
    // wie es die Auswahl zeigt; sonst ginge der Import still an diesen Chat.
    setEinfuhr({
      datei: gelesen.datei,
      ziel: darfAnlegen ? conversation.id : (ziele[0]?.id ?? conversation.id),
    });
  }

  async function importieren() {
    if (!einfuhr) return;
    try {
      const { datei, ziel } = einfuhr;
      await botsApi.anlegen(ziel, {
        name: datei.name,
        vorlage: datei.vorlage,
        regeln: datei.regeln,
      });
      toast(`„${datei.name}“ importiert`, 'success');
      setEinfuhr(null);
      if (ziel === conversation.id) void laden();
    } catch (error) {
      toast(errorMessage(error, 'Import fehlgeschlagen'), 'error');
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
          : ansicht.art === 'anleitung'
            ? ANLEITUNG_TITEL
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
          <div className="row bot-kopfzeile">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAnsicht({ art: 'anleitung' })}
            >
              ❓ Anleitung
            </button>
          </div>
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
                        className="btn btn-sm"
                        aria-expanded={kopie?.id === bot.id}
                        onClick={() => setKopie(kopie?.id === bot.id ? null : bot)}
                      >
                        In anderen Chat kopieren
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => exportieren(bot)}>
                        Als Datei exportieren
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
                  {kopie?.id === bot.id && (
                    <div className="stack bot-kopie" role="group" aria-label="Ziel-Chat wählen">
                      {ziele.length === 0 ? (
                        <p className="muted bot-hinweis">
                          Kein anderer Chat, in dem du Bots verwalten darfst.
                        </p>
                      ) : (
                        <select
                          className="select"
                          aria-label="Ziel-Chat"
                          value=""
                          onChange={(e) => e.target.value && void kopieren(bot, e.target.value)}
                        >
                          <option value="">Kopieren nach …</option>
                          {ziele.map((c) => (
                            <option key={c.id} value={c.id}>
                              {conversationTitle(c, myId ?? '')}
                            </option>
                          ))}
                        </select>
                      )}
                      <p className="muted bot-hinweis">
                        Kopiert Name, Regeln und Wortfilter als neuen Bot – ohne gemerkte Werte,
                        Listen und Protokoll, mit neuer Webhook-Adresse.
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {einfuhr && (
            <section className="card stack bot-einfuhr" aria-label="Bot importieren">
              <span className="bot-label">Import: „{einfuhr.datei.name}“</span>
              <ul className="bot-saetze">
                {einfuhr.datei.regeln.regeln.map((r) => (
                  <li key={r.id}>{regelZusammenfassung(r)}</li>
                ))}
                {(einfuhr.datei.regeln.teilablaeufe?.length ?? 0) > 0 && (
                  <li>{einfuhr.datei.regeln.teilablaeufe!.length} Teilablauf/-abläufe</li>
                )}
              </ul>
              <label className="bot-feld">
                <span>In diesen Chat</span>
                <select
                  className="select"
                  aria-label="Ziel-Chat für den Import"
                  value={einfuhr.ziel}
                  onChange={(e) => setEinfuhr({ ...einfuhr, ziel: e.target.value })}
                >
                  {darfAnlegen && (
                    <option value={conversation.id}>
                      {conversationTitle(conversation, myId ?? '')} (dieser Chat)
                    </option>
                  )}
                  {ziele.map((c) => (
                    <option key={c.id} value={c.id}>
                      {conversationTitle(c, myId ?? '')}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted bot-hinweis">
                Es entsteht ein neuer Bot – ohne gemerkte Werte, mit neuer Webhook-Adresse.
              </p>
              <div className="row bot-knoepfe">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void importieren()}
                >
                  Importieren
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setEinfuhr(null)}>
                  Abbrechen
                </button>
              </div>
            </section>
          )}
          {(darfAnlegen || ziele.length > 0) && (
            <label className="btn btn-block bot-datei-waehlen">
              Bot aus Datei importieren …
              <input
                type="file"
                accept="application/json,.json"
                hidden
                aria-label="Bot-Datei wählen"
                onChange={(e) => {
                  void dateiGewaehlt(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          )}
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

      {ansicht.art === 'anleitung' && <BotsAnleitung ebene={3} />}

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
  // Fehler aus dem Knoten-Editor (nicht verbundene Kästchen u. a.), die das
  // Schema der Regel nicht sieht – sie sperren das Speichern genauso.
  const [graphFehler, setGraphFehler] = useState<Record<string, string | null>>({});
  const fehler = useMemo(() => {
    // Nur Fehler von Regeln und Teilabläufen, die es noch gibt: Eine entfernte
    // Regel meldet sich nie wieder ab, und ihr letzter Fehler sperrte sonst das
    // Speichern für immer.
    const da = new Set([
      ...werk.regeln.map((r) => r.id),
      ...(werk.teilablaeufe ?? []).map((t) => `teil:${t.id}`),
    ]);
    return (
      regelnPruefen(werk) ??
      Object.entries(graphFehler).find(([schluessel, f]) => da.has(schluessel) && f)?.[1] ??
      null
    );
  }, [werk, graphFehler]);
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

  const mitglieder = useMemo(
    () =>
      conversation.members.map((m) => ({
        id: m.userId,
        name: m.nickname || m.user.displayName || m.user.username,
      })),
    [conversation.members],
  );

  const teile = useMemo(
    () => (werk.teilablaeufe ?? []).map((t) => ({ id: t.id, name: t.name })),
    [werk.teilablaeufe],
  );
  function teilSetzen(index: number, t: Teilablauf | null) {
    setWerk((alt) => {
      const liste = [...(alt.teilablaeufe ?? [])];
      if (t) liste[index] = t;
      else liste.splice(index, 1);
      const { teilablaeufe: _t, ...rest } = alt;
      return liste.length > 0 ? { ...rest, teilablaeufe: liste } : rest;
    });
  }

  return (
    <BotMitglieder.Provider value={mitglieder}>
      <BotTeilablaeufe.Provider value={teile}>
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
              onGraphFehler={(f) =>
                setGraphFehler((alt) => (alt[regel.id] === f ? alt : { ...alt, [regel.id]: f }))
              }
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

          <details className="card bot-teile" open={(werk.teilablaeufe?.length ?? 0) > 0}>
            <summary className="bot-label">Teilabläufe ({werk.teilablaeufe?.length ?? 0})</summary>
            <p className="muted bot-hinweis">
              Wiederverwendbare Abläufe ohne Auslöser – aufrufen mit „Teilablauf ausführen“ oder je
              Eintrag in „Für jeden“. Höchstens {BOT_GRENZEN.teilablaeufe}, höchstens{' '}
              {BOT_GRENZEN.teilTiefe} Ebenen tief, kein Warten und keine Verzögerung.
            </p>
            {(werk.teilablaeufe ?? []).map((t, i) => (
              <TeilablaufKarte
                key={t.id}
                teil={t}
                onChange={(neu) => teilSetzen(i, neu)}
                onGraphFehler={(f) =>
                  setGraphFehler((alt) =>
                    alt[`teil:${t.id}`] === f ? alt : { ...alt, [`teil:${t.id}`]: f },
                  )
                }
                onEntfernen={() => teilSetzen(i, null)}
              />
            ))}
            {(werk.teilablaeufe?.length ?? 0) < BOT_GRENZEN.teilablaeufe && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const id = neueKennung(
                    't',
                    (werk.teilablaeufe ?? []).map((t) => t.id),
                  );
                  teilSetzen(werk.teilablaeufe?.length ?? 0, {
                    id,
                    name: `Teilablauf ${id.slice(1)}`,
                    aktionen: [{ id: 'a1', art: 'senden', text: 'Hallo aus dem Teilablauf' }],
                    kanten: [{ von: '@start', nach: 'a1' }],
                  });
                }}
              >
                ＋ Teilablauf
              </button>
            )}
          </details>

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
                    Ein anderer Dienst schickt per POST ein JSON-Objekt an diese geheime Adresse,
                    etwa <code>{'{"titel":"Server","text":"down"}'}</code>. Felder stehen als{' '}
                    <code>{'{webhook.titel}'}</code> bereit. Wer die Adresse kennt, kann hier posten
                    – teile sie nur mit dem Dienst.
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
                <p className="muted bot-hinweis">
                  Die geheime Adresse erscheint nach dem Speichern.
                </p>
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
      </BotTeilablaeufe.Provider>
    </BotMitglieder.Provider>
  );
}

/* ---------- Ein Teilablauf ------------------------------------------------- */

function TeilablaufKarte({
  teil,
  onChange,
  onGraphFehler,
  onEntfernen,
}: {
  teil: Teilablauf;
  onChange: (t: Teilablauf) => void;
  onGraphFehler: (f: string | null) => void;
  onEntfernen: () => void;
}) {
  // Als Regel ohne echten Auslöser – der Start-Knoten ist nur der Anfang.
  const regel = useMemo<Regel>(
    () => ({
      id: teil.id,
      ausloeser: { art: 'webhook' },
      aktionen: teil.aktionen,
      kanten: teil.kanten,
      ...(teil.lagen?.ausloeser ? { lagen: { ausloeser: teil.lagen.ausloeser } } : {}),
    }),
    // Nur beim Öffnen: Danach führt der Editor selbst Buch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teil.id],
  );
  const aktuell = useMemo(() => teil, [teil]);
  return (
    <section className="card stack bot-teil" aria-label={`Teilablauf ${teil.name}`}>
      <div className="row bot-zeile">
        <label className="bot-feld">
          <span>Name des Teilablaufs</span>
          <input
            className="input"
            value={teil.name}
            maxLength={BOT_GRENZEN.name}
            onChange={(e) => onChange({ ...aktuell, name: e.target.value })}
          />
        </label>
        <button type="button" className="btn btn-sm btn-danger" onClick={onEntfernen}>
          Entfernen
        </button>
      </div>
      <KnotenEditor
        regel={regel}
        teilablauf
        onChange={(r, f) => {
          onGraphFehler(f ? `Teilablauf „${aktuell.name}“: ${f}` : null);
          const neu: Teilablauf = {
            id: aktuell.id,
            name: aktuell.name,
            aktionen: r.aktionen,
            kanten: r.kanten ?? [],
            ...(r.lagen?.ausloeser ? { lagen: { ausloeser: r.lagen.ausloeser } } : {}),
          };
          if (JSON.stringify(neu) !== JSON.stringify(aktuell)) onChange(neu);
        }}
      />
    </section>
  );
}

/* ---------- Eine Regel ----------------------------------------------------- */

interface RegelKarteProps {
  regel: Regel;
  conversation: ConversationDto;
  name: string;
  werk: BotRegeln;
  onChange: (regel: Regel) => void;
  onGraphFehler: (fehler: string | null) => void;
  onEntfernen: () => void;
}

function RegelKarte({
  regel,
  conversation,
  name,
  werk,
  onChange,
  onGraphFehler,
  onEntfernen,
}: RegelKarteProps) {
  const [test, setTest] = useState<BotTestErgebnis | null>(null);
  const linear = regelIstLinear(regel);
  const [modus, setModus] = useState<'assistent' | 'knoten'>(linear ? 'assistent' : 'knoten');
  const knoten = modus === 'knoten' || !linear;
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
      <div className="row bot-modus" role="group" aria-label="Bearbeiten mit">
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={!knoten}
          disabled={!linear}
          onClick={() => {
            setModus('assistent');
            onGraphFehler(null);
          }}
        >
          Assistent
        </button>
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={knoten}
          onClick={() => setModus('knoten')}
        >
          Knoten-Editor
        </button>
      </div>
      {!linear && (
        <p className="muted bot-hinweis" role="note">
          Diese Regel ist verzweigt – nur im Knoten-Editor bearbeitbar.
        </p>
      )}

      {knoten ? (
        <KnotenEditor
          regel={regel}
          pfad={test?.pfad ?? null}
          onChange={(r, f) => {
            onChange(r);
            onGraphFehler(f);
          }}
        />
      ) : (
        <>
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
                    onChange({
                      ...regel,
                      bedingungen: bedingungen.map((x, k) => (k === i ? neu : x)),
                    })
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
                {BEDINGUNG_AUSWAHL.map((x) => (
                  <option key={x.art} value={x.art}>
                    {x.label}
                  </option>
                ))}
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
        </>
      )}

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
