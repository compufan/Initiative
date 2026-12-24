import { useMemo, useState } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { useMyId } from '../../state/session.js';
import { miniaturSrc } from '../media/helpers.js';
import { GegenstandSheet } from './GegenstandSheet.js';
import { type Ansicht, istUeberfaellig, passt, sortieren, zaehlen } from './logik.js';
import type { GegenstandDto } from './typen.js';
import { tr } from '../../lib/sprache.js';

const ANSICHTEN: { wert: Ansicht; label: string }[] = [
  { wert: 'alle', label: tr('Alles') },
  { wert: 'ausgeliehen', label: tr('Ausgeliehen') },
  { wert: 'meine', label: tr('Bei mir') },
  { wert: 'ueberfaellig', label: tr('Überfällig') },
  { wert: 'anfragen', label: tr('Wartet auf mich') },
];

interface Props {
  liste: GegenstandDto[];
  laedt: boolean;
  fehler: boolean;
  neuLaden: () => void;
  leer: string;
  /** Unter „Meine Ausleihen“: der Chat je Gegenstand. */
  chatNamen?: Record<string, string>;
  anfang?: Ansicht;
}

/** Inventar mit Ansichten „Was ist ausgeliehen“, „Was habe ich“, überfällig. */
export function InventarListe({ liste, laedt, fehler, neuLaden, leer, chatNamen, anfang }: Props) {
  const myId = useMyId();
  const [ansicht, setAnsicht] = useState<Ansicht>(anfang ?? 'alle');
  const [offen, setOffen] = useState<string | null>(null);
  const zahlen = useMemo(() => zaehlen(liste, myId), [liste, myId]);
  const sichtbar = useMemo(
    () => sortieren(liste.filter((g) => passt(g, ansicht, myId))),
    [liste, ansicht, myId],
  );

  return (
    <div className="stack">
      <div className="inv-filter" role="group" aria-label={tr('Ansicht')}>
        {ANSICHTEN.filter((a) => a.wert === 'alle' || zahlen[a.wert] > 0 || a.wert === ansicht).map(
          (a) => (
            <button
              key={a.wert}
              type="button"
              className={`btn btn-sm${ansicht === a.wert ? ' btn-primary' : ''}`}
              aria-pressed={ansicht === a.wert}
              onClick={() => setAnsicht(a.wert)}
            >
              {a.label} ({zahlen[a.wert]})
            </button>
          ),
        )}
      </div>
      {laedt && liste.length === 0 ? (
        <Spinner label={tr('Inventar wird geladen')} />
      ) : fehler ? (
        <p className="muted">
          {tr('Das Inventar konnte nicht geladen werden.')}{' '}
          <button type="button" className="btn btn-sm" onClick={neuLaden}>
            {tr('Erneut versuchen')}
          </button>
        </p>
      ) : sichtbar.length === 0 ? (
        <p className="muted">{leer}</p>
      ) : (
        <ul className="inv-liste">
          {sichtbar.map((g) => {
            const unterwegs = g.ausleihen.filter(
              (a) => a.status === 'ausgeliehen' || a.status === 'rueckgabe',
            );
            const bei = unterwegs
              .map((a) => (a.entleiherId === myId ? tr('dir') : (a.entleiherName ?? '?')))
              .join(', ');
            const ueber = g.ausleihen.some((a) => istUeberfaellig(a));
            const wartet = g.rechte.verwalten && g.ausleihen.some((a) => a.status === 'angefragt');
            return (
              <li key={g.id}>
                <button
                  type="button"
                  className={`inv-eintrag${ueber ? ' is-ueberfaellig' : ''}`}
                  onClick={() => setOffen(g.id)}
                >
                  {g.foto ? (
                    <img className="inv-mini" src={miniaturSrc(g.foto, 48)} alt="" loading="lazy" />
                  ) : (
                    <span className="inv-mini inv-mini-leer" aria-hidden="true">
                      📦
                    </span>
                  )}
                  <span className="inv-eintrag-text">
                    <span className="inv-eintrag-name">
                      {g.name}
                      {g.menge > 1 && (
                        <span className="muted">
                          {' '}
                          {tr('· {verfuegbar}/{menge} frei', {
                            verfuegbar: g.verfuegbar,
                            menge: g.menge,
                          })}
                        </span>
                      )}
                    </span>
                    <span className="muted">
                      {unterwegs.length > 0
                        ? tr('bei {bei}{lagerort}{chatNamen}', {
                            bei,
                            lagerort: g.lagerort && ` · ${g.lagerort}`,
                            chatNamen:
                              chatNamen?.[g.conversationId] && ` · ${chatNamen[g.conversationId]}`,
                          })
                        : g.verfuegbar > 0
                          ? tr('da{lagerort}{chatNamen}', {
                              lagerort: g.lagerort && ` · ${g.lagerort}`,
                              chatNamen:
                                chatNamen?.[g.conversationId] &&
                                ` · ${chatNamen[g.conversationId]}`,
                            })
                          : tr('vergeben{lagerort}{chatNamen}', {
                              lagerort: g.lagerort && ` · ${g.lagerort}`,
                              chatNamen:
                                chatNamen?.[g.conversationId] &&
                                ` · ${chatNamen[g.conversationId]}`,
                            })}
                    </span>
                  </span>
                  {ueber && <span className="inv-marke">{tr('überfällig')}</span>}
                  {wartet && <span className="inv-marke inv-marke-neu">{tr('Anfrage')}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {offen && <GegenstandSheet gegenstandId={offen} onClose={() => setOffen(null)} />}
    </div>
  );
}
