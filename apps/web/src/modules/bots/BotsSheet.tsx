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
import { LangText } from '../../components/LangText.js';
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
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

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
  { wert: 'ersetzen', label: tr('ersetzen') },
  { wert: 'markieren', label: tr('markieren') },
  { wert: 'ausblenden', label: tr('ausblenden') },
  { wert: 'blockieren', label: tr('blockieren') },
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
      toast(errorMessage(error, tr('Bots konnten nicht geladen werden')), 'error');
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

  useEffect(() => (open ? realtime.nachVerbindung(() => void laden()) : undefined), [open, laden]);

  async function umschalten(bot: BotDto) {
    try {
      await botsApi.aendern(bot.id, { aktiv: !bot.aktiv });
      toast(
        bot.aktiv
          ? tr('„{name}“ pausiert', { name: bot.name })
          : tr('„{name}“ läuft wieder', { name: bot.name }),
        'success',
      );
      void laden();
    } catch (error) {
      toast(errorMessage(error, tr('Ändern fehlgeschlagen')), 'error');
    }
  }

  async function kopieren(bot: BotDto, ziel: string) {
    setKopie(null);
    try {
      await botsApi.kopieren(bot.id, ziel);
      const name = alleChats.find((c) => c.id === ziel);
      toast(
        name
          ? tr('„{name}“ kopiert nach „{conversationTitle}“', {
              name: bot.name,
              conversationTitle: conversationTitle(name, myId ?? ''),
            })
          : tr('„{name}“ kopiert', { name: bot.name }),
        'success',
      );
    } catch (error) {
      toast(errorMessage(error, tr('Kopieren fehlgeschlagen')), 'error');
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
      toast(tr('Datei zu gross (höchstens 512 KB)'), 'error');
      return;
    }
    const gelesen = botDateiLesen(await datei.text());
    if (!gelesen.ok) {
      toast(tr('Import nicht möglich: {fehler}', { fehler: gelesen.fehler }), 'error');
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
      toast(tr('„{name}“ importiert', { name: datei.name }), 'success');
      setEinfuhr(null);
      if (ziel === conversation.id) void laden();
    } catch (error) {
      toast(errorMessage(error, tr('Import fehlgeschlagen')), 'error');
    }
  }

  async function wegdamit(bot: BotDto) {
    setLoeschen(null);
    try {
      await botsApi.loeschen(bot.id);
      toast(tr('„{name}“ gelöscht', { name: bot.name }), 'success');
      void laden();
    } catch (error) {
      toast(errorMessage(error, tr('Löschen fehlgeschlagen')), 'error');
    }
  }

  const titel =
    ansicht.art === 'galerie'
      ? tr('Bot hinzufügen')
      : ansicht.art === 'editor'
        ? ansicht.bot
          ? tr('Bot „{name}“', { name: ansicht.bot.name })
          : tr('Neuer Bot')
        : ansicht.art === 'protokoll'
          ? tr('Protokoll: {name}', { name: ansicht.bot.name })
          : ansicht.art === 'anleitung'
            ? ANLEITUNG_TITEL
            : tr('Bots');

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
          {tr('← Zurück')}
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
              {tr('❓ Anleitung')}
            </button>
          </div>
          <p className="muted bot-hinweis">
            {tr(
              'Bots erledigen Wiederkehrendes: erinnern, begrüßen, abstimmen lassen, würfeln, Wörter filtern. Sie laufen auf unserem Server, ohne fremden Code. Jede Bot-Nachricht ist als solche gekennzeichnet.',
            )}
          </p>
          {bots === null && <p className="muted">{tr('Lädt …')}</p>}
          {bots?.length === 0 && (
            <p className="muted">{tr('In diesem Chat gibt es noch keine Bots.')}</p>
          )}
          <ul className="bot-liste" aria-label={tr('Bots in diesem Chat')}>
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
                        {bot.aktiv ? tr('aktiv') : tr('pausiert')}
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
                        0 && (
                        <li>{tr('Filtert Wörter, bevor eine Nachricht gespeichert wird.')}</li>
                      )}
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
                        {tr('Bearbeiten')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void umschalten(bot)}
                      >
                        {bot.aktiv ? tr('Pausieren') : tr('Fortsetzen')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setAnsicht({ art: 'protokoll', bot })}
                      >
                        {tr('Protokoll')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-expanded={kopie?.id === bot.id}
                        onClick={() => setKopie(kopie?.id === bot.id ? null : bot)}
                      >
                        {tr('In anderen Chat kopieren')}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => exportieren(bot)}>
                        {tr('Als Datei exportieren')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setLoeschen(bot)}
                      >
                        {tr('Löschen')}
                      </button>
                    </div>
                  )}
                  {kopie?.id === bot.id && (
                    <div
                      className="stack bot-kopie"
                      role="group"
                      aria-label={tr('Ziel-Chat wählen')}
                    >
                      {ziele.length === 0 ? (
                        <p className="muted bot-hinweis">
                          {tr('Kein anderer Chat, in dem du Bots verwalten darfst.')}
                        </p>
                      ) : (
                        <select
                          className="select"
                          aria-label={tr('Ziel-Chat')}
                          value=""
                          onChange={(e) => e.target.value && void kopieren(bot, e.target.value)}
                        >
                          <option value="">{tr('Kopieren nach …')}</option>
                          {ziele.map((c) => (
                            <option key={c.id} value={c.id}>
                              {conversationTitle(c, myId ?? '')}
                            </option>
                          ))}
                        </select>
                      )}
                      <p className="muted bot-hinweis">
                        {tr(
                          'Kopiert Name, Regeln und Wortfilter als neuen Bot – ohne gemerkte Werte, Listen und Protokoll, mit neuer Webhook-Adresse.',
                        )}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {einfuhr && (
            <section className="card stack bot-einfuhr" aria-label={tr('Bot importieren')}>
              <span className="bot-label">
                {tr('Import: „{name}“', { name: einfuhr.datei.name })}
              </span>
              <ul className="bot-saetze">
                {einfuhr.datei.regeln.regeln.map((r) => (
                  <li key={r.id}>{regelZusammenfassung(r)}</li>
                ))}
                {(einfuhr.datei.regeln.teilablaeufe?.length ?? 0) > 0 && (
                  <li>
                    {tr('{anzahl} Teilablauf/-abläufe', {
                      anzahl: einfuhr.datei.regeln.teilablaeufe!.length,
                    })}
                  </li>
                )}
              </ul>
              <label className="bot-feld">
                <span>{tr('In diesen Chat')}</span>
                <select
                  className="select"
                  aria-label={tr('Ziel-Chat für den Import')}
                  value={einfuhr.ziel}
                  onChange={(e) => setEinfuhr({ ...einfuhr, ziel: e.target.value })}
                >
                  {darfAnlegen && (
                    <option value={conversation.id}>
                      {tr('{conversationTitle} (dieser Chat)', {
                        conversationTitle: conversationTitle(conversation, myId ?? ''),
                      })}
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
                {tr('Es entsteht ein neuer Bot – ohne gemerkte Werte, mit neuer Webhook-Adresse.')}
              </p>
              <div className="row bot-knoepfe">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void importieren()}
                >
                  {tr('Importieren')}
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setEinfuhr(null)}>
                  {tr('Abbrechen')}
                </button>
              </div>
            </section>
          )}
          {(darfAnlegen || ziele.length > 0) && (
            <label className="btn btn-block bot-datei-waehlen">
              {tr('Bot aus Datei importieren …')}
              <input
                type="file"
                accept="application/json,.json"
                hidden
                aria-label={tr('Bot-Datei wählen')}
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
              {tr('＋ Bot hinzufügen')}
            </button>
          ) : (
            <p className="muted bot-hinweis">
              {tr('Bots einrichten können die Admins der Gruppe.')}
            </p>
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
                <strong>{tr(v.titel)}</strong>
                <span className="muted">{tr(v.beschreibung)}</span>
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
          title={tr('„{name}“ löschen?', { name: loeschen.name })}
          description={tr(
            'Regeln, gemerkte Werte und das Protokoll sind danach fort. Nachrichten des Bots bleiben im Chat.',
          )}
          confirmLabel={tr('Löschen')}
          cancelLabel={tr('Behalten')}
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
      .catch((error: unknown) =>
        toast(errorMessage(error, tr('Protokoll nicht verfügbar')), 'error'),
      );
  }, [bot.id]);
  if (laeufe === null) return <p className="muted">{tr('Lädt …')}</p>;
  if (laeufe.length === 0) return <p className="muted">{tr('Der Bot ist noch nicht gelaufen.')}</p>;
  return (
    <ul className="bot-protokoll" aria-label={tr('Letzte Läufe')}>
      {laeufe.map((l) => (
        <li key={l.id} className={`bot-lauf bot-lauf-${l.ergebnis}`}>
          <span className="bot-lauf-kopf">
            <span aria-hidden="true">
              {l.ergebnis === 'ok' ? '✅' : l.ergebnis === 'fehler' ? '⚠️' : '•'}
            </span>
            <time dateTime={l.createdAt}>{new Date(l.createdAt).toLocaleString(gebiet())}</time>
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
      toast(bot ? tr('Bot gespeichert') : tr('Bot angelegt'), 'success');
      onGespeichert();
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function webhookNeu() {
    if (!bot) return;
    try {
      const neu = await botsApi.webhookNeu(bot.id);
      setWebhook(neu.webhookUrl ?? null);
      toast(tr('Neue Adresse erzeugt – die alte gilt nicht mehr'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Fehlgeschlagen')), 'error');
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
            <span className="bot-label">{tr('Name des Bots')}</span>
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
                      aktionen: [{ id: 'a1', art: 'senden', text: tr('Hallo {name}!') }],
                    },
                  ],
                }))
              }
            >
              {tr('＋ Weitere Regel')}
            </button>
          )}
          <details className="card bot-teile" open={(werk.teilablaeufe?.length ?? 0) > 0}>
            <summary className="bot-label">
              {tr('Teilabläufe ({anzahl})', { anzahl: werk.teilablaeufe?.length ?? 0 })}
            </summary>
            <LangText className="muted bot-hinweis">
              {tr(
                'Wiederverwendbare Abläufe ohne Auslöser – aufrufen mit „Teilablauf ausführen“ oder je Eintrag in „Für jeden“. Höchstens {teilablaeufe}, höchstens {teilTiefe} Ebenen tief, kein Warten und keine Verzögerung.',
                { teilablaeufe: BOT_GRENZEN.teilablaeufe, teilTiefe: BOT_GRENZEN.teilTiefe },
              )}
            </LangText>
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
                    name: tr('Teilablauf {id}', { id: id.slice(1) }),
                    aktionen: [{ id: 'a1', art: 'senden', text: tr('Hallo aus dem Teilablauf') }],
                    kanten: [{ von: '@start', nach: 'a1' }],
                  });
                }}
              >
                {tr('＋ Teilablauf')}
              </button>
            )}
          </details>
          <details
            className="card bot-filter"
            open={filterOffen}
            onToggle={(e) => setFilterOffen((e.target as HTMLDetailsElement).open)}
          >
            <summary className="bot-label">{tr('Wortfilter')}</summary>
            <WortfilterEditor werk={werk} onChange={setWerk} />
          </details>
          {hatWebhook && (
            <section className="card stack bot-webhook" aria-label={tr('Webhook-Adresse')}>
              <span className="bot-label">{tr('Webhook-Adresse')}</span>
              {webhook ? (
                <>
                  <code className="bot-url">{webhook}</code>
                  <p className="muted bot-hinweis">
                    {trx(
                      'Ein anderer Dienst schickt per POST ein JSON-Objekt an diese geheime Adresse, etwa <code>{"titel":"Server","text":"down"}</code>. Felder stehen als <code>{webhook.titel}</code> bereit. Wer die Adresse kennt, kann hier posten – teile sie nur mit dem Dienst.',
                      { code: (x) => <code>{x}</code> },
                    )}
                  </p>
                  <div className="row bot-knoepfe">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void navigator.clipboard
                          ?.writeText(webhook)
                          .then(() => toast(tr('Adresse kopiert'), 'success'))
                          .catch(() => toast(tr('Kopieren nicht möglich'), 'error'))
                      }
                    >
                      {tr('Kopieren')}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void webhookNeu()}>
                      {tr('Neu erzeugen')}
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted bot-hinweis">
                  {tr('Die geheime Adresse erscheint nach dem Speichern.')}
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
            {bot ? tr('Speichern') : tr('Bot anlegen')}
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
    <section
      className="card stack bot-teil"
      aria-label={tr('Teilablauf {name}', { name: teil.name })}
    >
      <div className="row bot-zeile">
        <label className="bot-feld">
          <span>{tr('Name des Teilablaufs')}</span>
          <input
            className="input"
            value={teil.name}
            maxLength={BOT_GRENZEN.name}
            onChange={(e) => onChange({ ...aktuell, name: e.target.value })}
          />
        </label>
        <button type="button" className="btn btn-sm btn-danger" onClick={onEntfernen}>
          {tr('Entfernen')}
        </button>
      </div>
      <KnotenEditor
        regel={regel}
        teilablauf
        onChange={(r, f) => {
          onGraphFehler(f ? tr('Teilablauf „{name}“: {f}', { name: aktuell.name, f }) : null);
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
          name: name || tr('Bot'),
          regeln: werk,
          regelId: regel.id,
          text: probeText || undefined,
          webhook:
            regel.ausloeser.art === 'webhook'
              ? { titel: tr('Test'), text: tr('Probe') }
              : undefined,
        }),
      );
    } catch (error) {
      toast(errorMessage(error, tr('Probelauf fehlgeschlagen')), 'error');
    }
  }

  const titelId = `bot-regel-${regel.id}`;
  return (
    <section className="card stack bot-regel" aria-labelledby={titelId}>
      <div className="row row-between">
        <input
          id={titelId}
          className="input bot-regel-name"
          aria-label={tr('Name der Regel')}
          placeholder={tr('Name der Regel')}
          value={regel.name ?? ''}
          maxLength={BOT_GRENZEN.name}
          onChange={(e) => onChange({ ...regel, name: e.target.value })}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Regel entfernen')}
          data-tipp={tr('Entfernt diese Regel aus dem Bot')}
          onClick={onEntfernen}
        >
          🗑️
        </button>
      </div>
      <div className="row bot-modus" role="group" aria-label={tr('Bearbeiten mit')}>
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
          {tr('Assistent')}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={knoten}
          onClick={() => setModus('knoten')}
        >
          {tr('Knoten-Editor')}
        </button>
      </div>
      {!linear && (
        <p className="muted bot-hinweis" role="note">
          {tr('Diese Regel ist verzweigt – nur im Knoten-Editor bearbeitbar.')}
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
            <legend className="bot-label">{tr('Wenn …')}</legend>
            <AusloeserFelder
              ausloeser={regel.ausloeser}
              onChange={(a) => onChange({ ...regel, ausloeser: a })}
            />
          </fieldset>
          <fieldset className="bot-block">
            <legend className="bot-label">{tr('Und … (optional)')}</legend>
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
                  aria-label={tr('Bedingung entfernen')}
                  data-tipp={tr('Entfernt diese Bedingung')}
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
                aria-label={tr('Bedingung hinzufügen')}
                value=""
                onChange={(e) => {
                  const neu = neueBedingung(e.target.value);
                  if (neu) onChange({ ...regel, bedingungen: [...bedingungen, neu] });
                }}
              >
                <option value="">{tr('＋ Bedingung hinzufügen …')}</option>
                {BEDINGUNG_AUSWAHL.map((x) => (
                  <option key={x.art} value={x.art}>
                    {x.label}
                  </option>
                ))}
              </select>
            )}
          </fieldset>
          <fieldset className="bot-block">
            <legend className="bot-label">{tr('Dann …')}</legend>
            <ol className="bot-aktionen">
              {regel.aktionen.map((a, i) => (
                <li key={a.id} className="bot-aktion">
                  <div className="row row-between bot-aktion-kopf">
                    <span className="bot-aktion-titel">{aktionText(a)}</span>
                    <span className="row bot-aktion-knoepfe">
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={tr('Nach oben')}
                        data-tipp={tr('Schritt früher ausführen')}
                        disabled={i === 0}
                        onClick={() => verschieben(i, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={tr('Nach unten')}
                        data-tipp={tr('Schritt später ausführen')}
                        disabled={i === regel.aktionen.length - 1}
                        onClick={() => verschieben(i, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={tr('Schritt entfernen')}
                        data-tipp={tr('Entfernt diesen Schritt')}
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
                aria-label={tr('Schritt hinzufügen')}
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
                <option value="">{tr('＋ Schritt hinzufügen …')}</option>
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
        <span className="bot-label">{tr('Ausprobieren (sendet nichts)')}</span>
        {(regel.ausloeser.art === 'befehl' || regel.ausloeser.art === 'nachricht') && (
          <input
            className="input"
            aria-label={tr('Probenachricht')}
            placeholder={tr('Probenachricht, z. B. /würfeln')}
            value={probeText}
            onChange={(e) => setProbeText(e.target.value)}
          />
        )}
        <button type="button" className="btn btn-sm" onClick={() => void probelauf()}>
          {tr('▶ Probelauf')}
        </button>
        {test && (
          <div className="bot-test" role="status">
            {test.fehler && <p className="bot-fehler">{test.fehler}</p>}
            {test.nachrichten.map((n, i) => (
              <p key={i} className="bot-test-blase">
                <span className="bot-kennung">🤖 {name || tr('Bot')}</span>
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
        {tr(
          'Greift, bevor eine Nachricht gespeichert wird: Ersetzte Wörter stehen nie im Verlauf, blockierte Nachrichten werden gar nicht gesendet. Die Blase zeigt „bearbeitet durch Bot-Filter“.',
        )}
      </p>
      <label className="row bot-haken">
        <input
          type="checkbox"
          checked={Boolean(werk.schimpfwoerter)}
          onChange={(e) =>
            onChange({ ...werk, schimpfwoerter: e.target.checked ? { aktion: 'ersetzen' } : null })
          }
        />
        {tr('Eingebaute Schimpfwortliste (Deutsch/Englisch)')}
      </label>
      {werk.schimpfwoerter && (
        <select
          className="select"
          aria-label={tr('Was mit Schimpfwörtern passiert')}
          value={werk.schimpfwoerter.aktion}
          onChange={(e) =>
            onChange({ ...werk, schimpfwoerter: { aktion: e.target.value as FilterAktion } })
          }
        >
          {FILTER_AKTIONEN.map((f) => (
            <option key={f.wert} value={f.wert}>
              {tr('Schimpfwörter {label}', { label: f.label })}
            </option>
          ))}
        </select>
      )}
      <ul className="bot-filterliste" aria-label={tr('Eigene Wörter')}>
        {filter.map((f, i) => (
          <li key={i} className="bot-filtereintrag stack">
            <div className="row bot-zeile">
              <input
                className="input"
                aria-label={tr('Wort oder Ausdruck')}
                placeholder={tr('Wort oder Ausdruck')}
                value={f.muster}
                maxLength={BOT_GRENZEN.muster}
                onChange={(e) => setze(i, { muster: e.target.value })}
              />
              <select
                className="select"
                aria-label={tr('Aktion')}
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
                aria-label={tr('Eintrag entfernen')}
                data-tipp={tr('Entfernt dieses Wort aus dem Filter')}
                onClick={() => onChange({ ...werk, wortfilter: filter.filter((_, k) => k !== i) })}
              >
                ✕
              </button>
            </div>
            {f.aktion === 'ersetzen' && (
              <input
                className="input"
                aria-label={tr('Ersetzen durch')}
                placeholder={tr('Ersetzen durch (leer = ***)')}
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
                {tr('nur ganze Wörter')}
              </label>
              <label className="row bot-haken">
                <input
                  type="checkbox"
                  checked={f.grossKlein ?? false}
                  onChange={(e) => setze(i, { grossKlein: e.target.checked })}
                />
                {tr('Groß/Klein beachten')}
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
          {tr('＋ Wort hinzufügen')}
        </button>
      )}
      {filter.length > 0 && (
        <label className="stack bot-feld">
          <span>{tr('Probetext')}</span>
          <input
            className="input"
            value={probe}
            placeholder={tr('Probiere einen Satz aus')}
            onChange={(e) => setProbe(e.target.value)}
          />
          {vorschau && (
            <span className="bot-hinweis" role="status">
              {vorschau.aktion === null
                ? tr('Kein Treffer.')
                : vorschau.aktion === 'blockieren'
                  ? tr('Würde nicht gesendet.')
                  : vorschau.aktion === 'ausblenden'
                    ? tr('Würde ausgeblendet.')
                    : vorschau.aktion === 'markieren'
                      ? tr('Markiert: {text}', { text: vorschau.text })
                      : `${vorschau.text}`}
            </span>
          )}
        </label>
      )}
    </div>
  );
}
