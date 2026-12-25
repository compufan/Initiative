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
import { dateiVergessen } from '../../state/dateiVergessen.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { gebiet, tr } from '../../lib/sprache.js';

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

const SPEICHERORT = {
  server: { icon: '🖥️', name: tr('Auf dem Server') },
  box: { icon: '🗄️', name: tr('In der Storage Box') },
  unterwegs: { icon: '🚚', name: tr('Zieht gerade in die Storage Box um') },
} as const;

const WEG_TEXT: Record<string, string> = {
  gespraech: tr('Chat'),
  sammlung: tr('Sammlung'),
  einzelrecht: tr('Einzelfreigabe'),
  termin: tr('Termin'),
  kasse: tr('Kasse'),
  profilbild: tr('Profilbild'),
  gruppenbild: tr('Gruppenbild'),
  gruppenbild_link: tr('Gruppenbild (Einladungslink)'),
  sticker_oeffentlich: tr('Öffentlicher Sticker'),
  sticker_eigenes: tr('Eigenes Sticker-Paket'),
  sticker_gespraech: tr('Sticker im Chat'),
};

const WEITERGABE: { wert: Weitergabe; label: string; hinweis: string }[] = [
  {
    wert: 'alle',
    label: tr('Wie eingestellt'),
    hinweis: tr(
      'Wer die Datei sieht, darf sie so weitergeben, wie es deine Einstellung „Meine Bilder in Sammlungen“ erlaubt.',
    ),
  },
  {
    wert: 'niemand',
    label: tr('Niemand ausser mir'),
    hinweis: tr(
      'Niemand kann sie in Chats stellen, weiterleiten, in Sammlungen legen, an Termine hängen oder exportieren. Teilt jemand eine Sammlung, in der sie liegt, sehen sie die neu Hinzugekommenen nicht.',
    ),
  },
  {
    wert: 'liste',
    label: tr('Bestimmte Personen nicht'),
    hinweis: tr('Unten bei „Wer sie sieht“ wählst du, wer sie nicht weitergeben darf.'),
  },
];

function datum(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(gebiet(), {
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
      setFehler(error instanceof Error ? error.message : tr('Übersicht nicht ladbar'));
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
      toast(error instanceof Error ? error.message : tr('Hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function ueberallLoeschen() {
    if (busy) return;
    setBusy(true);
    try {
      await api.media.ueberallLoeschen(attachmentId);
      toast(tr('Überall gelöscht.'), 'success');
      setLoeschFrage(false);
      dateiVergessen(daten?.wurzelId ?? attachmentId, attachmentId);
      onClose();
      onGeloescht?.();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Löschen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const gesehen = daten?.personen.filter((person) => person.sieht) ?? [];
  const ohne = daten?.personen.filter((person) => !person.sieht) ?? [];

  return (
    <>
      <Sheet open={open} onClose={onClose} title={tr('Wo ist diese Datei?')} variant="sheet">
        {!daten && !fehler && <Spinner label={tr('Übersicht wird geladen …')} />}
        {fehler && <p className="fil-hint fil-hint-warn">{fehler}</p>}
        {daten && (
          <div className="stack" data-testid="datei-uebersicht">
            <p className="fil-meta">
              {tr('{fileName} · {formatBytes} · nur du siehst diese Übersicht', {
                fileName: daten.datei.fileName ?? tr('Datei'),
                formatBytes: formatBytes(daten.datei.size),
              })}
            </p>
            {daten.gesperrt && (
              <p className="fil-hint fil-hint-warn" role="status">
                {tr('🔒 Gesperrt – niemand ausser dir sieht diese Datei, egal wo sie liegt.')}
              </p>
            )}
            {daten.e2e && (
              <p className="fil-hint" role="note">
                {tr(
                  '🔐 Ende-zu-Ende-verschlüsselt. Wer den Schlüssel schon bekommen hat, behält ihn auf seinem Gerät – Zurückziehen und Sperren beenden nur, dass Schlüssel und Datei weiter ausgeliefert werden.',
                )}
              </p>
            )}
            {daten.speicherort && (
              <section className="stack" aria-label={tr('Speicherort')}>
                <h3 className="fil-abschnitt">{tr('Speicherort')}</h3>
                <p className="fil-ort" data-testid="datei-speicherort">
                  <span aria-hidden="true">{SPEICHERORT[daten.speicherort].icon}</span>
                  <span className="fil-ort-text">
                    <strong>{SPEICHERORT[daten.speicherort].name}</strong>
                  </span>
                </p>
              </section>
            )}
            {/* --- Wo sie liegt --- */}
            <section className="stack" aria-label={tr('Wo sie geteilt ist')}>
              <h3 className="fil-abschnitt">{tr('Wo sie geteilt ist')}</h3>
              {daten.orte.length === 0 ? (
                <p className="fil-hint">{tr('Nirgends geteilt – nur bei dir.')}</p>
              ) : (
                <ul className="fil-orte">
                  {daten.orte.map((ort) => (
                    <li key={`${ort.art}:${ort.bezug ?? ''}`} className="list-row fil-ort">
                      <span aria-hidden="true">{ORT_ICON[ort.art]}</span>
                      <span className="fil-ort-text">
                        <strong>{ort.name}</strong>
                        <span className="fil-meta">{`${
                          ort.art === 'chat' && !ort.eigen && ort.vonName
                            ? tr('von {vonName} weitergegeben', { vonName: ort.vonName })
                            : ort.art === 'sammlung' && !ort.eigen && ort.vonName
                              ? tr('von {vonName} abgelegt', { vonName: ort.vonName })
                              : ort.eigen
                                ? tr('von dir')
                                : ''
                        }${ort.anzahl > 1 ? ` · ${ort.anzahl}×` : ''}${ort.seit ? ` · ${datum(ort.seit)}` : ''}${ort.art === 'chat' ? tr(' · auch in der Sammlung des Chats') : ''}${ort.zurueckgezogen ? tr(' · Freigabe zurückgezogen') : ''}`}</span>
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
                                tr('Wieder freigegeben.'),
                              )
                            }
                          >
                            {tr('Wieder freigeben')}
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
                                  ? tr(
                                      'Freigabe zurückgezogen – die Nachricht bleibt, die Datei nicht.',
                                    )
                                  : tr('Zurückgenommen.'),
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
            <section className="stack" aria-label={tr('Wer sie sieht')}>
              <h3 className="fil-abschnitt">
                {tr('Wer sie sieht ({anzahl})', { anzahl: gesehen.length })}
              </h3>
              {daten.alleAngemeldeten && (
                <p className="fil-hint">
                  {tr(
                    'Als Profilbild, öffentlicher Sticker oder Gruppenbild mit offenem Einladungslink sieht sie jede angemeldete Person.',
                  )}
                </p>
              )}
              {gesehen.length === 0 && ohne.length === 0 && (
                <p className="fil-hint">{tr('Niemand ausser dir.')}</p>
              )}
              <ul className="fil-orte">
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
                          ? tr('{name} sieht die Datei nicht mehr – über keinen Weg.', {
                              name: person.name,
                            })
                          : tr('{name} ist wieder zugelassen.', { name: person.name }),
                      )
                    }
                    onWeitergabe={(verboten) =>
                      void tun(
                        () =>
                          api.media.schutzPerson(attachmentId, person.id, {
                            weitergabeVerboten: verboten,
                          }),
                        verboten
                          ? tr('{name} darf sie nicht weitergeben.', { name: person.name })
                          : tr('{name} darf sie wieder weitergeben.', { name: person.name }),
                      )
                    }
                  />
                ))}
              </ul>
            </section>
            {/* --- Weitergeben --- */}
            <section className="stack" aria-label={tr('Weitergeben')}>
              <h3 className="fil-abschnitt">{tr('Weitergeben an Dritte')}</h3>
              <div role="radiogroup" className="stack">
                {WEITERGABE.map((option) => (
                  <button
                    key={option.wert}
                    type="button"
                    role="radio"
                    aria-checked={daten.weitergabe === option.wert}
                    className={`btn btn-block fil-option ${
                      daten.weitergabe === option.wert ? 'btn-primary' : 'btn-ghost'
                    }`}
                    disabled={busy}
                    onClick={() =>
                      daten.weitergabe !== option.wert &&
                      void tun(
                        () => api.media.schutz(attachmentId, { weitergabe: option.wert }),
                        tr('Gespeichert.'),
                      )
                    }
                  >
                    <strong>{option.label}</strong>
                    <span className="fil-option-hinweis">{option.hinweis}</span>
                  </button>
                ))}
              </div>
            </section>
            {/* --- Überall --- */}
            <section className="stack" aria-label={tr('Überall')}>
              <button
                type="button"
                className="btn btn-block"
                disabled={busy}
                data-testid="datei-sperren"
                onClick={() =>
                  void tun(
                    () => api.media.schutz(attachmentId, { gesperrt: !daten.gesperrt }),
                    daten.gesperrt
                      ? tr('Entsperrt – alle Freigaben gelten wieder.')
                      : tr('Gesperrt – nur du siehst sie noch.'),
                  )
                }
              >
                {daten.gesperrt
                  ? tr('🔓 Entsperren')
                  : tr('🔒 Überall sperren (Datei bleibt erhalten)')}
              </button>
              <button
                type="button"
                className="btn btn-block btn-danger"
                disabled={busy}
                onClick={() => setLoeschFrage(true)}
              >
                {tr('🗑️ Überall löschen')}
              </button>
            </section>
          </div>
        )}
      </Sheet>
      <ConfirmDialog
        open={loeschFrage}
        title={tr('Überall löschen?')}
        description={tr(
          'Die Datei verschwindet aus allen Chats, Sammlungen, Terminen und der Kasse – auch dort, wo andere sie weitergegeben haben. Nachrichten, die nur aus dieser Datei bestanden, gelten als gelöscht. Das lässt sich nicht rückgängig machen.',
        )}
        confirmLabel={tr('Überall löschen')}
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
    .map((weg) =>
      weg.name ? `${WEG_TEXT[weg.art] ?? weg.art} ${tr('„{name}“', { name: weg.name })}` : weg.satz,
    )
    .join(' · ');
  return (
    <li className="list-row fil-ort" data-testid="datei-person">
      <span aria-hidden="true">{person.verwehrt ? '🚫' : person.sieht ? '👁️' : '·'}</span>
      <span className="fil-ort-text">
        <strong>{person.name}</strong>
        <span className="fil-meta">
          {person.verwehrt
            ? wege
              ? tr('ausgeschlossen – käme sonst über {wege}', { wege })
              : tr('ausgeschlossen')
            : gesperrt
              ? wege
                ? tr('gesperrt – sonst über {wege}', { wege })
                : tr('gesperrt')
              : wege || tr('kein Weg mehr')}
        </span>
        {liste && (
          <label className="fil-meta">
            <input
              type="checkbox"
              checked={person.weitergabeVerboten}
              disabled={busy}
              onChange={(event) => onWeitergabe(event.target.checked)}
            />{' '}
            {tr('darf nicht weitergeben')}
          </label>
        )}
      </span>
      <button
        type="button"
        className={person.verwehrt ? 'btn btn-sm' : 'btn btn-sm btn-ghost'}
        disabled={busy}
        onClick={() => onVerwehren(!person.verwehrt)}
      >
        {person.verwehrt ? tr('Wieder zulassen') : tr('Ausschliessen')}
      </button>
    </li>
  );
}
