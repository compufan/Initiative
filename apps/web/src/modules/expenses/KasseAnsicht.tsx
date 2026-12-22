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
      if (nr === ladeNr.current) fehler(error, 'Kasse nicht ladbar');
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

  const mitglieder = useMemo(() => chat.members.map((m) => m.userId), [chat.members]);
  const name = useNamen(mitglieder, myId);
  const nameOhneDu = useNamen(mitglieder);

  if (!daten) return <Spinner label="Kasse wird geladen …" />;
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
      fehler(error, 'Export fehlgeschlagen');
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
          title="Noch kein Mitgliedsbeitrag"
          description={
            rechte.verwalten
              ? 'Leg fest, wie viel wer wann zahlt – monatlich, im Quartal, jährlich oder einmalig.'
              : 'In dieser Gruppe ist noch kein Beitrag festgelegt. Das machen Kassenwart oder Admins.'
          }
          action={
            rechte.verwalten ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setBlatt({ art: 'regel', regel: null })}
              >
                Beitrag festlegen
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          {mein && (
            <section className="card stack" aria-labelledby="kasse-mein">
              <h2 id="kasse-mein" className="exp-title">
                Mein Beitrag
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
                          ? 'befreit'
                          : `${formatCents(k.betragCents, k.currency)} ${PERIODE_TEXT[r.periode]}`}
                      </span>
                    </div>
                    {k.art !== 'befreit' && (
                      <p className={k.offenCents > 0 ? 'exp-minus' : 'exp-plus'}>
                        {k.offenCents > 0
                          ? `Offen: ${formatCents(k.offenCents, k.currency)} (seit ${datumText(k.offenSeit)})`
                          : k.bezahltBis
                            ? `Bezahlt bis ${datumText(k.bezahltBis)}`
                            : 'Nichts offen'}
                        {k.guthabenCents > 0 &&
                          ` · Guthaben ${formatCents(k.guthabenCents, k.currency)}`}
                      </p>
                    )}
                    {k.naechsteFaelligkeit && k.art !== 'befreit' && (
                      <p className="exp-hint">
                        Nächste Fälligkeit: {datumText(k.naechsteFaelligkeit)}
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
                      Gemeldet: {formatCents(z.betragCents, regel(z.regelId)?.currency)} am{' '}
                      {datumText(z.bezahltAm)} – wartet auf Bestätigung
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void aktion(
                          () => kasseApi.zahlungEntfernen(chatId, z.id),
                          'Zurückziehen fehlgeschlagen',
                        )
                      }
                    >
                      Zurückziehen
                    </button>
                  </p>
                ))}
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setBlatt({ art: 'zahlung', fuer: myId })}
                >
                  {rechte.verwalten ? 'Eigene Zahlung eintragen' : 'Ich habe bezahlt'}
                </button>
              </div>
            </section>
          )}

          {rechte.verwalten && daten.meldungen.some((z) => z.userId !== myId) && (
            <section className="card stack" aria-labelledby="kasse-meldungen">
              <h2 id="kasse-meldungen" className="exp-title">
                Gemeldete Zahlungen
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
                        'Bestätigen fehlgeschlagen',
                      )
                    }
                    onAblehnen={() =>
                      void aktion(() => kasseApi.ablehnen(chatId, z.id), 'Ablehnen fehlgeschlagen')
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
                  Wer hat bezahlt?
                </h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void exportieren('konten')}
                >
                  CSV
                </button>
              </div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={nurOffen}
                  onChange={(event) => setNurOffen(event.target.checked)}
                />
                <span>Nur mit offenen Beträgen</span>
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
                  <summary>Summen je Zeitraum</summary>
                  <ul className="list kasse-summen">
                    {daten.summen.slice(0, 24).map((s) => (
                      <li key={`${s.regelId}:${s.beginn}`} className="row row-between">
                        <span>
                          {daten.regeln.length > 1 ? `${regel(s.regelId)?.name ?? ''} ` : ''}
                          {s.bezeichnung}
                        </span>
                        <span>
                          {formatCents(s.istCents, s.currency)} von{' '}
                          {formatCents(s.sollCents, s.currency)} · {s.bezahlt}/{s.bezahlt + s.offen}{' '}
                          bezahlt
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
                Beiträge
              </h2>
              {rechte.verwalten && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setBlatt({ art: 'regel', regel: null })}
                >
                  ＋ Beitrag
                </button>
              )}
            </div>
            <ul className="list">
              {daten.regeln.map((r) => (
                <li key={r.id} className="row row-between">
                  <span>
                    <strong>{r.name}</strong>: {formatCents(r.betragCents, r.currency)}{' '}
                    {PERIODE_TEXT[r.periode]} ab {datumText(r.beginn)}
                    {r.ende ? ` bis ${datumText(r.ende)}` : ''}
                    {r.periode !== 'einmalig' ? `, fällig am ${r.faelligTag}.` : ''}
                  </span>
                  {rechte.verwalten && (
                    <span className="row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setBlatt({ art: 'regel', regel: r })}
                      >
                        Ändern
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() =>
                          setLoeschen({
                            titel: `„${r.name}“ entfernen?`,
                            los: () => kasseApi.regelEntfernen(chatId, r.id),
                          })
                        }
                      >
                        Entfernen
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
              titel: `„${b.titel}“ aus dem Kassenbuch löschen?`,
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
        description="Das lässt sich nicht rückgängig machen. Ein Beitrag mit Zahlungen wird nur beendet; die Zahlungen bleiben im Kassenbuch."
        confirmLabel="Entfernen"
        danger
        onCancel={() => setLoeschen(null)}
        onConfirm={() => {
          const los = loeschen?.los;
          setLoeschen(null);
          if (los) void aktion(los, 'Entfernen fehlgeschlagen');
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
        <strong>{name}</strong> meldet {formatCents(zahlung.betragCents, regel?.currency)} (
        {METHODE_TEXT[zahlung.methode]}, {datumText(zahlung.bezahltAm)})
        {zahlung.notiz ? ` – „${zahlung.notiz}“` : ''}
      </span>
      <span className="row">
        <button type="button" className="btn btn-sm btn-primary" onClick={onBestaetigen}>
          Eingang bestätigen
        </button>
        <button type="button" className="btn btn-sm" onClick={onAblehnen}>
          Nicht erhalten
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
            ? `${konto.ueberfaellig ? 'überfällig' : 'offen'}: ${betraege(konto.offen)}`
            : bezahltBis
              ? `bis ${datumText(bezahltBis)}`
              : 'nichts offen'}
        </span>
      </button>
      {offen && (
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
                      ? 'befreit'
                      : k.art === 'ermaessigt'
                        ? `ermäßigt: ${formatCents(k.betragCents, k.currency)}`
                        : formatCents(k.betragCents, k.currency)}
                  </span>
                </div>
                <ul className="kasse-zeitraeume">
                  {k.zeitraeume.slice(-12).map((z) => (
                    <li
                      key={z.beginn}
                      className={`kasse-zr kasse-zr-${z.status}${z.ueberfaellig ? ' kasse-zr-ueber' : ''}`}
                      title={`${z.bezeichnung}: ${formatCents(z.istCents, k.currency)} von ${formatCents(z.sollCents, k.currency)}`}
                    >
                      {z.bezeichnung}
                      <span className="visually-hidden">
                        {' '}
                        –{' '}
                        {z.status === 'bezahlt'
                          ? 'bezahlt'
                          : z.status === 'teilweise'
                            ? 'teilweise bezahlt'
                            : z.status === 'offen'
                              ? 'offen'
                              : 'noch nicht fällig'}
                      </span>
                    </li>
                  ))}
                </ul>
                {verwalten && (
                  <button type="button" className="btn btn-sm" onClick={() => onAusnahme(r)}>
                    Ermäßigung / Befreiung
                  </button>
                )}
              </div>
            );
          })}
          {verwalten && (
            <button type="button" className="btn btn-sm btn-primary" onClick={onZahlung}>
              Zahlung erfassen
            </button>
          )}
        </div>
      )}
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
          Kassenbuch
        </h2>
        <span className="row">
          {buch.items.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={onExport}>
              CSV
            </button>
          )}
          {verwalten && (
            <button type="button" className="btn btn-sm" onClick={onNeu}>
              ＋ Eintrag
            </button>
          )}
        </span>
      </div>
      {buch.salden.length === 0 ? (
        <p className="exp-hint">Noch keine Buchung. Bestätigte Beiträge landen von selbst hier.</p>
      ) : (
        buch.salden.map((s) => (
          <p key={s.currency} className="exp-summe">
            Kassenstand: {formatCents(s.saldoCents, s.currency)}{' '}
            <span className="exp-hint">
              (Einnahmen {formatCents(s.einnahmenCents, s.currency)}, Ausgaben{' '}
              {formatCents(s.ausgabenCents, s.currency)})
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
                {datumText(b.datum)} · {KATEGORIE_TEXT[b.kategorie]}
                {b.expenseId ? ' · aus Ausgaben' : ''}
                {b.notiz ? ` · ${b.notiz}` : ''}
              </span>
              <span>Stand {formatCents(b.saldoCents, b.currency)}</span>
            </div>
            {(b.beleg || (verwalten && !b.zahlungId)) && (
              <div className="row">
                {b.beleg && (
                  <button type="button" className="btn btn-sm" onClick={() => onBeleg(b)}>
                    📎 Beleg
                  </button>
                )}
                {verwalten && !b.zahlungId && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onLoeschen(b)}
                  >
                    Löschen
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {buch.items.length > 15 && !alle && (
        <button type="button" className="btn btn-sm" onClick={() => setAlle(true)}>
          Alle {buch.items.length} Buchungen zeigen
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
      fehler(error, 'Speichern fehlgeschlagen');
      setE(daten.einstellungen);
    }
  }

  async function kassenwart(userId: string, an: boolean) {
    try {
      await kasseApi.kassenwart(chat.id, userId, an);
      onGespeichert();
    } catch (error) {
      fehler(error, 'Speichern fehlgeschlagen');
    }
  }

  return (
    <details className="card stack">
      <summary className="exp-title">Einstellungen der Kasse</summary>
      <label className="row">
        <input
          type="checkbox"
          checked={e.mitgliederSehenStatus}
          onChange={(event) =>
            void speichern({ ...e, mitgliederSehenStatus: event.target.checked })
          }
        />
        <span>Mitglieder sehen, wer bezahlt hat</span>
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={e.kassenbuchFuerMitglieder}
          onChange={(event) =>
            void speichern({ ...e, kassenbuchFuerMitglieder: event.target.checked })
          }
        />
        <span>Mitglieder sehen das Kassenbuch (Beiträge ohne Namen)</span>
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={e.erinnernTage != null}
          onChange={(event) =>
            void speichern({ ...e, erinnernTage: event.target.checked ? 7 : null })
          }
        />
        <span>An offene Beiträge erinnern</span>
      </label>
      {e.erinnernTage != null && (
        <>
          <div className="field">
            <label htmlFor="kasse-e-tage">Tage nach Fälligkeit</label>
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
              Je Zeitraum höchstens zweimal: am eingestellten Tag und zwei Wochen danach.
            </span>
          </div>
          <label className="row">
            <input
              type="checkbox"
              checked={e.erinnernMail}
              onChange={(event) => void speichern({ ...e, erinnernMail: event.target.checked })}
            />
            <span>Auch per E-Mail (nur bestätigte Adressen, abbestellbar)</span>
          </label>
        </>
      )}
      <label className="row">
        <input
          type="checkbox"
          checked={e.wochenbericht}
          onChange={(event) => void speichern({ ...e, wochenbericht: event.target.checked })}
        />
        <span>Wochenbericht an die Kassenwarte</span>
      </label>
      <h3 className="exp-title">Kassenwarte</h3>
      <p className="exp-hint">
        Kassenwarte verwalten die Kasse wie Admins. Ernennen können nur Admins des Chats.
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
                    <span>Kassenwart</span>
                  </label>
                ) : (
                  ist && <span className="exp-hint">Kassenwart</span>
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
    <div className="kasse-reiter" role="tablist" aria-label="Bereich">
      {(
        [
          ['ausgaben', 'Ausgaben'],
          ['kasse', 'Kasse'],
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
        title="Keine Gruppe"
        description="Eine Kasse mit Mitgliedsbeiträgen gibt es in Gruppenchats."
      />
    );
  }
  return (
    <>
      <div className="field">
        <label htmlFor="kasse-gruppe">Gruppe</label>
        <select
          id="kasse-gruppe"
          className="select"
          value={chatId}
          onChange={(event) => setChatId(event.target.value)}
        >
          {gruppen.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title ?? 'Gruppe'}
            </option>
          ))}
        </select>
      </div>
      {chat ? <KasseAnsicht key={chat.id} chat={chat} /> : <Spinner label="Lädt …" />}
    </>
  );
}
