import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { PollDto } from '@initiative/shared';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { herunterladen } from '../../lib/herunterladen.js';
import { realtime } from '../../lib/realtime.js';
import { uploadBlob } from '../../lib/upload.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import {
  fileIconFor,
  kindForFile,
  mediaSrc,
  mimeForFile,
  withinUploadLimit,
} from '../media/helpers.js';
import { FormatierterText } from '../messenger/TextBubble.js';
import { STATUS_TEXT } from './SitzungBubble.js';
import { lokal } from './SitzungAnlegenSheet.js';
import { AmtOptionen, useAmtName } from '../aemter/AmtOptionen.js';
import { zielAus, zielWert } from '../aemter/logik.js';
import {
  datumText,
  ergebnis,
  MEHRHEIT_TEXT,
  pdfDateiname,
  protokollPdf,
  protokollText,
  stimmenText,
  tagesordnung,
} from './protokoll.js';
import {
  sitzungApi,
  type Anwesenheit,
  type BeschlussDto,
  type Ergebnis,
  type Mehrheit,
  type SitzungDto,
  type TopDto,
} from './sitzungApi.js';
import { fehlertext, useSitzung } from './useSitzung.js';

type Ausfuehren = (aktion: () => Promise<SitzungDto>, fehlerSonst?: string) => Promise<boolean>;

interface Teil {
  s: SitzungDto;
  ausfuehren: Ausfuehren;
}

function nameVon(s: SitzungDto, id: string | null): string {
  if (!id) return '–';
  return s.teilnehmer.find((t) => t.userId === id)?.name ?? 'unbekannt';
}

/**
 * Eine Sitzung: Kopf, Tagesordnung, Live-Modus, Beschlüsse, Anwesenheit und
 * Protokoll – auf einer Seite, damit niemand suchen muss, wo was steht.
 */
export function SitzungScreen() {
  const { sitzungId = '' } = useParams();
  const navigate = useNavigate();
  const { sitzung: s, fehlt, geloescht, ausfuehren } = useSitzung(sitzungId);
  const [kopfOffen, setKopfOffen] = useState(false);
  const protokollAmt = useAmtName(s?.conversationId ?? '', s?.protokollAmtId ?? null);

  if (fehlt || geloescht) {
    return (
      <Screen title="Sitzung" back>
        <div className="empty-state">
          <div className="emoji" aria-hidden="true">
            📋
          </div>
          <p>Diese Sitzung gibt es nicht (mehr), oder du bist nicht im Chat.</p>
        </div>
      </Screen>
    );
  }
  if (!s) {
    return (
      <Screen title="Sitzung" back>
        <p className="muted">Wird geladen …</p>
      </Screen>
    );
  }

  const live = s.status === 'laufend';

  async function status(neu: 'vorbereitung' | 'laufend' | 'beendet') {
    await ausfuehren(() => sitzungApi.aendern(s!.id, { status: neu }));
  }

  async function loeschen() {
    if (!window.confirm(`Sitzung „${s!.titel}“ mit Tagesordnung und Beschlüssen löschen?`)) return;
    try {
      await sitzungApi.loeschen(s!.id);
      navigate(`/chats/${s!.conversationId}`);
    } catch (fehler) {
      toast(fehlertext(fehler, 'Nicht gelöscht'), 'error');
    }
  }

  return (
    <Screen
      title={s.titel}
      subtitle={STATUS_TEXT[s.status]}
      back
      actions={
        <Link
          className="icon-btn"
          to={`/chats/${s.conversationId}/sitzungen`}
          aria-label="Alle Sitzungen und Beschlüsse"
          data-tipp="Alle Sitzungen und Beschlüsse"
        >
          📚
        </Link>
      }
    >
      <section className="card sitzung-kopf" aria-label="Eckdaten">
        <dl className="sitzung-daten">
          <dt>Datum</dt>
          <dd>{datumText(s.beginn)}</dd>
          {s.ort && (
            <>
              <dt>Ort</dt>
              <dd>{s.ort}</dd>
            </>
          )}
          <dt>Sitzungsleitung</dt>
          <dd>{nameVon(s, s.leitungId)}</dd>
          <dt>Protokollführung</dt>
          <dd>
            {s.protokollAmtId
              ? `${protokollAmt ?? 'Ein Amt'} – wer es gerade hat`
              : nameVon(s, s.protokollId)}
          </dd>
          <dt>Mehrheit</dt>
          <dd>{MEHRHEIT_TEXT[s.mehrheit]}</dd>
        </dl>
        {s.eventId && (
          <Link className="btn btn-sm btn-ghost" to={`/kalender/termin/${s.eventId}`}>
            📅 Zum Termin
          </Link>
        )}
        {s.rechte.leiten && (
          <div className="sitzung-knoepfe">
            {s.status === 'vorbereitung' && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void status('laufend')}
              >
                ▶ Sitzung starten
              </button>
            )}
            {live && (
              <button type="button" className="btn" onClick={() => void status('beendet')}>
                ■ Sitzung beenden
              </button>
            )}
            {s.status === 'beendet' && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void status('laufend')}
              >
                Wieder aufnehmen
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => setKopfOffen(true)}>
              Bearbeiten
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void loeschen()}>
              Löschen
            </button>
          </div>
        )}
      </section>

      {live && s.rechte.protokollieren && <LiveBereich s={s} ausfuehren={ausfuehren} />}
      {live && !s.rechte.protokollieren && s.aktuellerTop && (
        <p className="sitzung-jetzt" role="status">
          Gerade dran: <strong>{s.tops.find((t) => t.id === s.aktuellerTop)?.titel}</strong>
        </p>
      )}

      <Tagesordnung s={s} ausfuehren={ausfuehren} />
      <Beschluesse s={s} ausfuehren={ausfuehren} />
      <AnwesenheitBereich s={s} ausfuehren={ausfuehren} />
      <ProtokollBereich s={s} ausfuehren={ausfuehren} />

      {kopfOffen && <KopfSheet s={s} ausfuehren={ausfuehren} onClose={() => setKopfOffen(false)} />}
    </Screen>
  );
}

/* ---------- Kopf bearbeiten ------------------------------------------------- */

function KopfSheet({ s, ausfuehren, onClose }: Teil & { onClose: () => void }) {
  const [titel, setTitel] = useState(s.titel);
  const [beginn, setBeginn] = useState(lokal(new Date(s.beginn)));
  const [ort, setOrt] = useState(s.ort ?? '');
  const [leitung, setLeitung] = useState(s.leitungId ?? '');
  const [protokoll, setProtokoll] = useState(zielWert(s.protokollId, s.protokollAmtId));
  const [mehrheit, setMehrheit] = useState<Mehrheit>(s.mehrheit);
  const personen = s.teilnehmer;

  async function speichern() {
    const ok = await ausfuehren(() =>
      sitzungApi.aendern(s.id, {
        titel: titel.trim(),
        beginn: new Date(beginn).toISOString(),
        ort: ort.trim() || null,
        leitungId: leitung || null,
        protokollId: zielAus(protokoll).person,
        protokollAmtId: zielAus(protokoll).amt,
        mehrheit,
      }),
    );
    if (ok) onClose();
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Sitzung bearbeiten"
      actions={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void speichern()}>
            Speichern
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="kopf-titel">Titel</label>
        <input
          id="kopf-titel"
          className="input"
          value={titel}
          maxLength={200}
          onChange={(e) => setTitel(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="kopf-beginn">Datum und Uhrzeit</label>
        <input
          id="kopf-beginn"
          className="input"
          type="datetime-local"
          value={beginn}
          onChange={(e) => setBeginn(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="kopf-ort">Ort</label>
        <input
          id="kopf-ort"
          className="input"
          value={ort}
          maxLength={200}
          onChange={(e) => setOrt(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="kopf-leitung">Sitzungsleitung</label>
        <select
          id="kopf-leitung"
          className="input"
          value={leitung}
          onChange={(e) => setLeitung(e.target.value)}
        >
          <option value="">– niemand –</option>
          {personen.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="kopf-protokoll">Protokollführung</label>
        <select
          id="kopf-protokoll"
          className="input"
          value={protokoll}
          onChange={(e) => setProtokoll(e.target.value)}
        >
          <option value="">– niemand –</option>
          {personen.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.name}
            </option>
          ))}
          <AmtOptionen chat={s.conversationId} />
        </select>
      </div>
      <div className="field">
        <label htmlFor="kopf-mehrheit">Beschlüsse brauchen</label>
        <select
          id="kopf-mehrheit"
          className="input"
          value={mehrheit}
          onChange={(e) => setMehrheit(e.target.value as Mehrheit)}
        >
          {(Object.keys(MEHRHEIT_TEXT) as Mehrheit[]).map((m) => (
            <option key={m} value={m}>
              {MEHRHEIT_TEXT[m]}
            </option>
          ))}
        </select>
      </div>
    </Sheet>
  );
}

/* ---------- Tagesordnung ---------------------------------------------------- */

function Anhaenge({ top }: { top: TopDto }) {
  if (top.anhaenge.length === 0) return null;
  return (
    <ul className="sitzung-anhaenge" aria-label="Unterlagen">
      {top.anhaenge.map((a) => (
        <li key={a.id}>
          <a href={mediaSrc(a)} target="_blank" rel="noreferrer">
            <span aria-hidden="true">{fileIconFor(a.mime, a.fileName)}</span>{' '}
            {a.fileName ?? 'Datei'}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Tagesordnung({ s, ausfuehren }: Teil) {
  const ich = useMyId();
  const liste = tagesordnung(s);
  const vorschlaege = s.tops.filter((t) => t.status === 'vorgeschlagen');
  const abgelehnt = s.tops.filter(
    (t) => t.status === 'abgelehnt' || t.status === 'zusammengefuehrt',
  );
  const [zielWahl, setZielWahl] = useState<Record<string, string>>({});

  function verschieben(index: number, nach: number) {
    if (nach < 0 || nach >= liste.length) return;
    const ids = liste.map((t) => t.id);
    const [weg] = ids.splice(index, 1);
    ids.splice(nach, 0, weg!);
    void ausfuehren(() => sitzungApi.reihenfolge(s.id, ids));
  }

  return (
    <section className="sitzung-bereich" aria-labelledby="sitzung-to">
      <h2 id="sitzung-to">Tagesordnung</h2>
      {liste.length === 0 && <p className="muted">Noch keine Tagesordnungspunkte.</p>}
      <ol className="sitzung-tops">
        {liste.map((t, i) => (
          <li
            key={t.id}
            className={`card sitzung-top${t.id === s.aktuellerTop && s.status === 'laufend' ? ' is-aktuell' : ''}`}
          >
            <div className="row row-between">
              <strong>
                TOP {i + 1}: {t.titel}
              </strong>
              {t.dauerMin != null && <span className="badge">{t.dauerMin} min</span>}
            </div>
            {t.beschreibung && <p className="sitzung-text">{t.beschreibung}</p>}
            {t.vorgeschlagenVonName && (
              <div className="faint">Vorgeschlagen von {t.vorgeschlagenVonName}</div>
            )}
            <Anhaenge top={t} />
            {t.notizen.trim() && (
              <div className="sitzung-notizen">
                <FormatierterText text={t.notizen} />
              </div>
            )}
            {s.rechte.leiten && (
              <div className="sitzung-knoepfe">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`TOP ${i + 1} nach oben`}
                  disabled={i === 0}
                  onClick={() => verschieben(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`TOP ${i + 1} nach unten`}
                  disabled={i === liste.length - 1}
                  onClick={() => verschieben(i, i + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() =>
                    void ausfuehren(() =>
                      sitzungApi.topAendern(s.id, t.id, { status: 'abgelehnt' }),
                    )
                  }
                >
                  Absetzen
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>

      {vorschlaege.length > 0 && (
        <>
          <h3>Vorschläge</h3>
          <ul className="sitzung-tops">
            {vorschlaege.map((t) => (
              <li key={t.id} className="card sitzung-top is-vorschlag">
                <strong>{t.titel}</strong>
                {t.beschreibung && <p className="sitzung-text">{t.beschreibung}</p>}
                <div className="faint">
                  von {t.vorgeschlagenVonName ?? 'unbekannt'}
                  {t.dauerMin != null && ` · etwa ${t.dauerMin} min`}
                </div>
                <Anhaenge top={t} />
                <div className="sitzung-knoepfe">
                  {s.rechte.leiten && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() =>
                          void ausfuehren(() =>
                            sitzungApi.topAendern(s.id, t.id, { status: 'angenommen' }),
                          )
                        }
                      >
                        Aufnehmen
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() =>
                          void ausfuehren(() =>
                            sitzungApi.topAendern(s.id, t.id, { status: 'abgelehnt' }),
                          )
                        }
                      >
                        Ablehnen
                      </button>
                      {liste.length > 0 && (
                        <span className="sitzung-zusammen">
                          <select
                            className="input"
                            aria-label="Zusammenführen mit"
                            value={zielWahl[t.id] ?? ''}
                            onChange={(e) => setZielWahl((z) => ({ ...z, [t.id]: e.target.value }))}
                          >
                            <option value="">Zusammenführen mit …</option>
                            {liste.map((z, i) => (
                              <option key={z.id} value={z.id}>
                                TOP {i + 1}: {z.titel}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={!zielWahl[t.id]}
                            onClick={() =>
                              void ausfuehren(() =>
                                sitzungApi.zusammenfuehren(s.id, t.id, zielWahl[t.id]!),
                              )
                            }
                          >
                            Zusammenführen
                          </button>
                        </span>
                      )}
                    </>
                  )}
                  {!s.rechte.leiten && t.vorgeschlagenVon === ich && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => void ausfuehren(() => sitzungApi.topLoeschen(s.id, t.id))}
                    >
                      Zurückziehen
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {abgelehnt.length > 0 && (
        <details className="sitzung-abgelehnt">
          <summary>Abgesetzt und zusammengeführt ({abgelehnt.length})</summary>
          <ul>
            {abgelehnt.map((t) => (
              <li key={t.id}>
                {t.titel}{' '}
                <span className="faint">
                  {t.status === 'zusammengefuehrt'
                    ? `→ in „${s.tops.find((z) => z.id === t.zusammengefuehrtIn)?.titel ?? '…'}“`
                    : '(abgesetzt)'}
                </span>
                {s.rechte.leiten && t.status === 'abgelehnt' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() =>
                      void ausfuehren(() =>
                        sitzungApi.topAendern(s.id, t.id, { status: 'angenommen' }),
                      )
                    }
                  >
                    Wieder aufnehmen
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {s.rechte.vorschlagen && <TopVorschlagen s={s} ausfuehren={ausfuehren} />}
    </section>
  );
}

function TopVorschlagen({ s, ausfuehren }: Teil) {
  const [offen, setOffen] = useState(false);
  const [titel, setTitel] = useState('');
  const [beschreibung, setBeschreibung] = useState('');
  const [dauer, setDauer] = useState('');
  const [dateien, setDateien] = useState<File[]>([]);
  const [laeuft, setLaeuft] = useState(false);
  const feld = useRef<HTMLInputElement | null>(null);

  async function senden() {
    if (!titel.trim() || laeuft) return;
    setLaeuft(true);
    try {
      // Unterlagen über den gewöhnlichen Upload; der Server hängt sie als
      // Nachricht in den Chat (dort entsteht das Sehrecht).
      const ids: string[] = [];
      for (const datei of dateien) {
        const kind = kindForFile(datei);
        if (!withinUploadLimit(kind, datei.size, datei.name)) return;
        const anhang = await uploadBlob({
          kind,
          mime: mimeForFile(datei),
          fileName: datei.name,
          blob: datei,
        });
        ids.push(anhang.id);
      }
      const minuten = Number(dauer);
      const ok = await ausfuehren(
        () =>
          sitzungApi.topVorschlagen(s.id, {
            titel: titel.trim(),
            beschreibung: beschreibung.trim() || null,
            dauerMin: dauer && Number.isFinite(minuten) && minuten > 0 ? Math.round(minuten) : null,
            attachmentIds: ids,
          }),
        'Der TOP wurde nicht eingetragen',
      );
      if (ok) {
        setTitel('');
        setBeschreibung('');
        setDauer('');
        setDateien([]);
        setOffen(false);
        toast(
          s.rechte.leiten
            ? 'TOP aufgenommen'
            : 'TOP vorgeschlagen – die Sitzungsleitung entscheidet',
        );
      }
    } catch (fehler) {
      toast(fehlertext(fehler, 'Hochladen fehlgeschlagen'), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  if (!offen) {
    return (
      <button type="button" className="btn" onClick={() => setOffen(true)}>
        ＋ {s.rechte.leiten ? 'TOP hinzufügen' : 'TOP vorschlagen'}
      </button>
    );
  }
  return (
    <div className="card sitzung-formular">
      <div className="field">
        <label htmlFor="top-titel">Titel des TOP</label>
        <input
          id="top-titel"
          className="input"
          value={titel}
          maxLength={200}
          onChange={(e) => setTitel(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="top-beschreibung">Kurze Beschreibung (optional)</label>
        <textarea
          id="top-beschreibung"
          className="textarea"
          rows={2}
          maxLength={4000}
          value={beschreibung}
          onChange={(e) => setBeschreibung(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="top-dauer">Zeitbedarf in Minuten (optional)</label>
        <input
          id="top-dauer"
          className="input"
          type="number"
          min={1}
          max={600}
          inputMode="numeric"
          value={dauer}
          onChange={(e) => setDauer(e.target.value)}
        />
      </div>
      <div className="field">
        <input
          ref={feld}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            setDateien((alt) => [...alt, ...Array.from(e.target.files ?? [])].slice(0, 10));
            e.target.value = '';
          }}
        />
        <button type="button" className="btn btn-sm" onClick={() => feld.current?.click()}>
          📎 Unterlagen anhängen
        </button>
        {dateien.length > 0 && (
          <ul className="sitzung-anhaenge">
            {dateien.map((d, i) => (
              <li key={`${d.name}-${i}`}>
                {d.name}{' '}
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`${d.name} entfernen`}
                  onClick={() => setDateien((alt) => alt.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        {dateien.length > 0 && <p className="faint">Die Unterlagen erscheinen auch im Chat.</p>}
      </div>
      <div className="sitzung-knoepfe">
        <button type="button" className="btn btn-ghost" onClick={() => setOffen(false)}>
          Abbrechen
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!titel.trim() || laeuft}
          onClick={() => void senden()}
        >
          {s.rechte.leiten ? 'Aufnehmen' : 'Vorschlagen'}
        </button>
      </div>
    </div>
  );
}

/* ---------- Live-Modus ------------------------------------------------------ */

function LiveBereich({ s, ausfuehren }: Teil) {
  const liste = tagesordnung(s);
  const index = Math.max(
    0,
    liste.findIndex((t) => t.id === s.aktuellerTop),
  );
  const top = liste[index] ?? null;
  const [notizen, setNotizen] = useState(top?.notizen ?? '');
  const [geaendert, setGeaendert] = useState(false);

  // Neuer TOP oder neuer Stand vom Server: übernehmen, solange nichts getippt ist.
  useEffect(() => {
    if (!geaendert) setNotizen(top?.notizen ?? '');
  }, [top?.id, top?.notizen, geaendert]);

  async function speichern(): Promise<boolean> {
    if (!top || !geaendert) return true;
    const ok = await ausfuehren(
      () => sitzungApi.topAendern(s.id, top.id, { notizen }),
      'Notizen nicht gespeichert',
    );
    if (ok) setGeaendert(false);
    return ok;
  }

  async function gehe(nach: number) {
    const ziel = liste[nach];
    if (!ziel) return;
    if (!(await speichern())) return;
    setGeaendert(false);
    await ausfuehren(() => sitzungApi.aendern(s.id, { aktuellerTop: ziel.id }));
  }

  if (!top) {
    return (
      <section className="card sitzung-live">
        <h2>Live</h2>
        <p className="muted">Nimm erst einen TOP in die Tagesordnung auf.</p>
      </section>
    );
  }
  return (
    <section className="card sitzung-live" aria-labelledby="sitzung-live">
      <div className="row row-between">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={index === 0}
          onClick={() => void gehe(index - 1)}
        >
          ‹ Zurück
        </button>
        <span className="faint">
          TOP {index + 1} von {liste.length}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={index >= liste.length - 1}
          onClick={() => void gehe(index + 1)}
        >
          Weiter ›
        </button>
      </div>
      <h2 id="sitzung-live">
        TOP {index + 1}: {top.titel}
      </h2>
      {top.beschreibung && <p className="sitzung-text">{top.beschreibung}</p>}
      <Anhaenge top={top} />
      <div className="field">
        <label htmlFor="live-notizen">Notizen zum TOP</label>
        <textarea
          id="live-notizen"
          className="textarea"
          rows={5}
          maxLength={20000}
          value={notizen}
          placeholder="Was besprochen wurde. *fett* und _kursiv_ wie im Chat."
          onChange={(e) => {
            setNotizen(e.target.value);
            setGeaendert(true);
          }}
          onBlur={() => void speichern()}
        />
        {geaendert && (
          <button type="button" className="btn btn-sm" onClick={() => void speichern()}>
            Notizen speichern
          </button>
        )}
      </div>
      <h3>Beschlüsse zu diesem TOP</h3>
      {s.beschluesse
        .filter((b) => b.topId === top.id)
        .map((b) => (
          <BeschlussZeile key={b.id} s={s} b={b} ausfuehren={ausfuehren} />
        ))}
      <BeschlussFormular s={s} topId={top.id} ausfuehren={ausfuehren} />
    </section>
  );
}

/* ---------- Beschlüsse ------------------------------------------------------ */

function zahlOderNull(wert: string): number | null {
  if (wert.trim() === '') return null;
  const n = Number(wert);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function BeschlussFormular({ s, topId, ausfuehren }: Teil & { topId: string | null }) {
  const [text, setText] = useState('');
  const [art, setArt] = useState<'zahlen' | 'abstimmung' | 'ohne'>('zahlen');
  const [ja, setJa] = useState('');
  const [nein, setNein] = useState('');
  const [enthaltung, setEnthaltung] = useState('');
  const [geheim, setGeheim] = useState(false);
  const [manuell, setManuell] = useState<Ergebnis | ''>('angenommen');
  const [laeuft, setLaeuft] = useState(false);
  const zahlen = [zahlOderNull(ja), zahlOderNull(nein), zahlOderNull(enthaltung)] as const;
  const vorschau =
    art === 'zahlen' && zahlen.some((z) => z != null)
      ? ergebnis(s.mehrheit, zahlen[0] ?? 0, zahlen[1] ?? 0, zahlen[2] ?? 0)
      : null;

  async function festhalten() {
    if (!text.trim() || laeuft) return;
    setLaeuft(true);
    try {
      let neu: SitzungDto;
      try {
        neu = await sitzungApi.beschlussAnlegen(s.id, {
          topId,
          text: text.trim(),
          ...(art === 'zahlen' && zahlen.some((z) => z != null)
            ? { ja: zahlen[0] ?? 0, nein: zahlen[1] ?? 0, enthaltung: zahlen[2] ?? 0 }
            : art === 'ohne'
              ? { ergebnis: manuell || null }
              : {}),
        });
      } catch (fehler) {
        toast(fehlertext(fehler, 'Beschluss nicht festgehalten'), 'error');
        return;
      }
      if (art === 'abstimmung') {
        const b = neu.beschluesse
          .filter((x) => x.text === text.trim() && x.topId === topId && x.pollId == null)
          .sort((x, y) => y.position - x.position)[0];
        if (b)
          await ausfuehren(
            () => sitzungApi.abstimmungStarten(s.id, b.id, geheim),
            'Abstimmung nicht gestartet',
          );
      } else {
        await ausfuehren(async () => neu);
      }
      setText('');
      setJa('');
      setNein('');
      setEnthaltung('');
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <div className="sitzung-formular">
      <div className="field">
        <label htmlFor={`beschluss-text-${topId ?? 'frei'}`}>Beschlusstext</label>
        <textarea
          id={`beschluss-text-${topId ?? 'frei'}`}
          className="textarea"
          rows={2}
          maxLength={4000}
          value={text}
          placeholder="Die Versammlung beschließt …"
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <fieldset className="sitzung-art">
        <legend>Abstimmung</legend>
        <label>
          <input
            type="radio"
            name={`art-${topId}`}
            checked={art === 'zahlen'}
            onChange={() => setArt('zahlen')}
          />{' '}
          Stimmen eintragen
        </label>
        <label>
          <input
            type="radio"
            name={`art-${topId}`}
            checked={art === 'abstimmung'}
            onChange={() => setArt('abstimmung')}
          />{' '}
          Abstimmung im Chat
        </label>
        <label>
          <input
            type="radio"
            name={`art-${topId}`}
            checked={art === 'ohne'}
            onChange={() => setArt('ohne')}
          />{' '}
          Ohne Zählung
        </label>
      </fieldset>
      {art === 'zahlen' && (
        <div className="sitzung-stimmen">
          <label>
            Ja
            <input
              className="input"
              type="number"
              min={0}
              inputMode="numeric"
              value={ja}
              onChange={(e) => setJa(e.target.value)}
            />
          </label>
          <label>
            Nein
            <input
              className="input"
              type="number"
              min={0}
              inputMode="numeric"
              value={nein}
              onChange={(e) => setNein(e.target.value)}
            />
          </label>
          <label>
            Enthaltung
            <input
              className="input"
              type="number"
              min={0}
              inputMode="numeric"
              value={enthaltung}
              onChange={(e) => setEnthaltung(e.target.value)}
            />
          </label>
          {vorschau && (
            <span className={`sitzung-ergebnis is-${vorschau}`} role="status">
              {vorschau}
            </span>
          )}
        </div>
      )}
      {art === 'abstimmung' && (
        <label className="poll-switch">
          <span>
            Geheim
            <span className="poll-hint">
              Niemand sieht, wer wie gestimmt hat – auch die Leitung nicht.
            </span>
          </span>
          <input type="checkbox" checked={geheim} onChange={(e) => setGeheim(e.target.checked)} />
        </label>
      )}
      {art === 'ohne' && (
        <select
          className="input"
          aria-label="Ergebnis"
          value={manuell}
          onChange={(e) => setManuell(e.target.value as Ergebnis | '')}
        >
          <option value="angenommen">angenommen</option>
          <option value="abgelehnt">abgelehnt</option>
          <option value="">ohne Ergebnis (zur Kenntnis)</option>
        </select>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!text.trim() || laeuft}
        onClick={() => void festhalten()}
      >
        {art === 'abstimmung' ? 'Abstimmung starten' : 'Beschluss festhalten'}
      </button>
    </div>
  );
}

/** Der Zwischenstand einer laufenden Abstimmung: nur, wie viele schon abgestimmt haben. */
function Zwischenstand({ pollId }: { pollId: string }) {
  const [poll, setPoll] = useState<PollDto | null>(null);
  useEffect(() => {
    let aus = false;
    void api.polls
      .byId(pollId)
      .then((p) => !aus && setPoll(p))
      .catch(() => undefined);
    const ab = realtime.on('poll.updated', ({ poll: p }) => {
      if (p.id === pollId) setPoll(p);
    });
    return () => {
      aus = true;
      ab();
    };
  }, [pollId]);
  if (!poll) return null;
  return (
    <span className="faint">
      {poll.voterCount} {poll.voterCount === 1 ? 'Stimme' : 'Stimmen'} abgegeben
      {poll.closedAt ? ' · beendet' : ''}
    </span>
  );
}

function BeschlussZeile({ s, b, ausfuehren }: Teil & { b: BeschlussDto }) {
  const laeuft = b.pollId != null && b.ja == null;
  return (
    <div className="sitzung-beschluss">
      <p className="sitzung-text">{b.text}</p>
      <div className="row row-between">
        {laeuft ? (
          <span>
            🗳️ Abstimmung läuft im Chat{b.geheim ? ' (geheim)' : ''} ·{' '}
            <Zwischenstand pollId={b.pollId!} />
          </span>
        ) : (
          <span className={b.ergebnis ? `sitzung-ergebnis is-${b.ergebnis}` : 'faint'}>
            {stimmenText(b)}
          </span>
        )}
        {s.rechte.protokollieren && (
          <span className="sitzung-knoepfe">
            {laeuft && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void ausfuehren(() => sitzungApi.abstimmungUebernehmen(s.id, b.id))}
              >
                Beenden und übernehmen
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Beschluss löschen"
              onClick={() => {
                if (window.confirm('Diesen Beschluss löschen?'))
                  void ausfuehren(() => sitzungApi.beschlussLoeschen(s.id, b.id));
              }}
            >
              ✕
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

function Beschluesse({ s, ausfuehren }: Teil) {
  const liste = tagesordnung(s);
  const [neu, setNeu] = useState(false);
  if (s.beschluesse.length === 0 && !s.rechte.protokollieren) return null;
  const topTitel = (id: string | null) => {
    const i = liste.findIndex((t) => t.id === id);
    return i >= 0 ? `TOP ${i + 1}: ${liste[i]!.titel}` : 'Ohne TOP';
  };
  return (
    <section className="sitzung-bereich" aria-labelledby="sitzung-beschluesse">
      <h2 id="sitzung-beschluesse">Beschlüsse</h2>
      {s.beschluesse.length === 0 && <p className="muted">Noch keine Beschlüsse.</p>}
      {s.beschluesse.map((b) => (
        <div key={b.id} className="card">
          <div className="faint">{topTitel(b.topId)}</div>
          <BeschlussZeile s={s} b={b} ausfuehren={ausfuehren} />
        </div>
      ))}
      {s.rechte.protokollieren &&
        s.status !== 'laufend' &&
        (neu ? (
          <div className="card">
            <BeschlussFormular s={s} topId={null} ausfuehren={ausfuehren} />
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => setNeu(true)}>
            ＋ Beschluss festhalten
          </button>
        ))}
    </section>
  );
}

/* ---------- Anwesenheit ----------------------------------------------------- */

const ANWESENHEIT_TEXT: Record<Anwesenheit, string> = {
  anwesend: 'anwesend',
  entschuldigt: 'entschuldigt',
  abwesend: 'abwesend',
};

function AnwesenheitBereich({ s, ausfuehren }: Teil) {
  const [gast, setGast] = useState('');
  const darf = s.rechte.protokollieren;
  const anwesend = s.teilnehmer.filter((t) => t.anwesenheit === 'anwesend').length;
  if (!darf && !s.teilnehmer.some((t) => t.anwesenheit) && s.gaeste.length === 0) return null;

  function gaesteSetzen(neu: string[]) {
    void ausfuehren(() => sitzungApi.aendern(s.id, { gaeste: neu }));
  }

  return (
    <section className="sitzung-bereich" aria-labelledby="sitzung-anwesenheit">
      <h2 id="sitzung-anwesenheit">
        Anwesenheit <span className="faint">({anwesend + s.gaeste.length} anwesend)</span>
      </h2>
      <ul className="sitzung-anwesenheit">
        {s.teilnehmer.map((t) => (
          <li key={t.userId} className="row row-between">
            <span>{t.name}</span>
            {darf ? (
              <select
                className="input"
                aria-label={`Anwesenheit ${t.name}`}
                value={t.anwesenheit ?? ''}
                onChange={(e) =>
                  void ausfuehren(() =>
                    sitzungApi.anwesenheit(
                      s.id,
                      t.userId,
                      (e.target.value || null) as Anwesenheit | null,
                    ),
                  )
                }
              >
                <option value="">–</option>
                {(Object.keys(ANWESENHEIT_TEXT) as Anwesenheit[]).map((a) => (
                  <option key={a} value={a}>
                    {ANWESENHEIT_TEXT[a]}
                  </option>
                ))}
              </select>
            ) : (
              <span className="faint">{t.anwesenheit ? ANWESENHEIT_TEXT[t.anwesenheit] : '–'}</span>
            )}
          </li>
        ))}
      </ul>
      <h3>Gäste</h3>
      {s.gaeste.length === 0 && <p className="faint">Keine Gäste.</p>}
      <ul className="sitzung-gaeste">
        {s.gaeste.map((g, i) => (
          <li key={`${g}-${i}`}>
            {g}
            {darf && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`${g} entfernen`}
                onClick={() => gaesteSetzen(s.gaeste.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            )}
          </li>
        ))}
      </ul>
      {darf && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!gast.trim()) return;
            gaesteSetzen([...s.gaeste, gast.trim()]);
            setGast('');
          }}
        >
          <input
            className="input"
            aria-label="Gast hinzufügen"
            placeholder="Name eines Gastes"
            maxLength={200}
            value={gast}
            onChange={(e) => setGast(e.target.value)}
          />
          <button type="submit" className="btn btn-sm" disabled={!gast.trim()}>
            Hinzufügen
          </button>
        </form>
      )}
    </section>
  );
}

/* ---------- Protokoll ------------------------------------------------------- */

function ProtokollBereich({ s, ausfuehren }: Teil) {
  const [entwurf, setEntwurf] = useState(s.protokollText ?? '');
  const [geaendert, setGeaendert] = useState(false);
  const [laeuft, setLaeuft] = useState(false);
  const darf = s.rechte.protokollieren;
  const freigegeben = s.status === 'freigegeben';

  useEffect(() => {
    if (!geaendert) setEntwurf(s.protokollText ?? '');
  }, [s.protokollText, geaendert]);

  const vorschauDatum = useMemo(() => new Date(), []);

  async function erstellen() {
    if (
      s.protokollText &&
      !window.confirm(
        'Den Entwurf aus den Sitzungsdaten neu schreiben? Eigene Berichtigungen gehen verloren.',
      )
    )
      return;
    const ok = await ausfuehren(
      () => sitzungApi.protokollSpeichern(s.id, protokollText(s)),
      'Protokoll nicht erstellt',
    );
    if (ok) setGeaendert(false);
  }

  async function speichern() {
    const ok = await ausfuehren(
      () => sitzungApi.protokollSpeichern(s.id, entwurf),
      'Protokoll nicht gespeichert',
    );
    if (ok) setGeaendert(false);
  }

  async function pdfHerunterladen() {
    const text = s.protokollText ?? entwurf;
    const bytes = protokollPdf(
      s,
      text,
      freigegeben && s.freigegebenAt ? new Date(s.freigegebenAt) : vorschauDatum,
    );
    await herunterladen(
      new Blob([bytes as BlobPart], { type: 'application/pdf' }),
      pdfDateiname(s),
    );
  }

  async function freigeben() {
    if (!s.protokollText || laeuft) return;
    if (
      !window.confirm(
        'Protokoll freigeben? Es erscheint als Notiz und PDF im Chat und lässt sich danach nicht mehr ändern.',
      )
    )
      return;
    setLaeuft(true);
    try {
      // Das PDF entsteht hier im Browser aus genau der Fassung, die freigegeben wird.
      const bytes = protokollPdf(s, s.protokollText, new Date());
      const anhang = await uploadBlob({
        kind: 'file',
        mime: 'application/pdf',
        fileName: pdfDateiname(s),
        blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }),
      });
      const ok = await ausfuehren(
        () => sitzungApi.freigeben(s.id, s.protokollFassung, anhang.id),
        'Nicht freigegeben',
      );
      if (ok) toast('Protokoll freigegeben und in den Chat gestellt');
    } catch (fehler) {
      toast(fehlertext(fehler, 'Das PDF konnte nicht hochgeladen werden'), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  if (!s.protokollText && !(darf && s.status !== 'vorbereitung')) return null;

  return (
    <section className="sitzung-bereich" aria-labelledby="sitzung-protokoll">
      <h2 id="sitzung-protokoll">Protokoll</h2>
      {s.protokollText && (
        <p className="faint" role="note">
          Fassung {s.protokollFassung}
          {freigegeben && s.freigegebenAt
            ? ` · freigegeben am ${datumText(s.freigegebenAt)} von ${nameVon(s, s.freigegebenVon)} – unveränderlich`
            : ' · Entwurf'}
        </p>
      )}
      {!s.protokollText && darf && (
        <button type="button" className="btn btn-primary" onClick={() => void erstellen()}>
          Protokoll erstellen
        </button>
      )}
      {s.protokollText && darf && !freigegeben ? (
        <>
          <textarea
            className="textarea sitzung-protokolltext"
            aria-label="Protokolltext"
            rows={16}
            value={entwurf}
            onChange={(e) => {
              setEntwurf(e.target.value);
              setGeaendert(true);
            }}
          />
          <p className="faint">
            # Titel, ## Überschrift, - Aufzählung; eine Zeile aus Punkten wird zur
            Unterschriftslinie.
          </p>
          <div className="sitzung-knoepfe">
            {geaendert && (
              <button type="button" className="btn" onClick={() => void speichern()}>
                Berichtigung speichern
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => void erstellen()}>
              Neu aus Sitzungsdaten
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void pdfHerunterladen()}>
              PDF-Vorschau
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={geaendert || laeuft}
              onClick={() => void freigeben()}
            >
              {laeuft ? 'Wird freigegeben …' : 'Freigeben'}
            </button>
          </div>
        </>
      ) : (
        s.protokollText && (
          <>
            <div className="card sitzung-protokollansicht">
              {s.protokollText.split('\n').map((zeile, i) =>
                zeile.startsWith('#') ? (
                  <strong key={i} className="sitzung-protokoll-ueberschrift">
                    {zeile.replace(/^#+\s*/, '')}
                  </strong>
                ) : (
                  <div key={i}>{zeile ? <FormatierterText text={zeile} /> : ' '}</div>
                ),
              )}
            </div>
            <div className="sitzung-knoepfe">
              <button type="button" className="btn" onClick={() => void pdfHerunterladen()}>
                PDF herunterladen
              </button>
              <Link className="btn btn-ghost" to={`/chats/${s.conversationId}`}>
                Zum Chat
              </Link>
            </div>
          </>
        )
      )}
    </section>
  );
}
