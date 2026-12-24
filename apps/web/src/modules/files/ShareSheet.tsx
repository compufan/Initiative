import { useEffect, useMemo, useState } from 'react';
import {
  GRANTABLE_LEVELS,
  type CollectionDto,
  type CollectionGrantDto,
  type ConversationDto,
  type GrantableLevel,
} from '@initiative/shared';
import { PersonenWahl, type Person } from '../../components/PersonenWahl.js';
import { teilenVorschlaege } from './teilenVorschlaege.js';
import { conversationTitle } from '../messenger/helpers.js';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { api } from '../../lib/api.js';
import { useNamen } from '../../state/leute.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

interface ShareSheetProps {
  open: boolean;
  onClose: () => void;
  collection: CollectionDto;
  /**
   * Wer zur Wahl steht, ohne dass man suchen muss – statt der Mitglieder des
   * Herkunftschats. Am Termin sind das die Eingeladenen: Der Chat gibt dort
   * keinen Zugang, die Teilnehmerzeile schon.
   */
  personen?: Person[];
  /** Wer beim Öffnen schon angehakt ist – am Termin die, die noch nicht hineinkommen. */
  vorgewaehlt?: string[];
}

const STUFEN_TEXT: Record<GrantableLevel, string> = {
  view: 'ansehen',
  edit: tr('ansehen und ändern'),
  own: tr('alles, auch Rechte vergeben'),
};

/**
 * Wer darf was mit dieser Sammlung.
 *
 * Zwei Wege: eine einzelne Person, oder alle in einem Chat. Der zweite ist
 * der wichtigere – „alle aus der Familiengruppe“ ist eine Angabe, die auch
 * dann noch stimmt, wenn später jemand dazukommt.
 */
export function ShareSheet({ open, onClose, collection, personen, vorgewaehlt }: ShareSheetProps) {
  const myId = useMyId();
  const [grants, setGrants] = useState<CollectionGrantDto[]>([]);
  const [chats, setChats] = useState<ConversationDto[]>([]);
  const [auswahl, setAuswahl] = useState<string[]>([]);
  const [stufe, setStufe] = useState<GrantableLevel>('view');
  const [laedt, setLaedt] = useState(true);
  const [busy, setBusy] = useState(false);

  const darfVergeben = collection.myLevel === 'own';

  // Frisch bei jedem Öffnen: Das Blatt bleibt eingehängt, die Auswahl vom
  // letzten Mal wäre sonst noch da. Als Text verglichen, weil die Liste bei
  // jedem Rendern neu entsteht und den Effekt sonst ständig auslöste.
  const vorwahl = (vorgewaehlt ?? []).join(',');
  useEffect(() => {
    if (open) setAuswahl(vorwahl ? vorwahl.split(',') : []);
  }, [open, vorwahl]);

  useEffect(() => {
    if (!open) return;
    let abgebrochen = false;
    setLaedt(true);
    void (async () => {
      try {
        const [rechte, unterhaltungen] = await Promise.all([
          api.collections.grants(collection.id),
          api.conversations.list(),
        ]);
        if (abgebrochen) return;
        setGrants(rechte.items);
        setChats(unterhaltungen.items);
      } catch (error) {
        if (!abgebrochen)
          toast(error instanceof Error ? error.message : tr('Laden fehlgeschlagen'));
      } finally {
        if (!abgebrochen) setLaedt(false);
      }
    })();
    return () => {
      abgebrochen = true;
    };
  }, [open, collection.id]);

  // `chat.title` ist bei einem Direktchat null – mit `?? 'Chat'` hiess dort
  // jeder einzelne woertlich „Chat", und man konnte sie nicht auseinander
  // halten. Der Name entsteht erst aus dem Gegenueber.
  const chatName = useMemo(() => {
    const namen = new Map(chats.map((chat) => [chat.id, conversationTitle(chat, myId)]));
    return (id: string) => namen.get(id) ?? tr('Chat');
  }, [chats, myId]);

  // Alle, mit denen ich einen Chat teile, stehen ohne Suchen zur Wahl – die
  // des zugehörigen Chats zuerst (`teilenVorschlaege`). Vorher waren es NUR
  // diese; bei einer eigenen Sammlung blieb die Liste leer.
  const ausChat = useMemo(
    () => teilenVorschlaege(chats, myId, collection.conversationId),
    [chats, myId, collection.conversationId],
  );
  const vorschlaege = personen ?? ausChat;

  // Ein Recht stand bisher als nackte Kennung in der Liste – eine UUID, mit
  // der niemand etwas anfangen kann.
  const namen = useNamen(
    grants.map((grant) => grant.userId),
    myId,
  );

  function einsortieren(neu: CollectionGrantDto) {
    setGrants((liste) => [
      ...liste.filter(
        (eintrag) =>
          // Ein Recht auf eine einzelne Datei ist ein eigener Eintrag und
          // bleibt stehen, wenn die ganze Sammlung freigegeben wird.
          (eintrag.itemId ?? null) !== (neu.itemId ?? null) ||
          (!(eintrag.userId && neu.userId && eintrag.userId === neu.userId) &&
            !(
              eintrag.conversationId &&
              neu.conversationId &&
              eintrag.conversationId === neu.conversationId
            )),
      ),
      neu,
    ]);
  }

  async function vergeben(ziel: { userId?: string; conversationId?: string }) {
    setBusy(true);
    try {
      einsortieren(await api.collections.grant(collection.id, { ...ziel, level: stufe }));
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Freigeben fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Mehrere auf einmal freigeben.
   *
   * Nacheinander und mit Zwischenstand: Bricht der dritte von fünf ab, sind
   * die ersten beiden trotzdem vergeben und stehen auch so in der Liste. Ein
   * stiller Teilerfolg wäre schlimmer als ein sichtbarer.
   */
  async function alleVergeben() {
    if (auswahl.length === 0) return;
    setBusy(true);
    const gescheitert: string[] = [];
    for (const userId of auswahl) {
      try {
        einsortieren(await api.collections.grant(collection.id, { userId, level: stufe }));
      } catch {
        gescheitert.push(namen(userId));
      }
    }
    setBusy(false);
    setAuswahl([]);
    if (gescheitert.length === 0) {
      toast(
        auswahl.length === 1
          ? tr('Recht vergeben.')
          : tr('{anzahl} Rechte vergeben.', { anzahl: auswahl.length }),
        'success',
      );
    } else {
      toast(
        tr('Nicht geklappt bei: {gescheitert}', { gescheitert: gescheitert.join(', ') }),
        'error',
      );
    }
  }

  async function entziehen(grant: CollectionGrantDto) {
    setBusy(true);
    try {
      await api.collections.revoke(collection.id, grant.id);
      setGrants((liste) => liste.filter((eintrag) => eintrag.id !== grant.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Zurücknehmen fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('„{name}“ teilen', { name: collection.name })}>
      {laedt ? (
        <Spinner label={tr('Rechte werden geladen …')} />
      ) : (
        <div className="stack">
          {!darfVergeben && (
            <p className="fil-hint">
              {tr(
                'Rechte vergeben darf nur, wem die Sammlung gehört. Du siehst hier, wer bereits Zugriff hat.',
              )}
            </p>
          )}
          {grants.length === 0 ? (
            <p className="fil-hint">
              {tr('Bisher hat niemand ein ausdrückliches Recht.')}
              {collection.conversationId &&
                collection.memberLevel !== 'none' &&
                tr(' Alle im zugehörigen Chat haben trotzdem Zugriff.')}
            </p>
          ) : (
            <ul className="list">
              {grants.map((grant) => (
                <li key={grant.id} className="fil-grant">
                  <span className="truncate">
                    {grant.conversationId
                      ? tr('Alle in „{chatName}“', { chatName: chatName(grant.conversationId) })
                      : namen(grant.userId)}
                    {grant.itemId && tr(' (nur eine Datei)')}
                  </span>
                  <span className="fil-badge">{STUFEN_TEXT[grant.level]}</span>
                  {darfVergeben && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void entziehen(grant)}
                    >
                      {tr('Zurücknehmen')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {darfVergeben && (
            <>
              <fieldset className="field">
                <legend>{tr('Neu vergeben – die Stufe gilt für alle unten Gewählten')}</legend>
                {GRANTABLE_LEVELS.map((wert) => (
                  <label key={wert} className="fil-radio">
                    <input
                      type="radio"
                      name="grantLevel"
                      checked={stufe === wert}
                      onChange={() => setStufe(wert)}
                    />
                    <span>{STUFEN_TEXT[wert]}</span>
                  </label>
                ))}
              </fieldset>
              <PersonenWahl
                label={tr('Wem die Sammlung freigegeben wird')}
                vorschlaege={vorschlaege}
                filtern
                suchePlatzhalter={tr('Name eingeben – filtert die Liste und sucht weitere …')}
                gewaehlt={auswahl}
                onChange={setAuswahl}
                zusatz={(id) => {
                  const bestehend = grants.find((eintrag) => eintrag.userId === id);
                  if (!bestehend) return null;
                  // Sonst vergibt man blind ein Recht, das schon besteht – und
                  // wundert sich, dass sich nichts aendert.
                  return <span className="fil-badge">{STUFEN_TEXT[bestehend.level]}</span>;
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={busy || auswahl.length === 0}
                onClick={() => void alleVergeben()}
              >
                {auswahl.length <= 1
                  ? tr('Freigeben: {STUFEN_TEXT}', { STUFEN_TEXT: STUFEN_TEXT[stufe] })
                  : tr('{anzahl} Personen freigeben: {STUFEN_TEXT}', {
                      anzahl: auswahl.length,
                      STUFEN_TEXT: STUFEN_TEXT[stufe],
                    })}
              </button>
              <p className="fil-section">{tr('Oder alle in einem Chat')}</p>
              {/*
                  Auch hier steht das bestehende Recht dabei.

                  Bei den Personen darüber war das längst so; die Chatliste
                  schwieg und sah bei jedem Chat gleich aus. Man vergab damit
                  blind ein Recht, das schon bestand – und weil der zweite Tipp
                  die Stufe nur ERSETZT, sah man am Ergebnis nichts.
              */}
              <ul className="list">
                {chats.map((chat) => {
                  const bestehend = grants.find((eintrag) => eintrag.conversationId === chat.id);
                  return (
                    <li key={chat.id}>
                      <button
                        type="button"
                        className="list-row"
                        disabled={busy}
                        data-tipp={
                          bestehend
                            ? tr('Recht auf „{STUFEN_TEXT}“ ändern (jetzt: {STUFEN_TEXT2})', {
                                STUFEN_TEXT: STUFEN_TEXT[stufe],
                                STUFEN_TEXT2: STUFEN_TEXT[bestehend.level],
                              })
                            : tr('Allen in diesem Chat „{STUFEN_TEXT}“ geben', {
                                STUFEN_TEXT: STUFEN_TEXT[stufe],
                              })
                        }
                        onClick={() => void vergeben({ conversationId: chat.id })}
                      >
                        <span aria-hidden="true">{chat.type === 'group' ? '👥' : '💬'}</span>
                        <span className="truncate">{conversationTitle(chat, myId)}</span>
                        {bestehend && (
                          <span className="fil-badge">{STUFEN_TEXT[bestehend.level]}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
