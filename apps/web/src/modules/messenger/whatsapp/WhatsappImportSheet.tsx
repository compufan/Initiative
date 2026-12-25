import { LangText } from '../../../components/LangText.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { Sheet } from '../../../components/Sheet.js';
import { useChat } from '../../../state/chat.js';
import { useMyId } from '../../../state/session.js';
import { toast } from '../../../state/ui.js';
import { memberName } from '../helpers.js';
import { doppeltZugeordnet } from './zuordnung.js';
import {
  importApi,
  importKennung,
  importieren,
  quelleLesen,
  zuordnungVorschlagen,
  type Fortschritt,
  type ImportErgebnis,
  type ImportQuelle,
  type Zuordnung,
} from './importieren.js';
import { gebiet, tr } from '../../../lib/sprache.js';
import { trx } from '../../../lib/trx.js';

type Schritt = 'waehlen' | 'zuordnen' | 'laeuft' | 'fertig';

const GAST = '';

/**
 * „WhatsApp-Chat importieren“: Export wählen, Absender zuordnen, übernehmen.
 *
 * Immer in einen bestehenden Chat (nur Besitzer/Admins einer Gruppe oder ein
 * Direktchat – der Server prüft es). Für einen neuen Chat legt „Neuer Chat →
 * Gruppe → Erstellen und WhatsApp-Chat importieren“ ihn vorher an.
 */
export function WhatsappImportSheet({
  open,
  conversation,
  onClose,
}: {
  open: boolean;
  conversation: ConversationDto | null;
  onClose: () => void;
}) {
  const myId = useMyId();
  const [schritt, setSchritt] = useState<Schritt>('waehlen');
  const [quelle, setQuelle] = useState<ImportQuelle | null>(null);
  const [zuordnung, setZuordnung] = useState<Zuordnung>({});
  // Namen, die der Server aus einem früheren Anlauf schon kennt: Ihre
  // Zuordnung ändert man in der Chat-Info, nicht hier.
  const [vorhanden, setVorhanden] = useState<Set<string>>(new Set());
  const doppelt = useMemo(() => doppeltZugeordnet(zuordnung), [zuordnung]);
  const [liest, setLiest] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const [fortschritt, setFortschritt] = useState<Fortschritt | null>(null);
  const [ergebnis, setErgebnis] = useState<ImportErgebnis | null>(null);
  const abbruch = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setSchritt('waehlen');
    setQuelle(null);
    setFehler(null);
    setFortschritt(null);
    setErgebnis(null);
  }, [open, conversation?.id]);

  const mitglieder = useMemo(
    () =>
      (conversation?.members ?? []).map((m) => ({
        userId: m.userId,
        anzeige:
          m.userId === myId
            ? tr('{memberName} (du)', { memberName: memberName(m) })
            : memberName(m),
        namen: [memberName(m), m.user.displayName, m.user.username],
      })),
    [conversation, myId],
  );

  const ueberblick = useMemo(() => {
    if (!quelle) return null;
    const n = quelle.verlauf.nachrichten;
    const verweise = n.filter((m) => m.anhang).map((m) => m.anhang!);
    const vorhanden = verweise.filter((d) => quelle.medien.has(d)).length;
    return {
      anzahl: n.length,
      von: n[0]?.zeit,
      bis: n[n.length - 1]?.zeit,
      medien: vorhanden,
      fehlend: verweise.length - vorhanden + n.filter((m) => m.art === 'medienFehlen').length,
    };
  }, [quelle]);

  async function waehlen(datei: File | undefined) {
    if (!datei) return;
    setLiest(true);
    setFehler(null);
    try {
      const gelesen = await quelleLesen(datei);
      setQuelle(gelesen);
      const vorschlag = zuordnungVorschlagen(gelesen.verlauf.absender, mitglieder);
      // Schon begonnen? Dann gilt, wie die Namen jetzt zugeordnet sind.
      const bekannt = conversation
        ? await importApi
            .stand(conversation.id, await importKennung(gelesen.pruefsumme, conversation.id))
            .then((stand) => stand.zuordnung ?? {})
            .catch(() => ({}) as Record<string, string | null>)
        : {};
      setVorhanden(new Set(Object.keys(bekannt)));
      setZuordnung({ ...vorschlag, ...bekannt });
      setSchritt('zuordnen');
    } catch (error) {
      setFehler(error instanceof Error ? error.message : tr('Die Datei ließ sich nicht lesen.'));
    } finally {
      setLiest(false);
    }
  }

  async function starten() {
    if (!quelle || !conversation) return;
    const ziel = conversation.id;
    setSchritt('laeuft');
    setFehler(null);
    const steuerung = new AbortController();
    abbruch.current = steuerung;
    try {
      const fertig = await importieren({
        conversationId: ziel,
        quelle,
        zuordnung,
        onFortschritt: setFortschritt,
        signal: steuerung.signal,
      });
      setErgebnis(fertig);
      setSchritt('fertig');
      // Der Verlauf liegt jetzt zwischen und vor dem Geladenen – neu holen und
      // Blättern erlauben.
      useChat.setState((state) => ({ hasMore: { ...state.hasMore, [ziel]: true } }));
      void useChat.getState().loadMessages(ziel, { force: true });
    } catch (error) {
      if (steuerung.signal.aborted) {
        toast(tr('Import angehalten – mit derselben Datei geht es später weiter.'), 'info');
        onClose();
        return;
      }
      setFehler(
        tr('{wert}. Mit derselben Datei geht es dort weiter, wo er stehen blieb.', {
          wert: error instanceof Error ? error.message : tr('Import fehlgeschlagen'),
        }),
      );
      setSchritt('zuordnen');
    } finally {
      abbruch.current = null;
    }
  }

  function schliessen() {
    if (schritt === 'laeuft') {
      abbruch.current?.abort();
      return;
    }
    onClose();
  }

  const datum = (zeit: Date | undefined) => (zeit ? zeit.toLocaleDateString(gebiet()) : '–');

  return (
    <Sheet open={open} onClose={schliessen} title={tr('WhatsApp-Chat importieren')}>
      <div className="stack whatsapp-import" data-testid="whatsapp-import">
        {schritt === 'waehlen' && (
          <>
            <p style={{ margin: 0 }}>
              {trx(
                'In WhatsApp im Chat <b>⋮ → Mehr → Chat exportieren</b> (iPhone: Name des Chats → <b>Chat exportieren</b>) wählen, „Medien hinzufügen“ oder „Ohne Medien“, und die ZIP-Datei hier auswählen. Auch die nackte <code>_chat.txt</code> geht.',
                { b: (x) => <strong>{x}</strong>, code: (x) => <code>{x}</code> },
              )}
            </p>
            <p className="muted" style={{ margin: 0 }}>
              {tr(
                'Die Datei wird auf diesem Gerät gelesen. Übernommen werden Texte, Fotos, Videos, Sprachnachrichten und Dokumente mit ihrer ursprünglichen Zeit. Niemand bekommt dabei eine Mitteilung.',
              )}
            </p>
            <label className="btn btn-primary" aria-disabled={liest}>
              {liest ? tr('Lese …') : tr('Export auswählen')}
              <input
                type="file"
                accept=".zip,.txt,application/zip,text/plain"
                data-testid="whatsapp-import-datei"
                hidden
                disabled={liest}
                onChange={(event) => {
                  void waehlen(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
          </>
        )}
        {schritt === 'zuordnen' && quelle && ueberblick && (
          <>
            <p style={{ margin: 0 }} data-testid="whatsapp-import-ueberblick">
              {tr('{anzahl} Nachrichten vom {datum} bis {datum2}', {
                anzahl: ueberblick.anzahl,
                datum: datum(ueberblick.von),
                datum2: datum(ueberblick.bis),
              })}
              {ueberblick.medien > 0 && tr(', {medien} Medien', { medien: ueberblick.medien })}
              {ueberblick.fehlend > 0 &&
                tr(' ({fehlend} Medien fehlen im Export)', { fehlend: ueberblick.fehlend })}
              .
            </p>
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend style={{ fontWeight: 600, marginBottom: 'var(--space-2)' }}>
                {tr('Wer ist wer?')}
              </legend>
              {quelle.verlauf.absender.length === 0 && (
                <p className="muted" style={{ margin: 0 }}>
                  {tr('Im Export steht kein Absender.')}
                </p>
              )}
              {quelle.verlauf.absender.map((absender, i) => (
                <div className="field" key={absender}>
                  <label htmlFor={`whatsapp-zuordnung-${i}`}>{absender}</label>
                  <select
                    id={`whatsapp-zuordnung-${i}`}
                    className="input"
                    disabled={vorhanden.has(absender)}
                    aria-invalid={doppelt.has(absender)}
                    value={zuordnung[absender] ?? GAST}
                    onChange={(event) =>
                      setZuordnung((alt) => ({ ...alt, [absender]: event.target.value || null }))
                    }
                  >
                    <option value={GAST}>
                      {tr('Nicht zugeordnet – als „{absender}“ anzeigen', { absender })}
                    </option>
                    {mitglieder.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.anzeige}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {doppelt.size > 0 && (
                <p className="error" role="alert" style={{ margin: 0 }}>
                  {tr('Eine Person kann nur für einen WhatsApp-Namen stehen.')}
                </p>
              )}
              <LangText className="muted" style={{ margin: 0 }}>
                {tr(
                  'Zugeordnete Nachrichten zeigen die Person, ihre Fotos und Dateien gehören ihr (mit dem Hinweis „aus WhatsApp importiert“). Wer niemandem zugeordnet ist, steht mit seinem WhatsApp-Namen da. Zuordnen geht auch später: Chat-Info → WhatsApp-Import.',
                )}
              </LangText>
            </fieldset>
            {fehler && (
              <p className="error" role="alert" style={{ margin: 0 }}>
                {fehler}
              </p>
            )}
            <div className="row" style={{ gap: 'var(--space-2)' }}>
              <button type="button" className="btn" onClick={() => setSchritt('waehlen')}>
                {tr('Andere Datei')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={doppelt.size > 0}
                onClick={() => void starten()}
              >
                {tr('Importieren')}
              </button>
            </div>
          </>
        )}
        {schritt === 'laeuft' && (
          <>
            <p style={{ margin: 0 }} aria-live="polite">
              {fortschritt
                ? fortschritt.datei
                  ? tr('{erledigt} von {gesamt} Nachrichten – lade {datei}', {
                      erledigt: fortschritt.erledigt,
                      gesamt: fortschritt.gesamt,
                      datei: fortschritt.datei,
                    })
                  : tr('{erledigt} von {gesamt} Nachrichten', {
                      erledigt: fortschritt.erledigt,
                      gesamt: fortschritt.gesamt,
                    })
                : tr('Wird vorbereitet …')}
            </p>
            <progress
              value={fortschritt?.erledigt ?? 0}
              max={fortschritt?.gesamt || 1}
              aria-label={tr('Fortschritt des Imports')}
              style={{ width: '100%' }}
            />
            <p className="muted" style={{ margin: 0 }}>
              {tr(
                'Bitte die App offen lassen. Bricht es ab, geht es mit derselben Datei dort weiter.',
              )}
            </p>
            <button type="button" className="btn" onClick={() => abbruch.current?.abort()}>
              {tr('Anhalten')}
            </button>
          </>
        )}
        {schritt === 'fertig' && ergebnis && (
          <>
            <p style={{ margin: 0 }} role="status" data-testid="whatsapp-import-fertig">
              {ergebnis.angelegt === 1
                ? tr('1 Nachricht importiert.')
                : tr('{angelegt} Nachrichten importiert.', { angelegt: ergebnis.angelegt })}
              {ergebnis.schonDa > 0 &&
                tr(' {schonDa} standen schon da.', { schonDa: ergebnis.schonDa })}
            </p>
            {ergebnis.ohneMedien.length > 0 && (
              <p className="muted" style={{ margin: 0 }}>
                {tr(
                  '{anzahl} Medien konnten nicht übernommen werden; an ihrer Stelle steht ein Hinweis.',
                  { anzahl: ergebnis.ohneMedien.length },
                )}
              </p>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              {tr('Fertig')}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
