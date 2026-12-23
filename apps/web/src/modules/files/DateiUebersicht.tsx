import { useCallback, useEffect, useState } from 'react';
import { BearbeitungsAbschnitt } from './BearbeitungsZeile.js';
import {
  ORT_ZURUECK,
  formatBytes,
  type DateiOrt,
  type DateiPerson,
  type DateiUebersichtDto,
  type Weitergabe,
} from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';

interface DateiUebersichtProps {
  open: boolean;
  onClose: () => void;
  attachmentId: string;
  /** Nach „überall löschen“: die Datei ist fort, die Ansicht sollte schliessen. */
  onGeloescht?: () => void;
}

const ORT_ICON: Record<DateiOrt['art'], string> = {
  chat: '💬',
  sammlung: '📁',
  einzelrecht: '👤',
  termin: '📅',
  kasse: '💶',
  profilbild: '🙂',
  gruppenbild: '👥',
  sticker: '🏷️',
};

const WEG_TEXT: Record<string, string> = {
  gespraech: 'Chat',
  sammlung: 'Sammlung',
  einzelrecht: 'Einzelfreigabe',
  termin: 'Termin',
  kasse: 'Kasse',
  profilbild: 'Profilbild',
  gruppenbild: 'Gruppenbild',
  gruppenbild_link: 'Gruppenbild (Einladungslink)',
  sticker_oeffentlich: 'Öffentlicher Sticker',
  sticker_eigenes: 'Eigenes Sticker-Paket',
  sticker_gespraech: 'Sticker im Chat',
};

const WEITERGABE: { wert: Weitergabe; label: string; hinweis: string }[] = [
  {
    wert: 'alle',
    label: 'Wie eingestellt',
    hinweis:
      'Wer die Datei sieht, darf sie so weitergeben, wie es deine Einstellung „Meine Bilder in Sammlungen“ erlaubt.',
  },
  {
    wert: 'niemand',
    label: 'Niemand ausser mir',
    hinweis:
      'Niemand kann sie in Chats stellen, weiterleiten, in Sammlungen legen, an Termine hängen oder exportieren. Teilt jemand eine Sammlung, in der sie liegt, sehen sie die neu Hinzugekommenen nicht.',
  },
  {
    wert: 'liste',
    label: 'Bestimmte Personen nicht',
    hinweis: 'Unten bei „Wer sie sieht“ wählst du, wer sie nicht weitergeben darf.',
  },
];

function datum(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('de-DE', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * „Wo ist diese Datei?“ – nur für die Person, der die Datei gehört.
 *
 * Wie ein Wert in Rust: Die Datei hat genau eine Besitzerin, alle anderen
 * haben sie nur geliehen – über einen Chat, eine Sammlung, ein Einzelrecht,
 * einen Termin. Hier sieht die Besitzerin jede Leihe und kann sie
 * zurücknehmen: einen einzelnen Weg, eine Person (die dann über KEINEN Weg
 * mehr drankommt), alles auf einmal (sperren) – oder die Datei überall
 * löschen. Und sie bestimmt, ob andere sie weitergeben dürfen.
 *
 * Die Regeln stehen auf dem Server (Migration 0090); diese Ansicht zeigt nur,
 * was er sagt, und lädt nach jeder Änderung neu.
 */
export function DateiUebersicht({
  open,
  onClose,
  attachmentId,
  onGeloescht,
}: DateiUebersichtProps) {
  const [daten, setDaten] = useState<DateiUebersichtDto | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loeschFrage, setLoeschFrage] = useState(false);

  const laden = useCallback(async () => {
    try {
      setDaten(await api.media.uebersicht(attachmentId));
      setFehler(null);
    } catch (error) {
      setFehler(error instanceof Error ? error.message : 'Übersicht nicht ladbar');
    }
  }, [attachmentId]);

  useEffect(() => {
    if (open) void laden();
  }, [open, laden]);

  async function tun(was: () => Promise<unknown>, erfolg: string) {
    if (busy) return;
    setBusy(true);
    try {
      await was();
      toast(erfolg, 'success');
      await laden();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Hat nicht geklappt', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function ueberallLoeschen() {
    if (busy) return;
    setBusy(true);
    try {
      await api.media.ueberallLoeschen(attachmentId);
      toast('Überall gelöscht.', 'success');
      setLoeschFrage(false);
      onClose();
      onGeloescht?.();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Löschen fehlgeschlagen', 'error');
    } finally {
      setBusy(false);
    }
  }

  const gesehen = daten?.personen.filter((person) => person.sieht) ?? [];
  const ohne = daten?.personen.filter((person) => !person.sieht) ?? [];

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Wo ist diese Datei?" variant="sheet">
        {!daten && !fehler && <Spinner label="Übersicht wird geladen …" />}
        {fehler && <p className="fil-hint fil-hint-warn">{fehler}</p>}
        {daten && (
          <div className="stack" data-testid="datei-uebersicht">
            <p className="fil-meta">
              {daten.datei.fileName ?? 'Datei'} · {formatBytes(daten.datei.size)} · nur du siehst
              diese Übersicht
            </p>
            {daten.gesperrt && (
              <p className="fil-hint fil-hint-warn" role="status">
                🔒 Gesperrt – niemand ausser dir sieht diese Datei, egal wo sie liegt.
              </p>
            )}
            {daten.e2e && (
              <p className="fil-hint" role="note">
                🔐 Ende-zu-Ende-verschlüsselt. Wer den Schlüssel schon bekommen hat, behält ihn auf
                seinem Gerät – Zurückziehen und Sperren beenden nur, dass Schlüssel und Datei weiter
                ausgeliefert werden.
              </p>
            )}

            {/* --- Wo sie liegt --- */}
            <section className="stack" aria-label="Wo sie liegt">
              <h3 className="fil-abschnitt">Wo sie liegt</h3>
              {daten.orte.length === 0 ? (
                <p className="fil-hint">Nirgends geteilt – nur bei dir.</p>
              ) : (
                <ul className="list">
                  {daten.orte.map((ort) => (
                    <li key={`${ort.art}:${ort.bezug ?? ''}`} className="list-row fil-ort">
                      <span aria-hidden="true">{ORT_ICON[ort.art]}</span>
                      <span className="fil-ort-text">
                        <strong className="truncate">{ort.name}</strong>
                        <span className="fil-meta">
                          {ort.art === 'chat' && !ort.eigen && ort.vonName
                            ? `von ${ort.vonName} weitergegeben`
                            : ort.art === 'sammlung' && !ort.eigen && ort.vonName
                              ? `von ${ort.vonName} abgelegt`
                              : ort.eigen
                                ? 'von dir'
                                : ''}
                          {ort.anzahl > 1 ? ` · ${ort.anzahl}×` : ''}
                          {ort.seit ? ` · ${datum(ort.seit)}` : ''}
                          {ort.art === 'chat' ? ' · auch in der Sammlung des Chats' : ''}
                          {ort.zurueckgezogen ? ' · Freigabe zurückgezogen' : ''}
                        </span>
                      </span>
                      {ort.entziehbar &&
                        (ort.art === 'chat' && ort.zurueckgezogen ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void tun(
                                () =>
                                  api.media.entziehen(attachmentId, {
                                    art: 'chat',
                                    bezug: ort.bezug,
                                    wieder: true,
                                  }),
                                'Wieder freigegeben.',
                              )
                            }
                          >
                            Wieder freigeben
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={busy}
                            title={ORT_ZURUECK[ort.art]}
                            onClick={() =>
                              void tun(
                                () =>
                                  api.media.entziehen(attachmentId, {
                                    art: ort.art,
                                    bezug: ort.bezug,
                                  }),
                                ort.art === 'chat'
                                  ? 'Freigabe zurückgezogen – die Nachricht bleibt, die Datei nicht.'
                                  : 'Zurückgenommen.',
                              )
                            }
                          >
                            {ORT_ZURUECK[ort.art]}
                          </button>
                        ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <BearbeitungsAbschnitt attachmentId={attachmentId} />

            {/* --- Wer sie sieht --- */}
            <section className="stack" aria-label="Wer sie sieht">
              <h3 className="fil-abschnitt">Wer sie sieht ({gesehen.length})</h3>
              {daten.alleAngemeldeten && (
                <p className="fil-hint">
                  Als Profilbild, öffentlicher Sticker oder Gruppenbild mit offenem Einladungslink
                  sieht sie jede angemeldete Person.
                </p>
              )}
              {gesehen.length === 0 && ohne.length === 0 && (
                <p className="fil-hint">Niemand ausser dir.</p>
              )}
              <ul className="list">
                {[...gesehen, ...ohne].map((person) => (
                  <PersonZeile
                    key={person.id}
                    person={person}
                    liste={daten.weitergabe === 'liste'}
                    gesperrt={daten.gesperrt}
                    busy={busy}
                    onVerwehren={(an) =>
                      void tun(
                        () =>
                          api.media.schutzPerson(attachmentId, person.id, { sehenVerwehrt: an }),
                        an
                          ? `${person.name} sieht die Datei nicht mehr – über keinen Weg.`
                          : `${person.name} ist wieder zugelassen.`,
                      )
                    }
                    onWeitergabe={(verboten) =>
                      void tun(
                        () =>
                          api.media.schutzPerson(attachmentId, person.id, {
                            weitergabeVerboten: verboten,
                          }),
                        verboten
                          ? `${person.name} darf sie nicht weitergeben.`
                          : `${person.name} darf sie wieder weitergeben.`,
                      )
                    }
                  />
                ))}
              </ul>
            </section>

            {/* --- Weitergeben --- */}
            <section className="stack" aria-label="Weitergeben">
              <h3 className="fil-abschnitt">Weitergeben an Dritte</h3>
              <div role="radiogroup" className="stack">
                {WEITERGABE.map((option) => (
                  <button
                    key={option.wert}
                    type="button"
                    role="radio"
                    aria-checked={daten.weitergabe === option.wert}
                    className={
                      daten.weitergabe === option.wert
                        ? 'btn btn-block btn-primary'
                        : 'btn btn-block btn-ghost'
                    }
                    disabled={busy}
                    onClick={() =>
                      daten.weitergabe !== option.wert &&
                      void tun(
                        () => api.media.schutz(attachmentId, { weitergabe: option.wert }),
                        'Gespeichert.',
                      )
                    }
                  >
                    <strong>{option.label}</strong>
                    <span className="fil-meta"> — {option.hinweis}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* --- Überall --- */}
            <section className="stack" aria-label="Überall">
              <button
                type="button"
                className="btn btn-block"
                disabled={busy}
                data-testid="datei-sperren"
                onClick={() =>
                  void tun(
                    () => api.media.schutz(attachmentId, { gesperrt: !daten.gesperrt }),
                    daten.gesperrt
                      ? 'Entsperrt – alle Freigaben gelten wieder.'
                      : 'Gesperrt – nur du siehst sie noch.',
                  )
                }
              >
                {daten.gesperrt ? '🔓 Entsperren' : '🔒 Überall sperren (Datei bleibt erhalten)'}
              </button>
              <button
                type="button"
                className="btn btn-block btn-danger"
                disabled={busy}
                onClick={() => setLoeschFrage(true)}
              >
                🗑️ Überall löschen
              </button>
            </section>
          </div>
        )}
      </Sheet>
      <ConfirmDialog
        open={loeschFrage}
        title="Überall löschen?"
        description="Die Datei verschwindet aus allen Chats, Sammlungen, Terminen und der Kasse – auch dort, wo andere sie weitergegeben haben. Nachrichten, die nur aus dieser Datei bestanden, gelten als gelöscht. Das lässt sich nicht rückgängig machen."
        confirmLabel="Überall löschen"
        danger
        busy={busy}
        onCancel={() => setLoeschFrage(false)}
        onConfirm={() => void ueberallLoeschen()}
      />
    </>
  );
}

function PersonZeile({
  person,
  liste,
  gesperrt,
  busy,
  onVerwehren,
  onWeitergabe,
}: {
  person: DateiPerson;
  liste: boolean;
  gesperrt: boolean;
  busy: boolean;
  onVerwehren: (an: boolean) => void;
  onWeitergabe: (verboten: boolean) => void;
}) {
  const wege = person.wege
    .map((weg) => (weg.name ? `${WEG_TEXT[weg.art] ?? weg.art} „${weg.name}“` : weg.satz))
    .join(' · ');
  return (
    <li className="list-row fil-ort" data-testid="datei-person">
      <span aria-hidden="true">{person.verwehrt ? '🚫' : person.sieht ? '👁️' : '·'}</span>
      <span className="fil-ort-text">
        <strong className="truncate">{person.name}</strong>
        <span className="fil-meta">
          {person.verwehrt
            ? `ausgeschlossen${wege ? ` – käme sonst über ${wege}` : ''}`
            : gesperrt
              ? `gesperrt${wege ? ` – sonst über ${wege}` : ''}`
              : wege || 'kein Weg mehr'}
        </span>
        {liste && (
          <label className="fil-meta">
            <input
              type="checkbox"
              checked={person.weitergabeVerboten}
              disabled={busy}
              onChange={(event) => onWeitergabe(event.target.checked)}
            />{' '}
            darf nicht weitergeben
          </label>
        )}
      </span>
      <button
        type="button"
        className={person.verwehrt ? 'btn btn-sm' : 'btn btn-sm btn-ghost'}
        disabled={busy}
        onClick={() => onVerwehren(!person.verwehrt)}
      >
        {person.verwehrt ? 'Wieder zulassen' : 'Ausschliessen'}
      </button>
    </li>
  );
}
