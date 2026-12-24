import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EXPENSE_VISIBILITIES,
  formatCents,
  parseAmount,
  splitEvenly,
  WAEHRUNGEN,
  type ConversationDto,
  type ExpenseDto,
  type ExpenseVisibility,
  type UserDto,
} from '@initiative/shared';
import { PersonenWahl } from '../../components/PersonenWahl.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * Die drei Sichtbarkeiten in Worten.
 *
 * Bewusst „zusätzlich“ und nicht „nur“: Der Server gibt jedem mit Anteil
 * immer Einsicht (services/expenses.rs, may_see). Wer hier „nur ausgewählte“
 * schriebe, verspräche mehr, als die App halten kann.
 */
const SICHT_TEXT: Record<ExpenseVisibility, string> = {
  participants: tr('Nur wer mitzahlt'),
  conversation: tr('Alle im Chat'),
  listed: tr('Ausgewählte Personen zusätzlich'),
};

interface ExpenseSheetProps {
  open: boolean;
  onClose: () => void;
  conversationId?: string | null;
  eventId?: string | null;
  onSaved?: (expense: ExpenseDto) => void;
}

/**
 * Eine Ausgabe eintragen.
 *
 * Zwei Dinge sind hier wichtig und deshalb sichtbar:
 *
 * Die Aufteilung wird **vorgerechnet**, bevor gespeichert wird – 10 Euro auf
 * drei sind 3,34 + 3,33 + 3,33, und das soll man sehen, statt sich hinterher
 * über einen krummen Saldo zu wundern.
 *
 * „Vor jemandem verbergen“ steht nur für Leute zur Wahl, die **nicht**
 * mitzahlen. Sonst schuldete jemand Geld, das in seinem eigenen Saldo nicht
 * auftaucht – der Server lehnt das ab, und die App bietet es erst gar nicht an.
 */
export function ExpenseSheet({
  open,
  onClose,
  conversationId,
  eventId,
  onSaved,
}: ExpenseSheetProps) {
  const myId = useMyId();
  const conversations = useChat((state) => state.conversations);

  const [chatId, setChatId] = useState(conversationId ?? '');
  // Zählt die Öffnungen des Blatts – siehe den Effekt weiter unten.
  const [oeffnungsNr, setOeffnungsNr] = useState(0);
  const [title, setTitle] = useState('');
  const [betrag, setBetrag] = useState('');
  // Bleibt beim nächsten Öffnen stehen: Wer im Urlaub einträgt, trägt meist
  // mehrere Ausgaben in derselben fremden Währung ein.
  const [waehrung, setWaehrung] = useState<string>('EUR');
  const [paidBy, setPaidBy] = useState(myId);
  const [beteiligte, setBeteiligte] = useState<string[]>([]);
  const [verborgen, setVerborgen] = useState<string[]>([]);
  const [sichtbarkeit, setSichtbarkeit] = useState<ExpenseVisibility>('participants');
  const [zuschauer, setZuschauer] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [leute, setLeute] = useState<UserDto[]>([]);

  const chat = conversations.find((eintrag) => eintrag.id === chatId) ?? null;

  // Nur beim Aufgehen zuruecksetzen, nicht bei jeder Aenderung der
  // Abhaengigkeiten. `conversations` bekommt bei jeder Chat-Aktualisierung
  // eine neue Kennung – mit ihr im Abhaengigkeitsfeld leerte sich das
  // Formular waehrend des Tippens.
  const warOffen = useRef(false);
  useEffect(() => {
    if (!open) {
      warOffen.current = false;
      return;
    }
    if (warOffen.current) return;
    warOffen.current = true;
    setChatId(conversationId ?? conversations[0]?.id ?? '');
    setTitle('');
    setBetrag('');
    setPaidBy(myId);
    setVerborgen([]);
    setSichtbarkeit('participants');
    setZuschauer([]);
    setNote('');
    // Zählt jedes Öffnen. `beteiligte` und `paidBy` hängen unten daran –
    // dort stehen sie zusammen mit dem Chatwechsel, weil beides denselben
    // Anlass hat. Ohne diesen Zähler blieb die Abwahl vom letzten Mal
    // stehen, wenn derselbe Chat noch eingestellt war: React löst bei
    // gleichem Wert keine Änderung aus, der Effekt lief also nicht.
    setOeffnungsNr((nummer) => nummer + 1);
  }, [open, conversationId, conversations, myId]);

  /**
   * Die Mitglieder als Zeichenkette, nicht als Objekt.
   *
   * Das ist der Kern der beiden Effekte darunter: `chat` bekommt bei **jeder
   * eingehenden Nachricht** eine neue Kennung (state/chat.ts, `applyMessage`
   * ersetzt das Unterhaltungsobjekt, um `lastMessage` zu setzen). Ein Effekt
   * mit `chat` im Abhängigkeitsfeld läuft also im laufenden Betrieb dauernd –
   * und setzte die Beteiligten jedes Mal auf alle Chatmitglieder zurück:
   * Abgewählte kamen wieder, und wer über die Suche von ausserhalb
   * dazugekommen war, fiel still heraus. Bei offenem Blatt, ohne jede
   * Rückmeldung.
   */
  const mitgliedIds = chat ? chat.members.map((member) => member.userId).join(',') : '';

  /**
   * Wer bei DIESER Ausgabe zur Wahl steht.
   *
   * Ohne Chat („Nur für mich“) bin das ich – und das war die Sackgasse: Die
   * Liste blieb leer, die Personenwahl wurde gar nicht erst gezeigt („Wähle
   * oben einen Chat.“), und `speichern` brach mit „Wähle mindestens eine
   * Person, die mitzahlt“ ab, obwohl im ganzen Blatt niemand zur Wahl stand.
   * Eine Ausgabe nur für sich liess sich hier also nie eintragen, obwohl die
   * Liste diese Art kennt und anzeigt. Wer noch gar keinen Chat hat, traf
   * dasselbe – `conversations[0]?.id ?? ''` ist dann auch ''.
   */
  const wahlIds = chatId ? mitgliedIds.split(',').filter(Boolean) : [myId];
  const wahlSchluessel = wahlIds.join(',');

  /*
   * Die Vorauswahl gilt beim Wechsel des Chats und bei jedem Öffnen.
   *
   * `paidBy` gehört mit hierher: Es wurde nur beim Öffnen gesetzt. Wer den
   * Chat wechselte, schickte weiter die Kennung aus dem alten – der Server
   * prüft `paid_by` nicht gegen die Mitgliedschaft, die Ausgabe wurde also
   * jemandem zugeschrieben, der im neuen Chat gar nicht vorkommt. Sichtbar
   * war davon nichts: Das Feld zeigt nur Namen aus dem neuen Chat.
   */
  useEffect(() => {
    setBeteiligte(wahlSchluessel.split(',').filter(Boolean));
    setPaidBy(myId);
    // Bewusst nicht `mitgliedIds`: Kommt jemand in den Chat, ändert sich zwar
    // die Mitgliederliste, aber eine laufende Eingabe darf das nicht umwerfen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, oeffnungsNr, myId]);

  // Die Namen dagegen dürfen mitwachsen. Ohne sie wäre die Liste eine Reihe
  // Kennungen, mit denen niemand etwas anfangen kann.
  useEffect(() => {
    const ids = wahlSchluessel.split(',').filter(Boolean);
    if (ids.length === 0) {
      setLeute([]);
      return undefined;
    }
    let abgebrochen = false;
    // Gebündelt statt eine Anfrage je Mitglied – in einer grossen Gruppe waren
    // das sonst Dutzende. Der Server nimmt höchstens 200 Kennungen je Anfrage.
    const stuecke: string[][] = [];
    for (let i = 0; i < ids.length; i += 200) stuecke.push(ids.slice(i, i + 200));
    void Promise.all(
      stuecke.map((stueck) =>
        api.users
          .batch(stueck)
          .then(({ items }) => items)
          .catch(() => [] as UserDto[]),
      ),
    ).then((ergebnis) => {
      if (abgebrochen) return;
      const gefunden = new Map(ergebnis.flat().map((person) => [person.id, person]));
      // Reihenfolge wie im Chat, nicht wie die Datenbank sie liefert.
      setLeute(ids.flatMap((id) => gefunden.get(id) ?? []));
    });
    return () => {
      abgebrochen = true;
    };
  }, [wahlSchluessel]);

  const cents = parseAmount(betrag);
  const vorschau = useMemo(() => {
    if (cents == null || beteiligte.length === 0) return [];
    return splitEvenly(cents, beteiligte.length);
  }, [cents, beteiligte.length]);

  const name = (id: string) =>
    id === myId
      ? tr('Du')
      : (leute.find((person) => person.id === id)?.displayName ?? tr('Unbekannt'));

  async function speichern() {
    const sauber = title.trim();
    if (!sauber) {
      toast(tr('Die Ausgabe braucht einen Namen.'));
      return;
    }
    if (cents == null || cents <= 0) {
      toast(tr('Trag einen Betrag ein, zum Beispiel 12,50.'));
      return;
    }
    if (beteiligte.length === 0) {
      toast(tr('Wähle mindestens eine Person, die mitzahlt.'));
      return;
    }
    setBusy(true);
    try {
      const expense = await api.expenses.create({
        conversationId: chatId || undefined,
        eventId: eventId ?? undefined,
        title: sauber,
        note: note.trim() || undefined,
        amountCents: cents,
        currency: waehrung,
        paidBy,
        shares: beteiligte.map((userId) => ({ userId })),
        hiddenFromIds: verborgen.length > 0 ? verborgen : undefined,
        visibility: sichtbarkeit,
        viewerIds: sichtbarkeit === 'listed' && zuschauer.length > 0 ? zuschauer : undefined,
      });
      onSaved?.(expense);
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  // Verbergen geht nur bei Leuten ohne Anteil.
  const verbergbar = leute.filter((person) => !beteiligte.includes(person.id));

  // Wer nachträglich mitzahlt, kann nicht mehr verborgen bleiben. Der Server
  // lehnt das ab – mit einer klaren Meldung, aber erst beim Speichern, und
  // dann ist das Blatt schon ausgefüllt. Also hier gleich aufräumen.
  useEffect(() => {
    setVerborgen((liste) => {
      const uebrig = liste.filter((id) => !beteiligte.includes(id));
      // Gleiche Liste zurückgeben, wenn nichts wegfällt: sonst rechnet React
      // bei jeder Änderung an den Beteiligten eine Runde umsonst.
      return uebrig.length === liste.length ? liste : uebrig;
    });
  }, [beteiligte]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={tr('Ausgabe eintragen')}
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
          <label htmlFor="exp-title">{tr('Wofür?')}</label>
          <input
            id="exp-title"
            className="input"
            value={title}
            maxLength={160}
            placeholder={tr('Kohle und Fleisch')}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="exp-amount">{tr('Betrag')}</label>
          <input
            id="exp-amount"
            className="input"
            // `inputMode` statt `type="number"`: das Zahlenfeld erlaubt auf
            // manchen Geräten kein Komma, und dann tippt man 12,50 und
            // bekommt gar nichts.
            inputMode="decimal"
            value={betrag}
            placeholder="45,00"
            onChange={(event) => setBetrag(event.target.value)}
          />
          {betrag.trim() !== '' && cents == null && (
            <span className="exp-warn">{tr('Das ist kein Betrag. Zum Beispiel: 12,50')}</span>
          )}
        </div>
        {/* Ohne Wahl war jede Ausgabe Euro – auch die 60 Dollar im Diner. Die
            Salden rechnen je Währung getrennt; umgerechnet wird nichts. */}
        <div className="field">
          <label htmlFor="exp-currency">{tr('Währung')}</label>
          <select
            id="exp-currency"
            className="select"
            value={waehrung}
            onChange={(event) => setWaehrung(event.target.value)}
          >
            {WAEHRUNGEN.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
        {!conversationId && (
          <div className="field">
            <label htmlFor="exp-chat">{tr('Für welchen Chat?')}</label>
            <select
              id="exp-chat"
              className="select"
              value={chatId}
              onChange={(event) => setChatId(event.target.value)}
            >
              <option value="">{tr('Nur für mich')}</option>
              {conversations.map((eintrag) => (
                <option key={eintrag.id} value={eintrag.id}>
                  {chatName(eintrag)}
                </option>
              ))}
            </select>
          </div>
        )}
        {leute.length > 0 && (
          <div className="field">
            <label htmlFor="exp-payer">{tr('Wer hat ausgelegt?')}</label>
            <select
              id="exp-payer"
              className="select"
              value={paidBy}
              onChange={(event) => setPaidBy(event.target.value)}
            >
              {leute.map((person) => (
                <option key={person.id} value={person.id}>
                  {name(person.id)}
                </option>
              ))}
            </select>
          </div>
        )}
        <fieldset className="field">
          <legend>{tr('Wer zahlt mit?')}</legend>
          {leute.length === 0 ? (
            <p className="exp-hint">{tr('Wähle oben einen Chat.')}</p>
          ) : (
            <PersonenWahl
              label={tr('Wer zahlt mit?')}
              vorschlaege={leute.map((person) => ({
                id: person.id,
                displayName: name(person.id),
              }))}
              gewaehlt={beteiligte}
              onChange={setBeteiligte}
              // Auch jemand ausserhalb des Chats darf mitzahlen. Das geht
              // wirklich und nicht nur an der Oberfläche: Wer einen Anteil
              // hat, sieht die Ausgabe in seiner Liste, ganz unabhängig
              // davon, ob er im Chat ist (services/expenses.rs, may_see).
              zusatz={(id) => {
                const index = beteiligte.indexOf(id);
                if (index < 0 || vorschau[index] == null) return null;
                return <span className="exp-share">{formatCents(vorschau[index], waehrung)}</span>;
              }}
            />
          )}
          {vorschau.length > 0 && (
            <p className="exp-hint">
              {/* Vorrechnen statt hinterher erklaeren: 10 Euro auf drei sind
                  3,34 + 3,33 + 3,33 – kein Cent geht verloren. */}
              {tr('Aufgeteilt: {map} = {formatCents}', {
                map: vorschau.map((wert) => formatCents(wert, waehrung)).join(' + '),
                formatCents: formatCents(
                  vorschau.reduce((summe, wert) => summe + wert, 0),
                  waehrung,
                ),
              })}
            </p>
          )}
        </fieldset>
        {/* Bisher entstand jede Ausgabe stillschweigend als 'participants' –
            die Sichtbarkeit war in Schema und Server da, aber ueber die App
            nicht erreichbar. */}
        <fieldset className="field">
          <legend>{tr('Wer darf sie sehen?')}</legend>
          {EXPENSE_VISIBILITIES.map((wert) => (
            <label key={wert} className="exp-check">
              <input
                type="radio"
                name="exp-sichtbarkeit"
                checked={sichtbarkeit === wert}
                onChange={() => setSichtbarkeit(wert)}
              />
              <span>{SICHT_TEXT[wert]}</span>
            </label>
          ))}
          <p className="exp-hint">
            {trx(
              'Wer mitzahlt, sieht die Ausgabe immer – das lässt sich hier nicht wegnehmen, sonst stimmte sein Saldo nicht mehr. Die Wahl entscheidet nur, wer sie <em>zusätzlich</em> sieht.',
              { em: (x) => <em>{x}</em> },
            )}
          </p>
        </fieldset>
        {sichtbarkeit === 'listed' && (
          <fieldset className="field">
            <legend>{tr('Diese Personen zusätzlich')}</legend>
            <PersonenWahl
              label={tr('Wer die Ausgabe zusätzlich sehen darf')}
              vorschlaege={leute.map((person) => ({
                id: person.id,
                displayName: name(person.id),
              }))}
              gewaehlt={zuschauer}
              onChange={setZuschauer}
            />
          </fieldset>
        )}
        {verbergbar.length > 0 && (
          <fieldset className="field">
            <legend>{tr('Verbergen vor …')}</legend>
            <p className="exp-hint">
              {tr(
                'Für Geschenke: Diese Personen sehen die Ausgabe nicht. Zur Wahl stehen nur Leute, die nicht mitzahlen – sonst würde ihr Saldo nicht mehr stimmen.',
              )}
            </p>
            <PersonenWahl
              label={tr('Verbergen vor')}
              vorschlaege={verbergbar.map((person) => ({
                id: person.id,
                displayName: name(person.id),
              }))}
              gewaehlt={verborgen}
              onChange={setVerborgen}
              // Hier ohne Suche: Jemanden zu verbergen, der die Ausgabe
              // ohnehin nie zu sehen bekäme, ist keine Einstellung, sondern
              // eine Falle.
              suchbar={false}
            />
          </fieldset>
        )}
        <div className="field">
          <label htmlFor="exp-note">{tr('Notiz (freiwillig)')}</label>
          <textarea
            id="exp-note"
            className="textarea"
            rows={2}
            value={note}
            maxLength={2000}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </div>
    </Sheet>
  );
}

function chatName(chat: ConversationDto): string {
  return chat.title ?? (chat.type === 'group' ? tr('Gruppe') : tr('Chat'));
}
