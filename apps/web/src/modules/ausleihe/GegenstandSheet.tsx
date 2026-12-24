import { useState } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { isoNachLokal, lokalNachIso } from '../aufgaben/helpers.js';
import { mediaSrc } from '../media/helpers.js';
import { memberName, useMembers } from '../polls/usePoll.js';
import { AusleihenFormular } from './AusleihenFormular.js';
import { GegenstandFormular } from './GegenstandFormular.js';
import { ausleiheApi } from './ausleiheApi.js';
import { STATUS_TEXT, aktionen, datumText, istUeberfaellig } from './logik.js';
import type { AusleiheDto, GegenstandDto } from './typen.js';
import { useGegenstand } from './useInventar.js';
import { tr } from '../../lib/sprache.js';

/** Ein Gegenstand: Angaben, wer ihn gerade hat, Aktionen und Verlauf. */
export function GegenstandSheet({
  gegenstandId,
  onClose,
}: {
  gegenstandId: string;
  onClose: () => void;
}) {
  const myId = useMyId();
  const { g, neuLaden } = useGegenstand(gegenstandId);
  const members = useMembers(g?.conversationId ?? null);
  const [ausleihen, setAusleihen] = useState(false);
  const [bearbeiten, setBearbeiten] = useState(false);

  if (g === undefined) {
    return (
      <Sheet open onClose={onClose} title={tr('Gegenstand')}>
        <Spinner label={tr('Wird geladen')} />
      </Sheet>
    );
  }
  if (g === null) {
    return (
      <Sheet open onClose={onClose} title={tr('Gegenstand')}>
        <p className="muted">{tr('Diesen Gegenstand gibt es nicht mehr.')}</p>
      </Sheet>
    );
  }

  const besitzer = g.besitzerId
    ? g.besitzerId === myId
      ? tr('dir')
      : (g.besitzerName ?? memberName(members, g.besitzerId, myId))
    : tr('der Gruppe');
  const darfAusleihen = g.besitzerId !== myId || g.rechte.verwalten;

  async function loeschen() {
    if (!g) return;
    if (!window.confirm(tr('„{name}“ mit seinem Verlauf löschen?', { name: g.name }))) return;
    try {
      await ausleiheApi.loeschen(g.id);
      onClose();
    } catch (fehler) {
      toast(fehler instanceof ApiError ? fehler.message : tr('Nicht gelöscht'), 'error');
    }
  }

  return (
    <Sheet open onClose={onClose} title={g.name}>
      <div className="inv-detail">
        {g.foto && <img className="inv-foto" src={mediaSrc(g.foto)} alt={g.name} loading="lazy" />}
        <dl className="inv-angaben">
          <dt>{tr('Gehört')}</dt>
          <dd>
            {besitzer}
            {g.besitzerWeg && tr(' (nicht mehr im Chat – die Admins verwalten)')}
          </dd>
          <dt>{tr('Frei')}</dt>
          <dd data-testid="inv-frei">
            {tr('{verfuegbar} von {menge}', { verfuegbar: g.verfuegbar, menge: g.menge })}
          </dd>
          {g.kategorie && (
            <>
              <dt>{tr('Kategorie')}</dt>
              <dd>{g.kategorie}</dd>
            </>
          )}
          {g.lagerort && (
            <>
              <dt>{tr('Lagerort')}</dt>
              <dd>{g.lagerort}</dd>
            </>
          )}
          {g.zustand && (
            <>
              <dt>{tr('Zustand')}</dt>
              <dd>{g.zustand}</dd>
            </>
          )}
        </dl>
        {g.beschreibung && <p className="inv-beschreibung">{g.beschreibung}</p>}
      </div>
      <div className="row inv-knoepfe">
        {darfAusleihen && (
          <button type="button" className="btn btn-primary" onClick={() => setAusleihen(true)}>
            {g.rechte.verwalten ? tr('Verleihen') : tr('Ausleihen')}
          </button>
        )}
        {g.rechte.verwalten && (
          <>
            <button type="button" className="btn" onClick={() => setBearbeiten(true)}>
              {tr('Bearbeiten')}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void loeschen()}>
              {tr('Löschen')}
            </button>
          </>
        )}
      </div>
      <section className="stack" aria-label={tr('Gerade unterwegs')}>
        <strong>{tr('Gerade')}</strong>
        {g.ausleihen.length === 0 ? (
          <p className="muted">{tr('Niemand hat etwas davon – alles da.')}</p>
        ) : (
          <ul className="inv-ausleihen">
            {g.ausleihen.map((a) => (
              <li key={a.id}>
                <AusleiheZeile a={a} g={g} onStand={neuLaden} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {g.verlauf.length > 0 && (
        <details className="inv-verlauf">
          <summary>{tr('Verlauf ({anzahl})', { anzahl: g.verlauf.length })}</summary>
          <ul className="inv-ausleihen">
            {g.verlauf.map((a) => (
              <li key={a.id} className="muted">
                {wer(a, myId)} · {a.menge > 1 ? `${a.menge}× · ` : ''}
                {STATUS_TEXT[a.status]}
                {a.zurueckAt && ` ${datumText(a.zurueckAt)}`}
                {!a.zurueckAt && ` ${datumText(a.createdAt)}`}
                {a.rueckgabeNotiz && ` – ${a.rueckgabeNotiz}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {ausleihen && (
        <AusleihenFormular gegenstand={g} onClose={() => setAusleihen(false)} onFertig={neuLaden} />
      )}
      {bearbeiten && (
        <GegenstandFormular
          conversationId={g.conversationId}
          gegenstand={g}
          onClose={() => setBearbeiten(false)}
          onGespeichert={neuLaden}
        />
      )}
    </Sheet>
  );
}

function wer(a: AusleiheDto, myId: string): string {
  if (a.entleiherId === myId) return tr('Du');
  return a.entleiherName ?? tr('Gelöschtes Konto');
}

/** Eine offene Ausleihe mit den Knöpfen, die ich hier drücken darf. */
function AusleiheZeile({
  a,
  g,
  onStand,
}: {
  a: AusleiheDto;
  g: GegenstandDto;
  onStand: () => void;
}) {
  const myId = useMyId();
  const darf = aktionen(a, g, myId);
  const [busy, setBusy] = useState(false);
  const [teil, setTeil] = useState(String(a.menge));
  const [neuBis, setNeuBis] = useState<string | null>(null);
  const ueberfaellig = istUeberfaellig(a);

  async function tun(f: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await f();
      toast(ok, 'success');
      onStand();
    } catch (fehler) {
      toast(fehler instanceof ApiError ? fehler.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }
  const menge = a.menge > 1 ? Number(teil) || a.menge : undefined;

  return (
    <div className={`inv-ausleihe${ueberfaellig ? ' is-ueberfaellig' : ''}`}>
      <div>
        <strong>{wer(a, myId)}</strong>
        {a.menge > 1 && tr(' · {menge} Stück', { menge: a.menge })} · {STATUS_TEXT[a.status]}
        {ueberfaellig && <span className="inv-marke"> {tr('überfällig')}</span>}
        {!a.entleiherImChat && <span className="muted"> {tr('(nicht mehr im Chat)')}</span>}
      </div>
      <div className="muted">
        {a.status === 'reserviert' || a.status === 'angefragt'
          ? `${datumText(a.von)} – ${a.bis ? datumText(a.bis) : tr('offen')}${a.zurueckgefordertAt && tr(' · zurückgefordert')}${a.eventTitel && ` · 📅 ${a.eventTitel}`}`
          : a.bis
            ? tr('seit {datumText} · zurück bis {datumText2}{zurueckgefordertAt}{eventTitel}', {
                datumText: datumText(a.ausgegebenAt ?? a.von),
                datumText2: datumText(a.bis),
                zurueckgefordertAt: a.zurueckgefordertAt && tr(' · zurückgefordert'),
                eventTitel: a.eventTitel && ` · 📅 ${a.eventTitel}`,
              })
            : tr('seit {datumText}{zurueckgefordertAt}{eventTitel}', {
                datumText: datumText(a.ausgegebenAt ?? a.von),
                zurueckgefordertAt: a.zurueckgefordertAt && tr(' · zurückgefordert'),
                eventTitel: a.eventTitel && ` · 📅 ${a.eventTitel}`,
              })}
      </div>
      {a.notiz && <div className="inv-notiz">„{a.notiz}“</div>}
      {a.rueckgabeNotiz && a.status === 'rueckgabe' && (
        <div className="inv-notiz">
          {tr('Zur Rückgabe: „{rueckgabeNotiz}“', { rueckgabeNotiz: a.rueckgabeNotiz })}
        </div>
      )}
      <div className="row inv-aktionen">
        {a.menge > 1 && (darf.zurueckgeben || darf.empfangen) && (
          <label className="inv-teil">
            <span className="muted">{tr('Stück')}</span>
            <input
              className="input"
              type="number"
              min={1}
              max={a.menge}
              value={teil}
              aria-label={tr('Wie viele zurück')}
              onChange={(e) => setTeil(e.target.value)}
            />
          </label>
        )}
        {darf.bestaetigen && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => void tun(() => ausleiheApi.aktion(a.id, 'bestaetigen'), tr('Bestätigt'))}
          >
            {tr('Bestätigen')}
          </button>
        )}
        {darf.ablehnen && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void tun(() => ausleiheApi.aktion(a.id, 'ablehnen'), tr('Abgelehnt'))}
          >
            {tr('Ablehnen')}
          </button>
        )}
        {darf.uebergeben && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => void tun(() => ausleiheApi.aktion(a.id, 'uebergeben'), tr('Übergeben'))}
          >
            {tr('Übergeben')}
          </button>
        )}
        {darf.zurueckgeben && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() =>
              void tun(
                () => ausleiheApi.aktion(a.id, 'zurueckgeben', { menge }),
                g.rechte.verwalten
                  ? tr('Zurückgegeben')
                  : tr('Rückgabe gemeldet – der Besitzer bestätigt'),
              )
            }
          >
            {tr('Zurückgeben')}
          </button>
        )}
        {darf.empfangen && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() =>
              void tun(
                () => ausleiheApi.aktion(a.id, 'empfangen', { menge }),
                tr('Zurück erhalten'),
              )
            }
          >
            {a.status === 'rueckgabe' ? tr('Rückgabe bestätigen') : tr('Zurück erhalten')}
          </button>
        )}
        {darf.zurueckfordern && !a.zurueckgefordertAt && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              const grund = window.prompt(
                tr('„{name}“ jetzt zurückfordern? Optional ein Satz an {wer}:', {
                  name: g.name,
                  wer: wer(a, myId),
                }),
                '',
              );
              if (grund === null) return;
              void tun(
                () => ausleiheApi.aktion(a.id, 'zurueckfordern', { notiz: grund.trim() || null }),
                tr('Zurückgefordert'),
              );
            }}
          >
            {tr('Zurückfordern')}
          </button>
        )}
        {darf.verlaengern && neuBis === null && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => setNeuBis(isoNachLokal(a.bis))}
          >
            {tr('Datum ändern')}
          </button>
        )}
        {darf.stornieren && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => void tun(() => ausleiheApi.aktion(a.id, 'stornieren'), tr('Abgesagt'))}
          >
            {tr('Absagen')}
          </button>
        )}
      </div>
      {neuBis !== null && (
        <div className="row inv-aktionen">
          <input
            className="input"
            type="datetime-local"
            aria-label={tr('Neues Rückgabedatum')}
            value={neuBis}
            onChange={(e) => setNeuBis(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() =>
              void tun(
                () => ausleiheApi.ausleiheAendern(a.id, { bis: lokalNachIso(neuBis) }),
                tr('Datum geändert'),
              ).then(() => setNeuBis(null))
            }
          >
            {tr('Speichern')}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setNeuBis(null)}>
            {tr('Abbrechen')}
          </button>
        </div>
      )}
    </div>
  );
}
