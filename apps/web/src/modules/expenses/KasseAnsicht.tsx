import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '../../state/chat.js';
import { formatCents, type ConversationDto } from '@initiative/shared';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { herunterladen } from '../../lib/herunterladen.js';
import { realtime } from '../../lib/realtime.js';
import { useNamen } from '../../state/leute.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { FileViewer } from '../files/FileViewer.js';
import {
  KATEGORIE_TEXT,
  METHODE_TEXT,
  PERIODE_TEXT,
  datumText,
  kasseApi,
  type Buchung,
  type Einstellungen,
  type KasseUebersicht,
  type MitgliedKonto,
  type Regel,
  type Saldo,
  type Zahlung,
} from './kasse.js';
import { AusnahmeSheet, BuchungSheet, RegelSheet, ZahlungSheet } from './KasseSheets.js';
import { Klappbar } from '../../components/Klappbar.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

function fehler(error: unknown, rueckfall: string) {
  toast(error instanceof Error ? error.message : rueckfall);
}

function betraege(liste: { currency: string; cents: number }[]): string {
  return liste.map((b) => formatCents(b.cents, b.currency)).join(' · ');
}

type Blatt =
  | { art: 'regel'; regel: Regel | null }
  | { art: 'ausnahme'; regel: Regel; userId: string }
  | { art: 'zahlung'; fuer: string }
  | { art: 'buchung' };

/**
 * Die Kasse eines Gruppenchats: Mitgliedsbeiträge, Zahlungen, Kassenbuch.
 *
 * Was jemand sieht, entscheidet der Server (`/kasse/{chat}`): Mitglieder
 * bekommen nur ihr eigenes Konto, ausser der Chat zeigt allen, wer bezahlt
 * hat. Hier wird nur angezeigt, was ankommt – Knöpfe richten sich nach
 * `rechte`, damit niemand auf eine sichere Absage tippt.
 */
export function KasseAnsicht({ chat }: { chat: ConversationDto }) {
  const myId = useMyId();
  const chatId = chat.id;
  const [daten, setDaten] = useState<KasseUebersicht | null>(null);
  const [buch, setBuch] = useState<{ items: Buchung[]; salden: Saldo[] } | null>(null);
  const [blatt, setBlatt] = useState<Blatt | null>(null);
  const [nurOffen, setNurOffen] = useState(false);
  const [aufgeklappt, setAufgeklappt] = useState<string | null>(null);
  const [loeschen, setLoeschen] = useState<{ titel: string; los: () => Promise<void> } | null>(
    null,
  );
  const [betrachter, setBetrachter] = useState<Buchung | null>(null);
  const ladeNr = useRef(0);

  const laden = useCallback(async () => {
    const nr = ++ladeNr.current;
    try {
      const neu = await kasseApi.uebersicht(chatId);
      if (nr !== ladeNr.current) return;
      setDaten(neu);
      if (neu.rechte.siehtKassenbuch) {
        const b = await kasseApi.buchungen(chatId);
        if (nr === ladeNr.current) setBuch(b);
      } else {
        setBuch(null);
      }
    } catch (error) {
      if (nr === ladeNr.current) fehler(error, tr('Kasse nicht ladbar'));
    }
  }, [chatId]);

  useEffect(() => {
    setDaten(null);
    setBuch(null);
    void laden();
  }, [laden]);

  useEffect(
    () =>
      realtime.on('kasse.updated', ({ conversationId }) => {
        if (conversationId === chatId) void laden();
      }),
    [chatId, laden],
  );
  useEffect(() => realtime.nachVerbindung(() => void laden()), [laden]);

  const mitglieder = useMemo(() => chat.members.map((m) => m.userId), [chat.members]);
  const name = useNamen(mitglieder, myId);
  const nameOhneDu = useNamen(mitglieder);

  if (!daten) return <Spinner label={tr('Kasse wird geladen …')} />;
  const { rechte } = daten;
  const mein = daten.konten.find((k) => k.userId === myId) ?? null;
  const regel = (id: string) => daten.regeln.find((r) => r.id === id);

  function schliessen() {
    setBlatt(null);
    void laden();
  }

  async function exportieren(was: 'konten' | 'kassenbuch') {
    try {
      const blob = await kasseApi.export(chatId, was);
      await herunterladen(blob, `kasse-${was}-${daten?.heute ?? ''}.csv`);
    } catch (error) {
      fehler(error, tr('Export fehlgeschlagen'));
    }
  }

  async function aktion(los: () => Promise<unknown>, rueckfall: string) {
    try {
      await los();
      await laden();
    } catch (error) {
      fehler(error, rueckfall);
    }
  }

  const gefiltert = nurOffen ? daten.konten.filter((k) => k.offen.length > 0) : daten.konten;

  return (
    <div className="stack kasse">
      {daten.regeln.length === 0 ? (
        <EmptyState
          emoji="💶"
          title={tr('Noch kein Mitgliedsbeitrag')}
          description={
            rechte.verwalten
              ? tr(
                  'Leg fest, wie viel wer wann zahlt – monatlich, im Quartal, jährlich oder einmalig.',
                )
              : tr(
                  'In dieser Gruppe ist noch kein Beitrag festgelegt. Das machen Kassenwart oder Admins.',
                )
          }
          action={
            rechte.verwalten ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setBlatt({ art: 'regel', regel: null })}
              >
                {tr('Beitrag festlegen')}
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          {mein && (
            <section className="card stack" aria-labelledby="kasse-mein">
              <h2 id="kasse-mein" className="exp-title">
                {tr('Mein Beitrag')}
              </h2>
              {mein.regeln.map((k) => {
                const r = regel(k.regelId);
                if (!r) return null;
                return (
                  <div key={k.regelId} className="kasse-konto" data-testid="kasse-mein">
                    <div className="row row-between">
                      <strong className="truncate">{r.name}</strong>
                      <span>
                        {k.art === 'befreit'
                          ? tr('befreit')
                          : `${formatCents(k.betragCents, k.currency)} ${PERIODE_TEXT[r.periode]}`}
                      </span>
                    </div>
                    {k.art !== 'befreit' && (
                      <p className={k.offenCents > 0 ? 'exp-minus' : 'exp-plus'}>
                        {k.offenCents > 0
                          ? tr('Offen: {formatCents} (seit {datumText})', {
                              formatCents: formatCents(k.offenCents, k.currency),
                              datumText: datumText(k.offenSeit),
                            })
                          : k.bezahltBis
                            ? tr('Bezahlt bis {datumText}', { datumText: datumText(k.bezahltBis) })
                            : tr('Nichts offen')}
                        {k.guthabenCents > 0 &&
                          tr(' · Guthaben {formatCents}', {
                            formatCents: formatCents(k.guthabenCents, k.currency),
                          })}
                      </p>
                    )}
                    {k.naechsteFaelligkeit && k.art !== 'befreit' && (
                      <p className="exp-hint">
                        {tr('Nächste Fälligkeit: {datumText}', {
                          datumText: datumText(k.naechsteFaelligkeit),
                        })}
                      </p>
                    )}
                  </div>
                );
              })}
              {daten.meldungen
                .filter((z) => z.userId === myId)
                .map((z) => (
                  <p key={z.id} className="exp-hint row row-between">
                    <span>
                      {tr('Gemeldet: {formatCents} am {datumText} – wartet auf Bestätigung', {
                        formatCents: formatCents(z.betragCents, regel(z.regelId)?.currency),
                        datumText: datumText(z.bezahltAm),
                      })}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void aktion(
                          () => kasseApi.zahlungEntfernen(chatId, z.id),
                          tr('Zurückziehen fehlgeschlagen'),
                        )
                      }
                    >
                      {tr('Zurückziehen')}
                    </button>
                  </p>
                ))}
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setBlatt({ art: 'zahlung', fuer: myId })}
                >
                  {rechte.verwalten ? tr('Eigene Zahlung eintragen') : tr('Ich habe bezahlt')}
                </button>
              </div>
            </section>
          )}
          {rechte.verwalten && daten.meldungen.some((z) => z.userId !== myId) && (
            <section className="card stack" aria-labelledby="kasse-meldungen">
              <h2 id="kasse-meldungen" className="exp-title">
                {tr('Gemeldete Zahlungen')}
              </h2>
              <ul className="list">
                {daten.meldungen.map((z) => (
                  <MeldungZeile
                    key={z.id}
                    zahlung={z}
                    name={name(z.userId)}
                    regel={regel(z.regelId)}
                    onBestaetigen={() =>
                      void aktion(
                        () => kasseApi.bestaetigen(chatId, z.id),
                        tr('Bestätigen fehlgeschlagen'),
                      )
                    }
                    onAblehnen={() =>
                      void aktion(
                        () => kasseApi.ablehnen(chatId, z.id),
                        tr('Ablehnen fehlgeschlagen'),
                      )
                    }
                  />
                ))}
              </ul>
            </section>
          )}
          {rechte.siehtAlle && (
            <section className="card stack" aria-labelledby="kasse-uebersicht">
              <div className="row row-between">
                <h2 id="kasse-uebersicht" className="exp-title">
                  {tr('Wer hat bezahlt?')}
                </h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void exportieren('konten')}
                >
                  {tr('CSV')}
                </button>
              </div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={nurOffen}
                  onChange={(event) => setNurOffen(event.target.checked)}
                />
                <span>{tr('Nur mit offenen Beträgen')}</span>
              </label>
              <ul className="list">
                {gefiltert.map((k) => (
                  <KontoZeile
                    key={k.userId}
                    konto={k}
                    name={name(k.userId)}
                    regel={regel}
                    offen={aufgeklappt === k.userId}
                    onToggle={() => setAufgeklappt(aufgeklappt === k.userId ? null : k.userId)}
                    verwalten={rechte.verwalten}
                    onZahlung={() => setBlatt({ art: 'zahlung', fuer: k.userId })}
                    onAusnahme={(r) => setBlatt({ art: 'ausnahme', regel: r, userId: k.userId })}
                  />
                ))}
              </ul>
              {daten.summen.length > 0 && (
                <details>
                  <summary>{tr('Summen je Zeitraum')}</summary>
                  <ul className="list kasse-summen">
                    {daten.summen.slice(0, 24).map((s) => (
                      <li key={`${s.regelId}:${s.beginn}`} className="row row-between">
                        <span>
                          {daten.regeln.length > 1 ? `${regel(s.regelId)?.name ?? ''} ` : ''}
                          {s.bezeichnung}
                        </span>
                        <span>
                          {tr('{formatCents} von {formatCents2} · {bezahlt}/{bezahlt2} bezahlt', {
                            formatCents: formatCents(s.istCents, s.currency),
                            formatCents2: formatCents(s.sollCents, s.currency),
                            bezahlt: s.bezahlt,
                            bezahlt2: s.bezahlt + s.offen,
                          })}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
          <section className="card stack" aria-labelledby="kasse-regeln">
            <div className="row row-between">
              <h2 id="kasse-regeln" className="exp-title">
                {tr('Beiträge')}
              </h2>
              {rechte.verwalten && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setBlatt({ art: 'regel', regel: null })}
                >
                  {tr('＋ Beitrag')}
                </button>
              )}
            </div>
            <ul className="list">
              {daten.regeln.map((r) => (
                <li key={r.id} className="row row-between">
                  <span>
                    {r.ende
                      ? r.periode !== 'einmalig'
                        ? trx(
                            '{name}: {formatCents} {PERIODE_TEXT} ab {datumText} bis {datumText2}, fällig am {faelligTag}.',
                            {
                              name: <strong>{r.name}</strong>,
                              formatCents: formatCents(r.betragCents, r.currency),
                              PERIODE_TEXT: PERIODE_TEXT[r.periode],
                              datumText: datumText(r.beginn),
                              datumText2: datumText(r.ende),
                              faelligTag: r.faelligTag,
                            },
                          )
                        : trx(
                            '{name}: {formatCents} {PERIODE_TEXT} ab {datumText} bis {datumText2}',
                            {
                              name: <strong>{r.name}</strong>,
                              formatCents: formatCents(r.betragCents, r.currency),
                              PERIODE_TEXT: PERIODE_TEXT[r.periode],
                              datumText: datumText(r.beginn),
                              datumText2: datumText(r.ende),
                            },
                          )
                      : r.periode !== 'einmalig'
                        ? trx(
                            '{name}: {formatCents} {PERIODE_TEXT} ab {datumText}, fällig am {faelligTag}.',
                            {
                              name: <strong>{r.name}</strong>,
                              formatCents: formatCents(r.betragCents, r.currency),
                              PERIODE_TEXT: PERIODE_TEXT[r.periode],
                              datumText: datumText(r.beginn),
                              faelligTag: r.faelligTag,
                            },
                          )
                        : trx('{name}: {formatCents} {PERIODE_TEXT} ab {datumText}', {
                            name: <strong>{r.name}</strong>,
                            formatCents: formatCents(r.betragCents, r.currency),
                            PERIODE_TEXT: PERIODE_TEXT[r.periode],
                            datumText: datumText(r.beginn),
                          })}
                  </span>
                  {rechte.verwalten && (
                    <span className="row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setBlatt({ art: 'regel', regel: r })}
                      >
                        {tr('Ändern')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() =>
                          setLoeschen({
                            titel: tr('„{name}“ entfernen?', { name: r.name }),
                            los: () => kasseApi.regelEntfernen(chatId, r.id),
                          })
                        }
                      >
                        {tr('Entfernen')}
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {buch && (
        <Kassenbuch
          buch={buch}
          name={nameOhneDu}
          verwalten={rechte.verwalten}
          onNeu={() => setBlatt({ art: 'buchung' })}
          onExport={() => void exportieren('kassenbuch')}
          onBeleg={setBetrachter}
          onLoeschen={(b) =>
            setLoeschen({
              titel: tr('„{titel}“ aus dem Kassenbuch löschen?', { titel: b.titel }),
              los: () => kasseApi.buchungEntfernen(chatId, b.id),
            })
          }
        />
      )}
      {rechte.verwalten && (
        <KasseEinstellungen
          chat={chat}
          daten={daten}
          name={name}
          onGespeichert={() => void laden()}
        />
      )}
      {blatt?.art === 'regel' && (
        <RegelSheet chatId={chatId} regel={blatt.regel} heute={daten.heute} onClose={schliessen} />
      )}
      {blatt?.art === 'ausnahme' && (
        <AusnahmeSheet
          chatId={chatId}
          regel={blatt.regel}
          userId={blatt.userId}
          name={nameOhneDu(blatt.userId)}
          ausnahme={blatt.regel.mitglieder.find((a) => a.userId === blatt.userId) ?? null}
          onClose={schliessen}
        />
      )}
      {blatt?.art === 'zahlung' && (
        <ZahlungSheet
          chatId={chatId}
          daten={daten}
          fuer={blatt.fuer}
          personen={rechte.verwalten ? mitglieder : [myId]}
          name={nameOhneDu}
          onClose={schliessen}
        />
      )}
      {blatt?.art === 'buchung' && (
        <BuchungSheet chatId={chatId} heute={daten.heute} onClose={schliessen} />
      )}
      <ConfirmDialog
        open={loeschen != null}
        title={loeschen?.titel ?? ''}
        description={tr(
          'Das lässt sich nicht rückgängig machen. Ein Beitrag mit Zahlungen wird nur beendet; die Zahlungen bleiben im Kassenbuch.',
        )}
        confirmLabel={tr('Entfernen')}
        danger
        onCancel={() => setLoeschen(null)}
        onConfirm={() => {
          const los = loeschen?.los;
          setLoeschen(null);
          if (los) void aktion(los, tr('Entfernen fehlgeschlagen'));
        }}
      />
      {betrachter?.beleg && (
        <FileViewer items={[betrachter.beleg]} index={0} onClose={() => setBetrachter(null)} />
      )}
    </div>
  );
}

function MeldungZeile({
  zahlung,
  name,
  regel,
  onBestaetigen,
  onAblehnen,
}: {
  zahlung: Zahlung;
  name: string;
  regel: Regel | undefined;
  onBestaetigen: () => void;
  onAblehnen: () => void;
}) {
  return (
    <li className="stack kasse-meldung">
      <span>
        {trx('{name} meldet {formatCents} ({METHODE_TEXT}, {datumText}){wert}', {
          name: <strong>{name}</strong>,
          formatCents: formatCents(zahlung.betragCents, regel?.currency),
          METHODE_TEXT: METHODE_TEXT[zahlung.methode],
          datumText: datumText(zahlung.bezahltAm),
          wert: zahlung.notiz ? ` – ${tr('„{name}“', { name: zahlung.notiz })}` : '',
        })}
      </span>
      <span className="row">
        <button type="button" className="btn btn-sm btn-primary" onClick={onBestaetigen}>
          {tr('Eingang bestätigen')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onAblehnen}>
          {tr('Nicht erhalten')}
        </button>
      </span>
    </li>
  );
}

function KontoZeile({
  konto,
  name,
  regel,
  offen,
  onToggle,
  verwalten,
  onZahlung,
  onAusnahme,
}: {
  konto: MitgliedKonto;
  name: string;
  regel: (id: string) => Regel | undefined;
  offen: boolean;
  onToggle: () => void;
  verwalten: boolean;
  onZahlung: () => void;
  onAusnahme: (regel: Regel) => void;
}) {
  const bezahltBis = konto.regeln
    .filter((r) => r.art !== 'befreit')
    .map((r) => r.bezahltBis)
    .filter((d): d is string => d != null)
    .sort()[0];
  return (
    <li className="kasse-zeile" data-testid="kasse-zeile">
      <button type="button" className="kasse-zeile-kopf" aria-expanded={offen} onClick={onToggle}>
        <span className="truncate">{name}</span>
        <span className={konto.offen.length > 0 ? 'exp-minus' : 'exp-plus'}>
          {konto.offen.length > 0
            ? konto.ueberfaellig
              ? tr('überfällig: {betraege}', { betraege: betraege(konto.offen) })
              : tr('offen: {betraege}', { betraege: betraege(konto.offen) })
            : bezahltBis
              ? tr('bis {datumText}', { datumText: datumText(bezahltBis) })
              : tr('nichts offen')}
        </span>
      </button>
      <Klappbar auf={offen} onTreffer={() => onToggle()}>
        <div className="stack kasse-details">
          {konto.regeln.map((k) => {
            const r = regel(k.regelId);
            if (!r) return null;
            return (
              <div key={k.regelId} className="stack">
                <div className="row row-between">
                  <strong>{r.name}</strong>
                  <span className="exp-hint">
                    {k.art === 'befreit'
                      ? tr('befreit')
                      : k.art === 'ermaessigt'
                        ? tr('ermäßigt: {formatCents}', {
                            formatCents: formatCents(k.betragCents, k.currency),
                          })
                        : formatCents(k.betragCents, k.currency)}
                  </span>
                </div>
                <ul className="kasse-zeitraeume">
                  {k.zeitraeume.slice(-12).map((z) => (
                    <li
                      key={z.beginn}
                      className={`kasse-zr kasse-zr-${z.status}${z.ueberfaellig ? ' kasse-zr-ueber' : ''}`}
                      title={tr('{bezeichnung}: {formatCents} von {formatCents2}', {
                        bezeichnung: z.bezeichnung,
                        formatCents: formatCents(z.istCents, k.currency),
                        formatCents2: formatCents(z.sollCents, k.currency),
                      })}
                    >
                      {z.bezeichnung}
                      <span className="visually-hidden">
                        {' '}
                        {z.status === 'bezahlt'
                          ? tr('– bezahlt')
                          : z.status === 'teilweise'
                            ? tr('– teilweise bezahlt')
                            : z.status === 'offen'
                              ? tr('– offen')
                              : tr('– noch nicht fällig')}
                      </span>
                    </li>
                  ))}
                </ul>
                {verwalten && (
                  <button type="button" className="btn btn-sm" onClick={() => onAusnahme(r)}>
                    {tr('Ermäßigung / Befreiung')}
                  </button>
                )}
              </div>
            );
          })}
          {verwalten && (
            <button type="button" className="btn btn-sm btn-primary" onClick={onZahlung}>
              {tr('Zahlung erfassen')}
            </button>
          )}
        </div>
      </Klappbar>
    </li>
  );
}

function Kassenbuch({
  buch,
  name,
  verwalten,
  onNeu,
  onExport,
  onBeleg,
  onLoeschen,
}: {
  buch: { items: Buchung[]; salden: Saldo[] };
  name: (id: string) => string;
  verwalten: boolean;
  onNeu: () => void;
  onExport: () => void;
  onBeleg: (b: Buchung) => void;
  onLoeschen: (b: Buchung) => void;
}) {
  const [alle, setAlle] = useState(false);
  const zeigen = alle ? buch.items : buch.items.slice(0, 15);
  return (
    <section className="card stack" aria-labelledby="kasse-buch">
      <div className="row row-between">
        <h2 id="kasse-buch" className="exp-title">
          {tr('Kassenbuch')}
        </h2>
        <span className="row">
          {buch.items.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={onExport}>
              {tr('CSV')}
            </button>
          )}
          {verwalten && (
            <button type="button" className="btn btn-sm" onClick={onNeu}>
              {tr('＋ Eintrag')}
            </button>
          )}
        </span>
      </div>
      {buch.salden.length === 0 ? (
        <p className="exp-hint">
          {tr('Noch keine Buchung. Bestätigte Beiträge landen von selbst hier.')}
        </p>
      ) : (
        buch.salden.map((s) => (
          <p key={s.currency} className="exp-summe">
            {tr('Kassenstand: {formatCents}', {
              formatCents: formatCents(s.saldoCents, s.currency),
            })}{' '}
            <span className="exp-hint">
              {tr('(Einnahmen {formatCents}, Ausgaben {formatCents2})', {
                formatCents: formatCents(s.einnahmenCents, s.currency),
                formatCents2: formatCents(s.ausgabenCents, s.currency),
              })}
            </span>
          </p>
        ))
      )}
      <ul className="list">
        {zeigen.map((b) => (
          <li key={b.id} className="kasse-buchung">
            <div className="row row-between">
              <span className="truncate">
                {b.titel}
                {b.personId ? ` – ${name(b.personId)}` : ''}
              </span>
              <span className={b.art === 'ausgabe' ? 'exp-minus' : 'exp-plus'}>
                {b.art === 'ausgabe' ? '−' : '+'}
                {formatCents(b.betragCents, b.currency)}
              </span>
            </div>
            <div className="row row-between exp-hint">
              <span>
                {b.expenseId
                  ? tr('{datumText} · {KATEGORIE_TEXT} · aus Ausgaben{wert}', {
                      datumText: datumText(b.datum),
                      KATEGORIE_TEXT: KATEGORIE_TEXT[b.kategorie],
                      wert: b.notiz ? ` · ${b.notiz}` : '',
                    })
                  : `${datumText(b.datum)} · ${KATEGORIE_TEXT[b.kategorie]}${b.notiz ? ` · ${b.notiz}` : ''}`}
              </span>
              <span>
                {tr('Stand {formatCents}', { formatCents: formatCents(b.saldoCents, b.currency) })}
              </span>
            </div>
            {(b.beleg || (verwalten && !b.zahlungId)) && (
              <div className="row">
                {b.beleg && (
                  <button type="button" className="btn btn-sm" onClick={() => onBeleg(b)}>
                    {tr('📎 Beleg')}
                  </button>
                )}
                {verwalten && !b.zahlungId && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onLoeschen(b)}
                  >
                    {tr('Löschen')}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {buch.items.length > 15 && !alle && (
        <button type="button" className="btn btn-sm" onClick={() => setAlle(true)}>
          {tr('Alle {anzahl} Buchungen zeigen', { anzahl: buch.items.length })}
        </button>
      )}
    </section>
  );
}

function KasseEinstellungen({
  chat,
  daten,
  name,
  onGespeichert,
}: {
  chat: ConversationDto;
  daten: KasseUebersicht;
  name: (id: string) => string;
  onGespeichert: () => void;
}) {
  const [e, setE] = useState<Einstellungen>(daten.einstellungen);
  useEffect(() => setE(daten.einstellungen), [daten.einstellungen]);

  async function speichern(neu: Einstellungen) {
    setE(neu);
    try {
      await kasseApi.einstellungen(chat.id, neu);
      onGespeichert();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
      setE(daten.einstellungen);
    }
  }

  async function kassenwart(userId: string, an: boolean) {
    try {
      await kasseApi.kassenwart(chat.id, userId, an);
      onGespeichert();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
    }
  }

  return (
    <details className="card stack">
      <summary className="exp-title">{tr('Einstellungen der Kasse')}</summary>
      <label className="row">
        <input
          type="checkbox"
          checked={e.mitgliederSehenStatus}
          onChange={(event) =>
            void speichern({ ...e, mitgliederSehenStatus: event.target.checked })
          }
        />
        <span>{tr('Mitglieder sehen, wer bezahlt hat')}</span>
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={e.kassenbuchFuerMitglieder}
          onChange={(event) =>
            void speichern({ ...e, kassenbuchFuerMitglieder: event.target.checked })
          }
        />
        <span>{tr('Mitglieder sehen das Kassenbuch (Beiträge ohne Namen)')}</span>
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={e.erinnernTage != null}
          onChange={(event) =>
            void speichern({ ...e, erinnernTage: event.target.checked ? 7 : null })
          }
        />
        <span>{tr('An offene Beiträge erinnern')}</span>
      </label>
      {e.erinnernTage != null && (
        <>
          <div className="field">
            <label htmlFor="kasse-e-tage">{tr('Tage nach Fälligkeit')}</label>
            <input
              id="kasse-e-tage"
              className="input"
              type="number"
              min={0}
              max={365}
              value={e.erinnernTage}
              onChange={(event) =>
                setE({
                  ...e,
                  erinnernTage: Math.min(365, Math.max(0, Number(event.target.value) || 0)),
                })
              }
              onBlur={() => void speichern(e)}
            />
            <span className="exp-hint">
              {tr('Je Zeitraum höchstens zweimal: am eingestellten Tag und zwei Wochen danach.')}
            </span>
          </div>
          <label className="row">
            <input
              type="checkbox"
              checked={e.erinnernMail}
              onChange={(event) => void speichern({ ...e, erinnernMail: event.target.checked })}
            />
            <span>{tr('Auch per E-Mail (nur bestätigte Adressen, abbestellbar)')}</span>
          </label>
        </>
      )}
      <label className="row">
        <input
          type="checkbox"
          checked={e.wochenbericht}
          onChange={(event) => void speichern({ ...e, wochenbericht: event.target.checked })}
        />
        <span>{tr('Wochenbericht an die Kassenwarte')}</span>
      </label>
      <h3 className="exp-title">{tr('Kassenwarte')}</h3>
      <p className="exp-hint">
        {tr('Kassenwarte verwalten die Kasse wie Admins. Ernennen können nur Admins des Chats.')}
      </p>
      <ul className="list">
        {chat.members
          .filter((m) => m.role === 'member')
          .map((m) => {
            const ist = daten.kassenwarte.includes(m.userId);
            return (
              <li key={m.userId} className="row row-between">
                <span className="truncate">{name(m.userId)}</span>
                {daten.rechte.admin ? (
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={ist}
                      onChange={(event) => void kassenwart(m.userId, event.target.checked)}
                    />
                    <span>{tr('Kassenwart')}</span>
                  </label>
                ) : (
                  ist && <span className="exp-hint">{tr('Kassenwart')}</span>
                )}
              </li>
            );
          })}
      </ul>
    </details>
  );
}

/** „Ausgaben | Kasse“ oben im Ausgaben-Bildschirm. */
export function AusgabenReiter({
  reiter,
  onWechsel,
}: {
  reiter: 'ausgaben' | 'kasse';
  onWechsel: (reiter: 'ausgaben' | 'kasse') => void;
}) {
  return (
    <div className="kasse-reiter" role="tablist" aria-label={tr('Bereich')}>
      {(
        [
          ['ausgaben', tr('Ausgaben')],
          ['kasse', tr('Kasse')],
        ] as const
      ).map(([wert, text]) => (
        <button
          key={wert}
          type="button"
          role="tab"
          aria-selected={reiter === wert}
          className={`btn btn-sm${reiter === wert ? ' btn-primary' : ''}`}
          onClick={() => onWechsel(wert)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * Der Reiter „Kasse“: Gruppe wählen, dann ihre Kasse. Eine Kasse gibt es nur
 * in Gruppen – im Direktchat gibt es keine Mitglieder, die Beiträge zahlen.
 */
export function KasseBereich({ anfang }: { anfang?: string | null }) {
  const conversations = useChat((state) => state.conversations);
  const gruppen = useMemo(() => conversations.filter((c) => c.type === 'group'), [conversations]);
  const [chatId, setChatId] = useState(anfang ?? '');
  useEffect(() => {
    if (!chatId && gruppen[0]) setChatId(gruppen[0].id);
  }, [chatId, gruppen]);
  const chat = gruppen.find((c) => c.id === chatId) ?? null;

  if (gruppen.length === 0) {
    return (
      <EmptyState
        emoji="💶"
        title={tr('Keine Gruppe')}
        description={tr('Eine Kasse mit Mitgliedsbeiträgen gibt es in Gruppenchats.')}
      />
    );
  }
  return (
    <>
      <div className="field">
        <label htmlFor="kasse-gruppe">{tr('Gruppe')}</label>
        <select
          id="kasse-gruppe"
          className="select"
          value={chatId}
          onChange={(event) => setChatId(event.target.value)}
        >
          {gruppen.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title ?? tr('Gruppe')}
            </option>
          ))}
        </select>
      </div>
      {chat ? <KasseAnsicht key={chat.id} chat={chat} /> : <Spinner label={tr('Lädt …')} />}
    </>
  );
}
