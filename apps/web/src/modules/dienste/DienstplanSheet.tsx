import { useCallback, useEffect, useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { DienstplanFormular } from './DienstplanFormular.js';
import { diensteApi } from './diensteApi.js';
import {
  annehmbar,
  datumFeld,
  eigeneOffene,
  laeuft,
  pauseAktiv,
  rechte,
  tagText,
  zeitText,
} from './hilfen.js';
import type { DienstDto, DienstplanDto, TauschDto } from './typen.js';
import { tr } from '../../lib/sprache.js';

const STATUS: Record<TauschDto['status'], string> = {
  offen: tr('offen'),
  angenommen: tr('angenommen'),
  abgelehnt: tr('abgelehnt'),
  zurueckgezogen: tr('zurückgezogen'),
  verfallen: tr('verfallen'),
};

interface Props {
  planId: string;
  onClose: () => void;
}

/** Ein Dienstplan: die nächsten Dienste, Tauschen, Erledigt, Pausen, Verlauf. */
export function DienstplanSheet({ planId, onClose }: Props) {
  const myId = useMyId();
  const [plan, setPlan] = useState<DienstplanDto | null>(null);
  const [bearbeiten, setBearbeiten] = useState(false);
  const [tauschFuer, setTauschFuer] = useState<string | null>(null);
  const [pauseFuer, setPauseFuer] = useState<string | null>(null);
  const chat = useChat((s) =>
    plan ? (s.conversations.find((c) => c.id === plan.conversationId) ?? null) : null,
  );
  const name = (id: string | null) =>
    id === myId
      ? tr('Du')
      : (chat?.members.find((m) => m.userId === id)?.user.displayName ?? tr('Ehemaliges Mitglied'));
  const namen = (ids: string[]) => (ids.length ? ids.map(name).join(', ') : tr('niemand'));

  const laden = useCallback(() => {
    diensteApi
      .laden(planId)
      .then(setPlan)
      .catch((e: unknown) => {
        toast(e instanceof ApiError ? e.message : tr('Dienstplan nicht erreichbar'), 'error');
        onClose();
      });
  }, [planId, onClose]);

  useEffect(() => {
    laden();
    const ab = realtime.on('dienstplan.updated', ({ dienstplanId }) => {
      if (dienstplanId === planId) laden();
    });
    const weg = realtime.on('dienstplan.deleted', ({ dienstplanId }) => {
      if (dienstplanId === planId) onClose();
    });
    const v = realtime.nachVerbindung(laden);
    return () => {
      v();
      ab();
      weg();
    };
  }, [laden, planId, onClose]);

  async function tun(aktion: () => Promise<DienstplanDto | unknown>, ok?: string) {
    try {
      const neu = await aktion();
      if (neu && typeof neu === 'object' && 'dienste' in neu) setPlan(neu as DienstplanDto);
      else laden();
      if (ok) toast(ok, 'success');
    } catch (e) {
      toast(e instanceof ApiError ? e.message : tr('Das hat nicht geklappt'), 'error');
    }
  }

  if (!plan) {
    return (
      <Sheet open onClose={onClose} title={tr('Dienstplan')}>
        <p className="muted">{tr('Lädt …')}</p>
      </Sheet>
    );
  }
  if (bearbeiten) {
    return (
      <DienstplanFormular
        conversationId={plan.conversationId}
        plan={plan}
        onClose={() => setBearbeiten(false)}
        onGespeichert={setPlan}
      />
    );
  }

  const zone = plan.zeitzone;
  const offenFuerMich = annehmbar(plan, myId);
  const meineOffenen = eigeneOffene(plan, myId);
  const imPlan = plan.personen.some((p) => p.userId === myId);

  function tauschText(t: TauschDto): string {
    const wann = tagText(t.dienstBeginn, zone);
    if (t.gegenBeginn) {
      return t.von === myId
        ? tr('Du möchtest {wann} gegen {tagText} tauschen', {
            wann,
            tagText: tagText(t.gegenBeginn, zone),
          })
        : tr('{name} möchte {wann} gegen {tagText} tauschen', {
            name: name(t.von),
            wann,
            tagText: tagText(t.gegenBeginn, zone),
          });
    }
    return t.an
      ? t.von === myId
        ? tr('Du fragst {name}: {wann} übernehmen?', { name: name(t.an), wann })
        : tr('{name} fragt {name2}: {wann} übernehmen?', {
            name: name(t.von),
            name2: name(t.an),
            wann,
          })
      : t.von === myId
        ? tr('Du suchst Ersatz: Wer übernimmt am {wann}?', { wann })
        : tr('{name} sucht Ersatz: Wer übernimmt am {wann}?', { name: name(t.von), wann });
  }

  function dienstZeile(d: DienstDto) {
    const r = rechte(plan!, d, myId);
    const begonnen = Date.parse(d.beginn) <= Date.now();
    const andere = plan!.personen.filter(
      (p) => p.userId !== myId && !d.personen.includes(p.userId),
    );
    return (
      <li
        key={d.id}
        className={`dienst-zeile-eintrag${d.personen.includes(myId) ? ' is-mine' : ''}`}
      >
        <div className="row-between">
          <span>
            <strong>{zeitText(d.beginn, zone)}</strong>
            {laeuft(d) && <span className="badge badge-accent"> {tr('läuft')}</span>}
            {d.getauscht && <span className="badge"> {tr('getauscht')}</span>}
          </span>
          <span className="dienst-wer" data-testid="dienst-wer">
            {namen(d.personen)}
            {d.erledigtAt && ' ✓'}
          </span>
        </div>
        {(r.tauschen || (r.abhaken && begonnen)) && (
          <div className="dienst-aktionen">
            {r.tauschen && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setTauschFuer(tauschFuer === d.id ? null : d.id)}
              >
                {tr('⇄ Tauschen')}
              </button>
            )}
            {r.abhaken && begonnen && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void tun(() => diensteApi.erledigt(d.id, !d.erledigtAt))}
              >
                {d.erledigtAt ? tr('Doch nicht erledigt') : tr('✓ Erledigt')}
              </button>
            )}
          </div>
        )}
        {tauschFuer === d.id && (
          <TauschWahl
            dienst={d}
            andere={andere.map((p) => ({ id: p.userId, name: name(p.userId) }))}
            gegenDienste={(person) =>
              plan!.dienste.filter(
                (x) =>
                  x.id !== d.id &&
                  x.personen.includes(person) &&
                  !x.personen.includes(myId) &&
                  Date.parse(x.beginn) > Date.now(),
              )
            }
            zone={zone}
            onFertig={(an, gegen) => {
              setTauschFuer(null);
              void tun(
                () => diensteApi.anbieten(d.id, an, gegen),
                an ? tr('Anfrage gesendet') : tr('An alle angeboten'),
              );
            }}
          />
        )}
      </li>
    );
  }

  return (
    <Sheet open onClose={onClose} title={`🔁 ${plan.name}`}>
      <p className="muted dienst-hinweis">
        {plan.rhythmusText}
        {plan.plaetze > 1 && tr(' · {plaetze} Personen je Dienst', { plaetze: plan.plaetze })}
        {plan.erinnernStd &&
          tr(' · Erinnerung {erinnernStd} Std vorher', { erinnernStd: plan.erinnernStd })}
        {plan.ende && tr(' · bis {tagText}', { tagText: tagText(plan.ende, zone) })}
      </p>
      {offenFuerMich.length > 0 && (
        <section className="stack dienst-offen" aria-label={tr('Tauschangebote für dich')}>
          {offenFuerMich.map((t) => (
            <div key={t.id} className="card dienst-karte">
              <p>{tauschText(t)}</p>
              <div className="dienst-aktionen">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void tun(() => diensteApi.annehmen(t.id), tr('Übernommen'))}
                >
                  {t.gegenDienstId ? tr('Tauschen') : tr('Übernehmen')}
                </button>
                {t.an === myId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void tun(() => diensteApi.ablehnen(t.id))}
                  >
                    {tr('Ablehnen')}
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      {meineOffenen.length > 0 && (
        <section className="stack" aria-label={tr('Deine offenen Tauschangebote')}>
          {meineOffenen.map((t) => (
            <div key={t.id} className="row-between dienst-mein-angebot">
              <span className="muted">{tauschText(t)}</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void tun(() => diensteApi.zurueckziehen(t.id))}
              >
                {tr('Zurückziehen')}
              </button>
            </div>
          ))}
        </section>
      )}
      <h3 className="dienst-titel">{tr('Die nächsten Dienste')}</h3>
      {plan.dienste.length === 0 ? (
        <p className="muted">{tr('Keine Dienste mehr eingeplant.')}</p>
      ) : (
        <ul className="list dienst-liste" aria-label={tr('Die nächsten Dienste')}>
          {plan.dienste.map((d) => dienstZeile(d))}
        </ul>
      )}
      <h3 className="dienst-titel">{tr('Personen')}</h3>
      <ul className="list dienst-liste" aria-label={tr('Personen')}>
        {plan.personen.map((p) => {
          const darf = plan.darfBearbeiten || p.userId === myId;
          return (
            <li key={p.userId} className="dienst-zeile-eintrag">
              <div className="row-between">
                <span>
                  {name(p.userId)}{' '}
                  <span className="muted">
                    {tr('· {anzahl}× bisher', { anzahl: p.anzahl })}
                    {pauseAktiv(p) &&
                      (p.pauseBis
                        ? tr(' · Pause bis {tagText}', { tagText: tagText(p.pauseBis, zone) })
                        : tr(' · Pause'))}
                    {!pauseAktiv(p) &&
                      p.pauseVon &&
                      Date.parse(p.pauseVon) > Date.now() &&
                      tr(' · Pause ab {tagText}', { tagText: tagText(p.pauseVon, zone) })}
                    {p.abwesendBis &&
                      tr(' · abwesend bis {tagText}', { tagText: tagText(p.abwesendBis, zone) })}
                  </span>
                </span>
                {darf && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setPauseFuer(pauseFuer === p.userId ? null : p.userId)}
                  >
                    {tr('Pause')}
                  </button>
                )}
              </div>
              {pauseFuer === p.userId && (
                <PauseWahl
                  zone={zone}
                  von={p.pauseVon}
                  bis={p.pauseBis}
                  onFertig={(von, bis) => {
                    setPauseFuer(null);
                    void tun(() => diensteApi.pause(plan.id, p.userId, von, bis));
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {!imPlan && <p className="muted dienst-hinweis">{tr('Du stehst nicht in diesem Plan.')}</p>}
      {(plan.verlauf.length > 0 || plan.tausche.some((t) => t.status !== 'offen')) && (
        <details className="dienst-verlauf">
          <summary>{tr('Verlauf')}</summary>
          <ul className="list dienst-liste">
            {plan.verlauf.map((d) => (
              <li key={d.id} className="dienst-zeile-eintrag row-between">
                <span>{zeitText(d.beginn, zone)}</span>
                <span>
                  {namen(d.personen)}
                  {d.erledigtAt ? ' ✓' : ''}
                </span>
              </li>
            ))}
            {plan.tausche
              .filter((t) => t.status !== 'offen')
              .map((t) => (
                <li key={t.id} className="dienst-zeile-eintrag muted">
                  {tauschText(t)} – {STATUS[t.status]}
                  {t.angenommenVon && tr(' von {name}', { name: name(t.angenommenVon) })}
                </li>
              ))}
          </ul>
        </details>
      )}
      {plan.darfBearbeiten && (
        <div className="dienst-aktionen dienst-fuss">
          <button type="button" className="btn btn-sm" onClick={() => setBearbeiten(true)}>
            {tr('Bearbeiten')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => {
              if (!window.confirm(tr('„{name}“ mit allen Diensten löschen?', { name: plan.name })))
                return;
              diensteApi
                .loeschen(plan.id)
                .then(onClose)
                .catch((e: unknown) =>
                  toast(e instanceof ApiError ? e.message : tr('Löschen fehlgeschlagen'), 'error'),
                );
            }}
          >
            {tr('Löschen')}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function TauschWahl({
  dienst,
  andere,
  gegenDienste,
  zone,
  onFertig,
}: {
  dienst: DienstDto;
  andere: { id: string; name: string }[];
  gegenDienste: (person: string) => DienstDto[];
  zone: string;
  onFertig: (an: string | null, gegen: string | null) => void;
}) {
  const [an, setAn] = useState('');
  const [gegen, setGegen] = useState('');
  const moeglich = an ? gegenDienste(an) : [];
  return (
    <div
      className="dienst-tausch"
      aria-label={tr('Tauschen am {tagText}', { tagText: tagText(dienst.beginn, zone) })}
    >
      <button type="button" className="btn btn-sm" onClick={() => onFertig(null, null)}>
        {tr('An alle: „Wer übernimmt?“')}
      </button>
      <div className="dienst-zeile">
        <select
          className="select"
          aria-label={tr('Bestimmte Person fragen')}
          value={an}
          onChange={(e) => {
            setAn(e.target.value);
            setGegen('');
          }}
        >
          <option value="">{tr('Bestimmte Person fragen …')}</option>
          {andere.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {moeglich.length > 0 && (
          <select
            className="select"
            aria-label={tr('Gegen ihren Dienst')}
            value={gegen}
            onChange={(e) => setGegen(e.target.value)}
          >
            <option value="">{tr('nur übernehmen lassen')}</option>
            {moeglich.map((d) => (
              <option key={d.id} value={d.id}>
                {tr('gegen {tagText}', { tagText: tagText(d.beginn, zone) })}
              </option>
            ))}
          </select>
        )}
      </div>
      {an && (
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => onFertig(an, gegen || null)}
        >
          {tr('Anfrage senden')}
        </button>
      )}
    </div>
  );
}

function PauseWahl({
  zone,
  von,
  bis,
  onFertig,
}: {
  zone: string;
  von: string | null;
  bis: string | null;
  onFertig: (von: string | null, bis: string | null) => void;
}) {
  const heute = datumFeld(new Date().toISOString(), zone);
  const [a, setA] = useState(von ? datumFeld(von, zone) : heute);
  const [b, setB] = useState(bis ? datumFeld(bis, zone) : '');
  // Ganze Tage im Gerät: von 0:00 bis zum Ende des letzten Tages.
  const iso = (tag: string, ende: boolean) => {
    const d = new Date(`${tag}T00:00:00`);
    if (ende) d.setDate(d.getDate() + 1);
    return d.toISOString();
  };
  return (
    <div className="dienst-tausch">
      <div className="dienst-zeile">
        <label className="field">
          <span>{tr('Pause ab')}</span>
          <input type="date" className="input" value={a} onChange={(e) => setA(e.target.value)} />
        </label>
        <label className="field">
          <span>{tr('bis einschließlich (optional)')}</span>
          <input type="date" className="input" value={b} onChange={(e) => setB(e.target.value)} />
        </label>
      </div>
      <div className="dienst-aktionen">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!a || (b !== '' && b < a)}
          onClick={() => onFertig(iso(a, false), b ? iso(b, true) : null)}
        >
          {tr('Pause setzen')}
        </button>
        {von && (
          <button type="button" className="btn btn-sm" onClick={() => onFertig(null, null)}>
            {tr('Pause beenden')}
          </button>
        )}
      </div>
    </div>
  );
}
