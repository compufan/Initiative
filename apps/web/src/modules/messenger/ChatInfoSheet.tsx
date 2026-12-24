import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ConversationDto, ConversationMemberDto } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { PersonenWahl } from '../../components/PersonenWahl.js';
import { useMitglieder } from '../../components/useMitglieder.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { verwaltung } from '../../lib/verwaltungApi.js';
import { FernseherKnopf, VerschluesselungInfo } from './VerschluesselungInfo.js';
import {
  canModerate,
  conversationAvatar,
  conversationTitle,
  counterpartOf,
  formatLastSeen,
  memberCountLabel,
  memberName,
  roleLabel,
} from './helpers.js';
import {
  ChatMitteilungen,
  Einladungslinks,
  GruppenInfo,
  GruppenSchalter,
  HintergrundWahl,
  MeldenSheet,
  MitgliedSheet,
} from './GruppenVerwaltung.js';
import { NamensZusatz } from './profilAnzeige.js';
import { geleertAnwenden } from './leeren.js';
import './verwaltung.css';
import { AbwesendHinweis } from './AbwesendHinweis.js';

import { FernsehSheet } from '../fernseher/FernsehSheet.js';
import { BotsSheet } from '../bots/BotsSheet.js';
import { AufgabenSheet } from '../aufgaben/AufgabenSheet.js';
import { DienstplaeneEintrag } from '../dienste/DienstplaeneEintrag.js';
import { InventarEintrag } from '../ausleihe/InventarEintrag.js';
import { AemterEintrag } from '../aemter/AemterEintrag.js';
import { AmtMarken } from '../aemter/AmtMarken.js';
import { useAemter } from '../aemter/useAemter.js';
import { KalenderAbosEintrag } from '../kalenderAbos/KalenderAbosEintrag.js';
import { WhatsappImporteEintrag } from './whatsapp/WhatsappImporteSheet.js';
import { GruppeLoeschen } from './GruppeLoeschen.js';
import { ChatExport, MedienUebersicht } from '../media/MedienUebersicht.js';
import { tr } from '../../lib/sprache.js';

/** Was addMembersSchema erlaubt (packages/shared/src/schemas/conversation.ts). */
const HINZU_MAX = 100;
const KEINE_PRAESENZ: Record<string, { online: boolean; lastSeenAt: string | null }> = {};
const KEINE_CHATS: ConversationDto[] = [];

interface ChatInfoSheetProps {
  open: boolean;
  conversation: ConversationDto | null;
  onClose: () => void;
  /** „Hintergrund ändern“ – der Chat schliesst dafür die Info und öffnet sein Blatt. */
  onHintergrund?: () => void;
}

export function ChatInfoSheet({ open, conversation, onClose, onHintergrund }: ChatInfoSheetProps) {
  const navigate = useNavigate();
  const myId = useMyId();
  /*
   * Nur bei offenem Blatt abonnieren: Es hängt dauerhaft im Chat, und sonst
   * zeichnete jede Online-Meldung irgendeines Kontakts und jede neue
   * Nachricht in irgendeinem Chat es neu (samt `bekannte` über alle Chats).
   */
  const presence = useChat((state) => (open ? state.presence : KEINE_PRAESENZ));
  const conversations = useChat((state) => (open ? state.conversations : KEINE_CHATS));
  const [aufFernseher, setAufFernseher] = useState(false);
  const [botsOffen, setBotsOffen] = useState(false);
  const [aufgabenOffen, setAufgabenOffen] = useState(false);
  const [medienOffen, setMedienOffen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  const mitglieder = useMitglieder(open && adding);
  /**
   * Alle Mitglieder der Instanz, die hier noch fehlen. Bis sie geladen sind
   * (oder ohne Netz) die aus den eigenen Unterhaltungen.
   */
  const bekannte = useMemo(() => {
    const drin = new Set(conversation?.members.map((mitglied) => mitglied.userId) ?? []);
    const gesammelt = new Map<string, { id: string; displayName: string }>(
      mitglieder.filter((p) => !drin.has(p.id)).map((person) => [person.id, person]),
    );
    for (const chat of conversations) {
      for (const mitglied of chat.members) {
        if (mitglied.userId === myId || drin.has(mitglied.userId)) continue;
        if (gesammelt.has(mitglied.userId)) continue;
        gesammelt.set(mitglied.userId, {
          id: mitglied.userId,
          displayName: mitglied.user.displayName,
        });
      }
    }
    return [...gesammelt.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, 'de'));
  }, [conversations, conversation, mitglieder, myId]);
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [frage, setFrage] = useState<'leeren' | 'loeschen' | null>(null);
  const [mitgliedOffen, setMitgliedOffen] = useState<ConversationMemberDto | null>(null);
  const [melden, setMelden] = useState(false);
  /** Wen ich blockiert habe – für „Blockieren“/„Freigeben“. */
  const [gesperrt, setGesperrt] = useState<Set<string>>(new Set());
  // Ämter als Abzeichen neben den Namen – nur in Gruppen, nur bei offenem Blatt.
  const { jePerson: aemterJe } = useAemter(
    conversation?.id ?? null,
    open && conversation?.type === 'group',
  );

  useEffect(() => {
    if (!open) {
      setAdding(false);
      setPicked([]);
      setConfirmLeave(false);
      setFrage(null);
      setMitgliedOffen(null);
      setMelden(false);
      return;
    }
    let weg = false;
    verwaltung.sperren
      .liste()
      .then(({ items }) => {
        if (!weg) setGesperrt(new Set(items.map((person) => person.id)));
      })
      .catch(() => {
        // Ohne Liste zeigt der Knopf „Blockieren“ – der Server weiss es besser.
      });
    return () => {
      weg = true;
    };
  }, [open]);

  function sperreGeaendert(person: string, an: boolean) {
    setGesperrt((alt) => {
      const neu = new Set(alt);
      if (an) neu.add(person);
      else neu.delete(person);
      return neu;
    });
  }

  if (!conversation) return null;

  const isGroup = conversation.type === 'group';
  const moderator = canModerate(conversation, myId);
  const avatar = conversationAvatar(conversation, myId);
  const gegenueber = counterpartOf(conversation, myId);

  async function apply(patch: Record<string, unknown>, message: string, failure: string) {
    if (!conversation) return;
    setBusy(true);
    try {
      const updated = await api.conversations.update(conversation.id, patch);
      useChat.getState().upsertConversation(updated);
      toast(message, 'success');
    } catch {
      toast(failure, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function addMembers() {
    if (!conversation || picked.length === 0) return;
    setBusy(true);
    try {
      // Nur wirklich Neue: `add_members` schreibt zwar doppelt ohne Schaden,
      // setzt aber eine Systemnachricht „X wurde hinzugefügt“ ab – für
      // jemanden, der längst dabei ist, wäre das eine Falschmeldung im Chat.
      const drin = new Set(conversation.members.map((mitglied) => mitglied.userId));
      const neue = picked.filter((id) => !drin.has(id));
      if (neue.length === 0) {
        setPicked([]);
        setAdding(false);
        return;
      }
      if (neue.length > HINZU_MAX) {
        // Sonst kommt die Absage erst vom Server, nachdem man ausgewaehlt hat
        // und nicht mehr weiss, welche zu viel sind.
        toast(tr('Höchstens {HINZU_MAX} auf einmal', { HINZU_MAX }), 'error');
        setBusy(false);
        return;
      }
      const updated = await api.conversations.addMembers(conversation.id, neue);
      useChat.getState().upsertConversation(updated);
      setPicked([]);
      setAdding(false);
      toast(tr('Mitglieder hinzugefügt'), 'success');
    } catch {
      toast(tr('Mitglieder konnten nicht hinzugefügt werden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    if (!conversation) return;
    setBusy(true);
    try {
      await api.conversations.removeMember(conversation.id, myId);
      useChat.getState().removeConversation(conversation.id);
      onClose();
      navigate('/chats', { replace: true });
    } catch {
      toast(tr('Chat konnte nicht verlassen werden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function leeren() {
    if (!conversation) return;
    setBusy(true);
    try {
      const neu = await verwaltung.liste.leeren(conversation.id);
      useChat.getState().upsertConversation(neu);
      await geleertAnwenden(neu);
      setFrage(null);
      toast(tr('Chat geleert – nur bei dir'), 'success');
    } catch {
      toast(tr('Leeren fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function fuerMichLoeschen() {
    if (!conversation) return;
    setBusy(true);
    try {
      await verwaltung.liste.ausblenden(conversation.id);
      useChat.getState().removeConversation(conversation.id);
      onClose();
      navigate('/chats', { replace: true });
      toast(tr('Chat gelöscht – nur bei dir'), 'success');
    } catch {
      toast(tr('Löschen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function sperreUmschalten(person: string) {
    setBusy(true);
    const war = gesperrt.has(person);
    try {
      if (war) await verwaltung.sperren.freigeben(person);
      else await verwaltung.sperren.blockieren(person);
      sperreGeaendert(person, !war);
      toast(war ? tr('Freigegeben') : tr('Blockiert'), 'success');
    } catch {
      toast(tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <Sheet open={open} onClose={onClose} title={tr('Mitglieder hinzufügen')}>
        <div className="stack">
          <PersonenWahl
            label={tr('Wer dazukommen soll')}
            suchePlatzhalter={tr('Jemanden suchen')}
            vorschlaege={bekannte}
            filtern
            gewaehlt={picked}
            onChange={setPicked}
            // Wer schon drin ist, taucht gar nicht erst auf – auch nicht über
            // die Suche.
            ausschluss={conversation.members.map((member) => member.userId)}
          />
          <div className="row" style={{ gap: 'var(--space-2)' }}>
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>
              {tr('Zurück')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              disabled={busy || picked.length === 0}
              onClick={() => void addMembers()}
            >
              {picked.length > 0
                ? tr('{anzahl} hinzufügen', { anzahl: picked.length })
                : tr('Hinzufügen')}
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('Chat-Info')}>
      <div className="msg-info-head">
        <Avatar name={avatar.name} id={avatar.id} url={avatar.url} size={64} />
        <div style={{ minWidth: 0 }}>
          <strong className="truncate" style={{ display: 'block' }}>
            {conversationTitle(conversation, myId)}
          </strong>
          <span className="muted" style={{ fontSize: '0.85rem' }}>
            {isGroup ? memberCountLabel(conversation) : tr('Direktchat')}
          </span>
        </div>
      </div>
      {isGroup && <GruppenInfo chat={conversation} myId={myId} />}
      <ChatMitteilungen chat={conversation} />
      <VerschluesselungInfo chat={conversation} />
      {/* Medien, Dokumente, Links, Sprachnachrichten – und der Export. */}
      <section className="stack" aria-label={tr('Medien und Export')}>
        <button type="button" className="btn btn-block" onClick={() => setMedienOffen(true)}>
          {tr('🖼️ Medien, Links und Dokumente')}
        </button>
        {/* Dieselben Dateien als Sammlung des Chats – zum Ablegen in andere
            Sammlungen, für den Fernseher, neben den eigenen Ordnern. */}
        <button
          type="button"
          className="btn btn-block"
          onClick={() => {
            api.collections
              .vonChat(conversation.id)
              .then(({ id }) => {
                onClose();
                navigate(`/dateien/${id}`);
              })
              .catch((fehler: unknown) =>
                toast(
                  fehler instanceof Error ? fehler.message : tr('Sammlung nicht erreichbar'),
                  'error',
                ),
              );
          }}
        >
          {tr('📁 Als Sammlung in „Dateien“')}
        </button>
        <ChatExport conversation={conversation} />
      </section>
      <MedienUebersicht
        conversation={conversation}
        open={medienOffen}
        onClose={() => setMedienOffen(false)}
        onSprung={onClose}
      />
      {/*
          „Auf den Fernseher" im Chat-Menü.

          Hier und nicht im Nachrichtenmenü daneben: Dort ginge es um EINE
          Nachricht, hier geht es um den Verlauf. Und es steht über den
          Mitgliedern, weil es eine Handlung ist und keine Auskunft.

          Es ist die ehrliche Fassung des Wunsches, „die gesamte App auf dem
          Fernseher zu spiegeln". Pixel spiegeln kann eine Web-App nicht – die
          Belege dafür stehen in `docs/FEATURES.md`. Eine zweite Ansicht, vom
          Telefon ferngesteuert, geht auf jedem Fernseher mit Browser und ist
          aus vier Metern lesbar statt eine geschrumpfte Telefonoberfläche.
      */}
      {/* Bots: Wiederkehrendes, Begrüßung, Abstimmungen, Befehle, Wortfilter. */}
      <section className="stack">
        <button type="button" className="btn btn-block" onClick={() => setBotsOffen(true)}>
          {tr('🤖 Bots')}
        </button>
      </section>
      <BotsSheet open={botsOffen} conversation={conversation} onClose={() => setBotsOffen(false)} />
      {/* Aufgaben: wer macht was bis wann (offen/erledigt, nur meine). */}
      <section className="stack">
        <button type="button" className="btn btn-block" onClick={() => setAufgabenOffen(true)}>
          {tr('☑️ Aufgaben')}
        </button>
      </section>
      <AufgabenSheet
        open={aufgabenOffen}
        conversationId={conversation.id}
        onClose={() => setAufgabenOffen(false)}
      />
      {/* Dienstpläne im Wechsel: wer als Nächstes dran ist, Tauschen. */}
      <DienstplaeneEintrag conversationId={conversation.id} />
      {/* Ausleihe und Inventar: wer hat was bis wann, Reservierungen. */}
      <InventarEintrag conversationId={conversation.id} />
      {/* Ämter: Kassenwart, Schriftführer … – Rechte ohne Admin-Rang. */}
      {isGroup && <AemterEintrag chat={conversation} />}
      {/* Öffentliche Kalender (Feiertage, Spielplan) als Ebene im Kalender. */}
      {isGroup && <KalenderAbosEintrag chat={conversation} />}
      {/* Wer im importierten WhatsApp-Verlauf wer ist – auch später zuordnen. */}
      <WhatsappImporteEintrag conversation={conversation} />
      <section className="stack">
        <FernseherKnopf chatId={conversation.id} onClick={() => setAufFernseher(true)} />
      </section>
      <FernsehSheet
        open={aufFernseher}
        onClose={() => setAufFernseher(false)}
        gespraech={{ id: conversation.id, name: conversationTitle(conversation, myId) }}
        titel={tr('Chat auf den Fernseher')}
      />
      <section className="stack">
        <span className="msg-info-label">
          {isGroup ? memberCountLabel(conversation) : tr('Mitglieder')}
        </span>
        <div className="list msg-picker-list">
          {conversation.members.map((member) => {
            const online = presence[member.userId]?.online ?? false;
            const lastSeen = presence[member.userId]?.lastSeenAt ?? member.user.lastSeenAt;
            return (
              <button
                key={member.userId}
                type="button"
                className="list-row gv-mitglied"
                onClick={() => setMitgliedOffen(member)}
              >
                <Avatar
                  name={memberName(member)}
                  id={member.userId}
                  url={member.user.avatarUrl}
                  size={40}
                  online={online}
                />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="truncate" style={{ display: 'block', fontWeight: 600 }}>
                    {member.userId === myId
                      ? tr('{memberName} (du)', { memberName: memberName(member) })
                      : `${memberName(member)}`}
                    <NamensZusatz mitglied={member} />
                    <AbwesendHinweis user={member.user} kurz />
                  </span>
                  <AmtMarken aemter={aemterJe.get(member.userId)} zeile />
                  <span className="muted truncate" style={{ display: 'block', fontSize: '0.8rem' }}>
                    {online ? 'online' : formatLastSeen(lastSeen)}
                  </span>
                </span>
                <span className="badge">{roleLabel(member.role)}</span>
                {/* Der Name kommt aus dem sichtbaren Text (WCAG 2.5.3), nur
                    der Zweck steht zusätzlich für die Vorlesehilfe da. */}
                <span className="visually-hidden"> {tr('– Aktionen')}</span>
              </button>
            );
          })}
        </div>
        {isGroup && moderator && (
          <button type="button" className="btn btn-block" onClick={() => setAdding(true)}>
            {tr('＋ Mitglieder hinzufügen')}
          </button>
        )}
      </section>
      {isGroup && moderator && (
        <>
          <Einladungslinks chat={conversation} titel={conversationTitle(conversation, myId)} />
          <GruppenSchalter chat={conversation} />
        </>
      )}
      <HintergrundWahl chat={conversation} onOeffnen={onHintergrund} />
      {!isGroup && gegenueber && (
        <section className="stack" aria-label={tr('Sicherheit')}>
          <button
            type="button"
            className="btn btn-block"
            disabled={busy}
            onClick={() => void sperreUmschalten(gegenueber.userId)}
          >
            {gesperrt.has(gegenueber.userId)
              ? tr('✅ {memberName} freigeben', { memberName: memberName(gegenueber) })
              : tr('⛔ {memberName} blockieren', { memberName: memberName(gegenueber) })}
          </button>
          {gesperrt.has(gegenueber.userId) && (
            <span className="muted" style={{ fontSize: '0.82rem' }}>
              {tr(
                'Blockiert: Ihr könnt einander hier nicht schreiben, und {memberName} sieht weder dein Bild noch wann du online bist.',
                { memberName: memberName(gegenueber) },
              )}
            </span>
          )}
          <button type="button" className="btn btn-block" onClick={() => setMelden(true)}>
            {tr('🚩 {memberName} melden', { memberName: memberName(gegenueber) })}
          </button>
        </section>
      )}
      <section className="stack">
        <button
          type="button"
          className="btn btn-block"
          disabled={busy}
          onClick={() =>
            void apply(
              { archived: !conversation.archived },
              conversation.archived ? tr('Chat wiederhergestellt') : tr('Chat archiviert'),
              tr('Archivieren fehlgeschlagen'),
            )
          }
        >
          {conversation.archived ? tr('📥 Aus dem Archiv holen') : tr('🗄️ Chat archivieren')}
        </button>
        {frage ? (
          <div className="stack">
            <p style={{ margin: 0 }}>
              {frage === 'leeren'
                ? tr('Alle Nachrichten verschwinden – nur bei dir. Die anderen behalten alles.')
                : tr(
                    'Der Chat verschwindet aus deiner Liste und wird für dich geleert. Schreibt dir die Person wieder, taucht er neu auf.',
                  )}
            </p>
            <div className="row" style={{ gap: 'var(--space-2)' }}>
              <button type="button" className="btn" onClick={() => setFrage(null)}>
                {tr('Abbrechen')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                style={{ flex: 1 }}
                disabled={busy}
                autoFocus
                onClick={() => void (frage === 'leeren' ? leeren() : fuerMichLoeschen())}
              >
                {frage === 'leeren' ? tr('Chat leeren') : tr('Für mich löschen')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-block"
              disabled={busy}
              onClick={() => setFrage('leeren')}
            >
              {tr('🧹 Chat leeren')}
            </button>
            {!isGroup && (
              <button
                type="button"
                className="btn btn-danger btn-block"
                disabled={busy}
                onClick={() => setFrage('loeschen')}
              >
                {tr('🗑️ Chat löschen')}
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="btn btn-danger btn-block"
          disabled={busy}
          onClick={() => (confirmLeave ? void leave() : setConfirmLeave(true))}
        >
          {confirmLeave ? tr('Wirklich verlassen?') : tr('Chat verlassen')}
        </button>
        <GruppeLoeschen conversation={conversation} onGeloescht={onClose} />
      </section>
      {mitgliedOffen && (
        <MitgliedSheet
          chat={conversation}
          mitglied={
            conversation.members.find((member) => member.userId === mitgliedOffen.userId) ??
            mitgliedOffen
          }
          myId={myId}
          gesperrt={gesperrt.has(mitgliedOffen.userId)}
          onSperreGeaendert={(an) => sperreGeaendert(mitgliedOffen.userId, an)}
          onClose={() => setMitgliedOffen(null)}
        />
      )}
      {melden && gegenueber && (
        <MeldenSheet
          ziel={{ userId: gegenueber.userId, name: memberName(gegenueber) }}
          onClose={() => setMelden(false)}
        />
      )}
    </Sheet>
  );
}
