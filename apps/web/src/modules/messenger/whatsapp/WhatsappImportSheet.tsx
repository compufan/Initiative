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
        anzeige: m.userId === myId ? `${memberName(m)} (du)` : memberName(m),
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
      setFehler(error instanceof Error ? error.message : 'Die Datei ließ sich nicht lesen.');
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
        toast('Import angehalten – mit derselben Datei geht es später weiter.', 'info');
        onClose();
        return;
      }
      setFehler(
        `${error instanceof Error ? error.message : 'Import fehlgeschlagen'}. ` +
          'Mit derselben Datei geht es dort weiter, wo er stehen blieb.',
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

  const datum = (zeit: Date | undefined) => (zeit ? zeit.toLocaleDateString('de-DE') : '–');

  return (
    <Sheet open={open} onClose={schliessen} title="WhatsApp-Chat importieren">
      <div className="stack whatsapp-import" data-testid="whatsapp-import">
        {schritt === 'waehlen' && (
          <>
            <p style={{ margin: 0 }}>
              In WhatsApp im Chat <strong>⋮ → Mehr → Chat exportieren</strong> (iPhone: Name des
              Chats → <strong>Chat exportieren</strong>) wählen, „Medien hinzufügen“ oder „Ohne
              Medien“, und die ZIP-Datei hier auswählen. Auch die nackte <code>_chat.txt</code>{' '}
              geht.
            </p>
            <p className="muted" style={{ margin: 0 }}>
              Die Datei wird auf diesem Gerät gelesen. Übernommen werden Texte, Fotos, Videos,
              Sprachnachrichten und Dokumente mit ihrer ursprünglichen Zeit. Niemand bekommt dabei
              eine Mitteilung.
            </p>
            <label className="btn btn-primary" aria-disabled={liest}>
              {liest ? 'Lese …' : 'Export auswählen'}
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
              {ueberblick.anzahl} Nachrichten vom {datum(ueberblick.von)} bis{' '}
              {datum(ueberblick.bis)}
              {ueberblick.medien > 0 && `, ${ueberblick.medien} Medien`}
              {ueberblick.fehlend > 0 && ` (${ueberblick.fehlend} Medien fehlen im Export)`}.
            </p>
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend style={{ fontWeight: 600, marginBottom: 'var(--space-2)' }}>
                Wer ist wer?
              </legend>
              {quelle.verlauf.absender.length === 0 && (
                <p className="muted" style={{ margin: 0 }}>
                  Im Export steht kein Absender.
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
                    <option value={GAST}>Nicht zugeordnet – als „{absender}“ anzeigen</option>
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
                  Eine Person kann nur für einen WhatsApp-Namen stehen.
                </p>
              )}
              <p className="muted" style={{ margin: 0 }}>
                Zugeordnete Nachrichten zeigen die Person, ihre Fotos und Dateien gehören ihr (mit
                dem Hinweis „aus WhatsApp importiert“). Wer niemandem zugeordnet ist, steht mit
                seinem WhatsApp-Namen da. Zuordnen geht auch später: Chat-Info → WhatsApp-Import.
              </p>
            </fieldset>
            {fehler && (
              <p className="error" role="alert" style={{ margin: 0 }}>
                {fehler}
              </p>
            )}
            <div className="row" style={{ gap: 'var(--space-2)' }}>
              <button type="button" className="btn" onClick={() => setSchritt('waehlen')}>
                Andere Datei
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={doppelt.size > 0}
                onClick={() => void starten()}
              >
                Importieren
              </button>
            </div>
          </>
        )}

        {schritt === 'laeuft' && (
          <>
            <p style={{ margin: 0 }} aria-live="polite">
              {fortschritt
                ? `${fortschritt.erledigt} von ${fortschritt.gesamt} Nachrichten`
                : 'Wird vorbereitet …'}
              {fortschritt?.datei ? ` – lade ${fortschritt.datei}` : ''}
            </p>
            <progress
              value={fortschritt?.erledigt ?? 0}
              max={fortschritt?.gesamt || 1}
              aria-label="Fortschritt des Imports"
              style={{ width: '100%' }}
            />
            <p className="muted" style={{ margin: 0 }}>
              Bitte die App offen lassen. Bricht es ab, geht es mit derselben Datei dort weiter.
            </p>
            <button type="button" className="btn" onClick={() => abbruch.current?.abort()}>
              Anhalten
            </button>
          </>
        )}

        {schritt === 'fertig' && ergebnis && (
          <>
            <p style={{ margin: 0 }} role="status" data-testid="whatsapp-import-fertig">
              {ergebnis.angelegt === 1
                ? '1 Nachricht importiert.'
                : `${ergebnis.angelegt} Nachrichten importiert.`}
              {ergebnis.schonDa > 0 && ` ${ergebnis.schonDa} standen schon da.`}
            </p>
            {ergebnis.ohneMedien.length > 0 && (
              <p className="muted" style={{ margin: 0 }}>
                {ergebnis.ohneMedien.length} Medien konnten nicht übernommen werden; an ihrer Stelle
                steht ein Hinweis.
              </p>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Fertig
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
