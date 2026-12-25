import { LangText } from '../../components/LangText.js';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { datumAusSuche, formatDuration, type AttachmentDto } from '@initiative/shared';
import { Spinner } from '../../components/Feedback.js';
import { useNamen } from '../../state/leute.js';
import { useMyId } from '../../state/session.js';
import { ausgeblendeteZeigen, type Kasten } from './fundstellen.js';
import { toast } from '../../state/ui.js';
import { FileViewer } from './FileViewer.js';
import { WeiterMarke } from './WeiterLaden.js';
import {
  dateienSuchen,
  type DateiArt,
  type DateiTreffer,
  type DatumWahl,
  type InhaltErkannt,
} from './dateiSuche.js';
import { beiVergessen } from '../../state/dateiVergessen.js';
import { gebiet, tr } from '../../lib/sprache.js';

const GeheimHinweis = lazy(() => import('./GeheimHinweis.js'));

const ARTEN: { id: DateiArt; label: string }[] = [
  { id: 'image', label: tr('Bilder') },
  { id: 'video', label: tr('Videos') },
  { id: 'audio', label: tr('Ton') },
  { id: 'file', label: tr('Dokumente/PDF') },
  { id: 'sticker', label: tr('Sticker') },
];

const WARTEN_MS = 300;
const SEITE = 40;

function tagText(iso: string): string {
  return new Date(iso).toLocaleDateString(gebiet(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

const INHALT_SCHLUESSEL = 'dateisuche.nachInhalt';

/** Der Schalter „Nach Inhalt suchen“ bleibt auf diesem Gerät, wie er war. */
function inhaltGemerkt(): boolean {
  try {
    return localStorage.getItem(INHALT_SCHLUESSEL) === '1';
  } catch {
    return false;
  }
}

function inhaltMerken(an: boolean) {
  try {
    localStorage.setItem(INHALT_SCHLUESSEL, an ? '1' : '0');
  } catch {
    // Privater Modus: dann eben nur für diese Sitzung.
  }
}

/** „2025-12-01“ aus einem Datumsfeld → Ortszeit-Mitternacht (bzw. Tag danach). */
function feldZeit(wert: string, tagDanach: boolean): Date | null {
  const teile = /^(\d{4})-(\d{2})-(\d{2})$/.exec(wert);
  if (!teile) return null;
  return new Date(+teile[1], +teile[2] - 1, +teile[3] + (tagDanach ? 1 : 0));
}

function spaeter(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function frueher(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

/**
 * „Dateien in allen Sammlungen“ – unter dem Suchfeld der Dateien-Übersicht.
 *
 * Derselbe Text wie für die Sammlungen; eine Datumsangabe darin („Dezember
 * 2025“, „gestern“, „Sommer 2024“) wird zum Zeitraum (`datumAusSuche`) und
 * lässt sich mit einem Tipp wieder als Wort nehmen. Was der Server liefert,
 * darf man öffnen – gesperrte, ausgeschlossene und 🔒-Dateien kommen gar
 * nicht erst mit.
 */
export function DateiSuche({
  suche,
  bild,
  sammlung,
  schonGezeigt,
  zurNachricht,
}: {
  suche: string;
  /** Nur in dieser Sammlung suchen (die Liste darüber filtert schon nach Namen). */
  sammlung?: string;
  /** Dateien, die die Liste darüber schon zeigt. */
  schonGezeigt?: ReadonlySet<string>;
  /** In der Suche im Chat: immer nach Inhalt, mit dem Sprung zur Nachricht. */
  zurNachricht?: (messageId: string, strangId?: string) => void;
  /** Das Vorschaubild einer Kachel – dasselbe wie in den Sammlungen. */
  bild: (anhang: AttachmentDto, kaesten?: Kasten[]) => ReactNode;
}) {
  const myId = useMyId();
  const imChat = zurNachricht != null;
  const [text, setText] = useState(suche.trim());
  const [arten, setArten] = useState<DateiArt[]>([]);
  const [person, setPerson] = useState<string | null>(null);
  const [vonFeld, setVonFeld] = useState('');
  const [bisFeld, setBisFeld] = useState('');
  const [datumWahl, setDatumWahl] = useState<DatumWahl>('auto');
  const [zeitraumOffen, setZeitraumOffen] = useState(false);
  /** Diese Stelle ist ein Wort, kein Datum („nicht als Datum“). */
  const [keinDatum, setKeinDatum] = useState<string | null>(null);

  const [alleTreffer, setTreffer] = useState<DateiTreffer[]>([]);
  const treffer = useMemo(
    () => alleTreffer.filter((t) => !schonGezeigt?.has(t.attachment.id)),
    [alleTreffer, schonGezeigt],
  );
  const [weiter, setWeiter] = useState<string | null>(null);
  const [laedt, setLaedt] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const [personen, setPersonen] = useState<{ id: string; anzahl: number }[]>([]);
  const [hochlader, setHochlader] = useState<{ id: string; rest: string }[]>([]);
  /** „Hochgeladen von …“ – gilt nur für die Anfrage, zu der es angeboten wurde. */
  const [vonWahl, setVonWahl] = useState<{ zu: string; id: string; rest: string } | null>(null);
  const [verschluesselt, setVerschluesselt] = useState(0);
  const [blindAktiv, setBlindAktiv] = useState(false);
  const [offen, setOffen] = useState<number>(-1);
  /** Womit die gezeigten Treffer gefunden wurden (nur „Nach Inhalt suchen“). */
  const [gefragt, setGefragt] = useState<string | null>(null);
  const [nachInhalt, setNachInhalt] = useState(() => imChat || inhaltGemerkt());
  const [erkannt, setErkannt] = useState<InhaltErkannt | null>(null);
  const [geheim, setGeheim] = useState<{ dateien: number; serverFrage: boolean } | null>(null);
  const lauf = useRef(0);
  const geurteilt = useRef(false);

  useEffect(
    () => beiVergessen((ids) => setTreffer((t) => t.filter((e) => !ids.has(e.attachment.id)))),
    [],
  );

  // Erst suchen, wenn die Eingabe kurz ruht.
  useEffect(() => {
    const t = setTimeout(() => setText(suche.trim()), WARTEN_MS);
    return () => clearTimeout(t);
  }, [suche]);

  const datum = useMemo(() => {
    const erkannt = text ? datumAusSuche(text) : null;
    return erkannt && erkannt.text !== keinDatum ? erkannt : null;
  }, [text, keinDatum]);
  const rest = datum ? datum.rest : text;
  const von = spaeter(datum?.von ?? null, feldZeit(vonFeld, false));
  const bis = frueher(datum?.bis ?? null, feldZeit(bisFeld, true));
  const vonIso = von?.toISOString() ?? null;
  const bisIso = bis?.toISOString() ?? null;
  const aktiv = text.length >= 2 && (rest.length > 0 || vonIso != null || bisIso != null);
  const hochgeladenVon = vonWahl?.zu === rest ? vonWahl : null;
  /** Wonach gesucht wird – mit „Hochgeladen von Tim“ ohne „Tim“. */
  const frage = hochgeladenVon ? hochgeladenVon.rest : rest;
  const vonId = hochgeladenVon?.id ?? null;
  const filter = useMemo(
    () => ({
      arten,
      person: vonId ?? person,
      von: vonIso,
      bis: bisIso,
      datum: datumWahl,
      limit: SEITE,
      inhalt: nachInhalt,
      sammlung,
    }),
    [arten, person, vonId, vonIso, bisIso, datumWahl, nachInhalt, sammlung],
  );

  async function laden(neu: boolean) {
    const nummer = neu ? ++lauf.current : lauf.current;
    setLaedt(true);
    setFehler(null);
    try {
      const bisher = neu ? [] : alleTreffer;
      const seite = await dateienSuchen(
        frage,
        filter,
        neu ? null : weiter,
        new Set(bisher.map((t) => t.wurzelId)),
      );
      if (nummer !== lauf.current) return;
      setTreffer([...bisher, ...seite.items]);
      setWeiter(seite.nextCursor);
      setGefragt(nachInhalt && frage ? frage : null);
      setBlindAktiv(seite.blindAktiv);
      if (seite.personen) setPersonen(seite.personen);
      if (neu && !hochgeladenVon) setHochlader(seite.hochlader ?? []);
      if (seite.verschluesselt !== undefined) setVerschluesselt(seite.verschluesselt);
      if (neu) setErkannt(seite.inhalt ?? null);
      if (neu) setGeheim(seite.geheim ?? null);
    } catch (e) {
      if (nummer !== lauf.current) return;
      setFehler(e instanceof Error ? e.message : tr('Die Suche hat nicht geklappt.'));
    } finally {
      if (nummer === lauf.current) setLaedt(false);
    }
  }

  useEffect(() => {
    if (!aktiv) {
      lauf.current += 1;
      setTreffer([]);
      setWeiter(null);
      setLaedt(false);
      return;
    }
    void laden(true);
    // `laden` liest den Stand frisch; neu gesucht wird nur, wenn sich die Frage ändert.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aktiv, frage, filter]);

  const name = useNamen(
    [...personen, ...hochlader].map((p) => p.id),
    myId ?? undefined,
  );

  if (text.length < 2) return null;

  const titel = imChat
    ? tr('Fotos, Videos, Ton und Dokumente dieses Chats')
    : sammlung
      ? tr('Weitere Treffer in dieser Sammlung')
      : tr('Dateien in allen Sammlungen');
  const umschalten = (art: DateiArt) =>
    setArten((vorher) =>
      vorher.includes(art) ? vorher.filter((a) => a !== art) : [...vorher, art],
    );

  return (
    <section className="stack" aria-label={titel} data-testid="datei-suche">
      <h2 className="fil-abschnitt">{titel}</h2>
      <div className="lf">
        <div className="lf-zeile">
          {!imChat && (
            <label className="fil-meta">
              <input
                type="checkbox"
                checked={nachInhalt}
                data-testid="datei-suche-inhalt"
                onChange={(e) => {
                  setNachInhalt(e.target.checked);
                  inhaltMerken(e.target.checked);
                }}
              />{' '}
              {tr('Nach Inhalt suchen')}
            </label>
          )}
          {nachInhalt && erkannt && (
            <span className="fil-meta" data-testid="datei-suche-erkannt">
              {[
                ...erkannt.arten.map((a) => tr('Art: {a}', { a })),
                ...(erkannt.personen ?? []).map((p) => `👤 ${p}`),
                ...erkannt.orte.map((o) => `📍 ${o}`),
              ].join(' · ')}
            </span>
          )}
        </div>
        {nachInhalt && (
          <LangText className="fil-hint" testId="datei-suche-inhalt-hinweis">
            {tr(
              'Sucht auch im Text von PDFs, Dokumenten und Fotos, nach dem, was auf Fotos und in Videos zu sehen ist („grüner Hut“) und was in Videos, Sprachnachrichten und Audiodateien gesagt wird, nach Bedeutung, nach dem Aufnahmeort und nach Personen, die markiert oder erkannt sind („Anna und Mark in Riga“). In verschlüsselten Dateien sucht dieses Gerät selbst – in denen, die schon ein Gerät erfasst hat (Einstellungen, „Verschlüsselte Dateien erfassen“); Orte und Gesichter gibt es dort nicht.',
            )}
          </LangText>
        )}
        {/* Was gerade fehlt, bleibt immer sichtbar. */}
        {nachInhalt && erkannt && !erkannt.dienst && (
          <p className="fil-hint" data-testid="datei-suche-inhalt-stand">
            {tr(
              'Auf diesem Server werden Inhalte noch nicht erfasst – gesucht wird in Namen und schon erfassten Texten.',
            )}
          </p>
        )}
        {nachInhalt && erkannt?.dienst && erkannt.volltext && !erkannt.bedeutung && (
          <p className="fil-hint" data-testid="datei-suche-inhalt-stand">
            {tr('Die Suche nach Bedeutung ist gerade nicht erreichbar – gesucht wird im Wortlaut.')}
          </p>
        )}
        {nachInhalt && aktiv && gefragt && (erkannt?.ausgeblendet ?? 0) > 0 && (
          <p className="fil-hint" data-testid="datei-suche-ausgeblendet">
            {tr('Mit „Passt nicht“ ausgeblendet: {anzahl}', {
              anzahl: erkannt?.ausgeblendet ?? 0,
            })}{' '}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() =>
                void ausgeblendeteZeigen(gefragt)
                  .then(() => laden(true))
                  .catch(() => toast(tr('Das hat nicht geklappt'), 'error'))
              }
            >
              {tr('Wieder zeigen')}
            </button>
          </p>
        )}
        {nachInhalt && !laedt && aktiv && erkannt?.dienst && erkannt.bilderGefragt && (
          <>
            {erkannt.bilder === false && (
              <p className="fil-hint" role="status" data-testid="datei-suche-bilder-fehlen">
                {tr('Was auf Bildern zu sehen ist, konnte gerade nicht mitgesucht werden.')}{' '}
                <button type="button" className="btn btn-sm" onClick={() => void laden(true)}>
                  {tr('Noch einmal suchen')}
                </button>
              </p>
            )}
            {(erkannt.bilderOffen ?? 0) > 0 && (
              <p className="fil-hint" role="status" data-testid="datei-suche-bilder-offen">
                {erkannt.bilderOffen === 1
                  ? tr('1 Bild oder Video ist noch nicht erfasst und fehlt hier noch.')
                  : tr('{anzahl} Bilder und Videos sind noch nicht erfasst und fehlen hier noch.', {
                      anzahl: erkannt.bilderOffen ?? 0,
                    })}
              </p>
            )}
          </>
        )}
        {nachInhalt && geheim && geheim.dateien > 0 && (
          <Suspense fallback={null}>
            <GeheimHinweis
              serverFrage={geheim.serverFrage}
              onModell={() => aktiv && void laden(true)}
            />
          </Suspense>
        )}
        <div className="lf-zeile">
          <span className="lf-label">{tr('Dateiart')}</span>
          <div className="lf-chips" role="group" aria-label={tr('Dateiart')}>
            {ARTEN.map((art) => {
              const an = arten.includes(art.id);
              return (
                <button
                  key={art.id}
                  type="button"
                  className={an ? 'lf-chip is-an' : 'lf-chip'}
                  aria-pressed={an}
                  data-testid={`datei-suche-art-${art.id}`}
                  onClick={() => umschalten(art.id)}
                >
                  {art.label}
                </button>
              );
            })}
          </div>
        </div>
        {hochlader.length > 0 && (
          <div className="lf-zeile">
            <span className="lf-label">{tr('Hochgeladen von')}</span>
            <div className="lf-chips" role="group" aria-label={tr('Hochgeladen von')}>
              {hochlader.map((h) => {
                const an = vonId === h.id;
                return (
                  <button
                    key={h.id}
                    type="button"
                    className={an ? 'lf-chip is-an' : 'lf-chip'}
                    aria-pressed={an}
                    data-testid="datei-suche-hochlader"
                    data-tipp={tr('Zeigt, was diese Person hochgeladen hat')}
                    onClick={() => setVonWahl(an ? null : { zu: rest, ...h })}
                  >
                    ⬆️ {name(h.id)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {!vonId && (personen.length > 1 || person) ? (
          <div className="lf-zeile">
            <span className="lf-label">{tr('Von Person')}</span>
            <div className="lf-chips" role="group" aria-label={tr('Von Person')}>
              {personen.map((p) => {
                const an = person === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={an ? 'lf-chip is-an' : 'lf-chip'}
                    aria-pressed={an}
                    onClick={() => setPerson(an ? null : p.id)}
                  >
                    {name(p.id)} · {p.anzahl}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <div className="lf-zeile">
          <span className="lf-label">{tr('Zeitraum')}</span>
          <div className="lf-chips">
            {datum && (
              <button
                type="button"
                className="lf-chip is-an"
                data-testid="datei-suche-datum"
                data-tipp={tr('Als Datum erkannt – tippen, um es als Wort zu suchen')}
                onClick={() => setKeinDatum(datum.text)}
              >
                📅 {datum.beschreibung} ✕
              </button>
            )}
            {keinDatum && !datum && (
              <button type="button" className="lf-chip" onClick={() => setKeinDatum(null)}>
                {tr('„{keinDatum}“ als Datum nehmen', { keinDatum })}
              </button>
            )}
            <button
              type="button"
              className={vonFeld || bisFeld ? 'lf-chip is-an' : 'lf-chip'}
              aria-expanded={zeitraumOffen}
              onClick={() => setZeitraumOffen(!zeitraumOffen)}
            >
              {vonFeld || bisFeld
                ? `${vonFeld ? tagText(vonFeld) : '…'} – ${bisFeld ? tagText(bisFeld) : '…'}`
                : tr('Von … bis …')}
            </button>
          </div>
        </div>
        {(zeitraumOffen || datum) && (
          <label className="fil-meta">
            {tr('Welches Datum zählt?')}{' '}
            <select
              className="input"
              value={datumWahl}
              data-testid="datei-suche-datumwahl"
              onChange={(e) => setDatumWahl(e.target.value as DatumWahl)}
            >
              <option value="auto">{tr('📷 Aufnahme, sonst ⬆️ Hochladen')}</option>
              <option value="aufgenommen">{tr('Nur 📷 Aufnahme')}</option>
              <option value="hochgeladen">{tr('Nur ⬆️ Hochladen')}</option>
              <option value="beide">{tr('📷 Aufnahme oder ⬆️ Hochladen')}</option>
            </select>
          </label>
        )}
        {zeitraumOffen && (
          <div className="lf-zeile">
            <label className="fil-meta">
              {tr('von')}{' '}
              <input
                type="date"
                className="input"
                value={vonFeld}
                data-testid="datei-suche-von"
                onChange={(e) => setVonFeld(e.target.value)}
              />
            </label>
            <label className="fil-meta">
              {tr('bis')}{' '}
              <input
                type="date"
                className="input"
                value={bisFeld}
                data-testid="datei-suche-bis"
                onChange={(e) => setBisFeld(e.target.value)}
              />
            </label>
          </div>
        )}
      </div>
      {fehler && (
        <p className="fil-hint" role="alert">
          {fehler}
        </p>
      )}
      {!laedt && !fehler && aktiv && treffer.length === 0 && (
        <p className="fil-hint" role="status">
          {sammlung
            ? nachInhalt
              ? tr('Keine weitere Datei passt.')
              : tr(
                  'Keine weitere Datei passt. Mit „Nach Inhalt suchen“ findest du auch Personen, Orte und was auf Bildern zu sehen ist.',
                )
            : tr('Keine Datei passt.')}
        </p>
      )}
      {treffer.length > 0 && (
        <ul className="fil-grid" aria-label={tr('Gefundene Dateien')}>
          {treffer.map((t, i) => (
            <li key={t.wurzelId} className="fil-tile" data-testid="datei-suche-treffer">
              <button
                type="button"
                className="fil-tile-open"
                onClick={() => setOffen(i)}
                title={t.sammlungen.map((s) => s.name).join(', ')}
              >
                {bild(t.attachment, t.kaesten)}
                <span className="fil-tile-name truncate">
                  {t.verschluesselt ? '🔐 ' : ''}
                  {t.titel || t.attachment.fileName || tr('Datei')}
                </span>
                <span
                  className="fil-meta"
                  data-tipp={
                    t.datumArt === 'aufgenommen' ? tr('Aufgenommen am') : tr('Hochgeladen am')
                  }
                >
                  {t.datumArt === 'aufgenommen' ? '📷' : '⬆️'} {tagText(t.datum)}
                </span>
                {t.stelleMs != null && (
                  <span className="fil-meta" data-testid="datei-suche-stelle">
                    {tr('▶ passt ab {formatDuration}', {
                      formatDuration: formatDuration(t.stelleMs),
                    })}
                  </span>
                )}
                {t.zitat && (
                  <span className="fil-meta fil-zitat" data-testid="datei-suche-zitat">
                    „{t.zitat}“
                  </span>
                )}
                {t.sammlungen.length > 0 && (
                  <span className="fil-meta truncate">
                    {t.sammlungen.map((s) => s.name).join(' · ')}
                  </span>
                )}
              </button>
              {zurNachricht && t.nachrichtId && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  data-testid="datei-suche-zur-nachricht"
                  onClick={() => zurNachricht(t.nachrichtId!, t.strangId)}
                >
                  {tr('Im Chat zeigen')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {laedt && treffer.length === 0 && <Spinner label={tr('Dateien werden gesucht …')} />}
      <WeiterMarke
        mehr={weiter != null}
        laedt={laedt}
        onWeiter={() => void laden(false)}
        testId="datei-suche-weiter"
      />
      <p className="fil-hint">
        {tr(
          'Gesucht wird in Namen, Titeln, Notizen, Nachrichtentexten und Sammlungsnamen; das Datum ist das der Aufnahme (📷), sonst das des Hochladens (⬆️).',
        )}
        {verschluesselt > 0 &&
          (blindAktiv
            ? tr(
                ' Verschlüsselte Dateien findet die Suche über ganze Wörter, Wortanfänge und Wortteile ihres Namens – getrennt von den übrigen Angaben.',
              )
            : verschluesselt === 1
              ? tr(
                  ' In einer verschlüsselten Sammlung findet die Suche Dateinamen erst, wenn dieses Gerät ihre Schlüssel hat.',
                )
              : tr(
                  ' In {verschluesselt} verschlüsselten Sammlungen findet die Suche Dateinamen erst, wenn dieses Gerät ihre Schlüssel hat.',
                  { verschluesselt },
                ))}
      </p>
      {offen >= 0 && offen < treffer.length && (
        <FileViewer
          items={treffer.map((t) => t.attachment)}
          index={offen}
          startMs={(datei) => treffer.find((t) => t.attachment.id === datei.id)?.stelleMs}
          fundFrage={(datei) => {
            const t = treffer.find((x) => x.attachment.id === datei.id);
            return t && gefragt
              ? {
                  q: gefragt,
                  wurzelId: t.wurzelId,
                  verschluesselt: t.verschluesselt,
                  passt: t.passt,
                }
              : undefined;
          }}
          onUrteil={() => (geurteilt.current = true)}
          onClose={() => {
            setOffen(-1);
            // Erst jetzt neu suchen – sonst rutschte die offene Datei weg.
            if (geurteilt.current) void laden(true);
            geurteilt.current = false;
          }}
          aktionen={{ onGeaendert: () => void laden(true) }}
        />
      )}
    </section>
  );
}
