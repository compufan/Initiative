import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDuration, type AttachmentDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { PersonenWahl } from '../../components/PersonenWahl.js';
import { errorMessage } from '../profile/helpers.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { fundZu, GesichterImBild } from './GesichterImBild.js';
import { personenApi, type FundHier, type GesichtWahl, type PersonenHier } from './personen.js';
import { tr } from '../../lib/sprache.js';

/**
 * „Personen“ im Betrachter: wer auf diesem Foto oder in diesem Video ist.
 *
 * Markieren von Hand geht immer. Vermutet und bestätigt wird nur, wer für
 * sich zugestimmt hat; „Das bin ich“ sagt jede Person selbst. Wer es gesondert
 * erlaubt hat, den dürfen andere zuordnen – als Vorschlag, den er bestätigt.
 */
export function PersonenBlatt({
  datei,
  open,
  onClose,
}: {
  datei: AttachmentDto;
  open: boolean;
  onClose: () => void;
}) {
  const ich = useMyId();
  const [stand, setStand] = useState<PersonenHier | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sucht, setSucht] = useState(false);
  /** Beim Blättern zählt nur die Antwort zur Datei, die gerade zu sehen ist. */
  const lauf = useRef(0);
  const [name, setName] = useState('');
  const [gesichter, setGesichter] = useState<GesichtWahl[] | null>(null);
  const [gesicht, setGesicht] = useState<GesichtWahl | null>(null);
  const [privatName, setPrivatName] = useState('');
  /** Warum die Rahmen fehlen – der Rest des Blatts geht trotzdem. */
  const [ohneRahmen, setOhneRahmen] = useState<string | null>(null);

  const laden = useCallback(async () => {
    try {
      setStand(await personenApi.hier(datei.id));
      setFehler(null);
    } catch (e) {
      setFehler(errorMessage(e, tr('Nicht geladen')));
    }
  }, [datei.id]);

  useEffect(() => {
    setStand(null);
    setGesichter(null);
    setGesicht(null);
    setOhneRahmen(null);
    setSucht(false);
    lauf.current += 1;
    if (open) void laden();
  }, [open, laden]);

  async function tun(was: () => Promise<unknown>, fertig?: string) {
    setBusy(true);
    try {
      await was();
      if (fertig) toast(fertig, 'success');
      await laden();
      return true;
    } catch (e) {
      toast(errorMessage(e, tr('Das hat nicht geklappt')), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function gesichterHolen() {
    const nummer = ++lauf.current;
    setSucht(true);
    setOhneRahmen(null);
    try {
      const { gesichter: gefunden } = await personenApi.gesichter(datei.id);
      if (nummer === lauf.current) setGesichter(gefunden);
    } catch (e) {
      if (nummer === lauf.current) setOhneRahmen(errorMessage(e, tr('Gesichter nicht gefunden')));
    } finally {
      if (nummer === lauf.current) setSucht(false);
    }
  }

  // Die Rahmen gleich beim Öffnen: Wer hier ist, will auf ein Gesicht tippen.
  const zeigbar = Boolean(stand?.gesichter) && datei.kind === 'image';
  useEffect(() => {
    if (open && zeigbar) void gesichterHolen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, zeigbar, datei.id]);

  async function benennen(fertig: string, wer?: { name: string } | { userId: string }) {
    if (!gesicht) return;
    const gut = await tun(() => personenApi.benennen(datei.id, gesicht.kasten, wer), fertig);
    if (gut) {
      setGesicht(null);
      setPrivatName('');
    }
  }

  const gewaehlterFund = gesicht && stand ? fundZu(stand.funde, gesicht.kasten) : undefined;

  /** Ja und Nein zu einem Fund – je nachdem, was mir zusteht. */
  function urteil(f: FundHier) {
    const sagen = (ja: boolean, fertig?: string) =>
      void tun(() => personenApi.entscheiden(f.id, ja), fertig).then((gut) => {
        if (gut) setGesicht(null);
      });
    return (
      <>
        {((f.meins && f.zustand === 'vorschlag') || f.zustimmbar) && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() =>
              sagen(
                true,
                f.meins
                  ? undefined
                  : tr('{name} bekommt den Vorschlag und bestätigt ihn selbst.', { name: f.name }),
              )
            }
          >
            {f.meins && !f.privat ? tr('Das bin ich') : tr('Stimmt')}
          </button>
        )}
        {(f.meins || f.beurteilbar) && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => sagen(false)}>
            {f.meins && !f.privat ? tr('Das bin ich nicht') : tr('Stimmt nicht')}
          </button>
        )}
        {((f.vonMir && !f.meins) || f.vonMirAbgelehnt) && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            aria-label={tr('Zuordnung {name} zurücknehmen', { name: f.name })}
            onClick={() => void tun(() => personenApi.zuordnungLoeschen(f.id))}
          >
            {tr('Zurücknehmen')}
          </button>
        )}
      </>
    );
  }

  const markierte = new Set(stand?.markierungen.map((m) => m.userId).filter(Boolean) as string[]);

  return (
    <Sheet open={open} onClose={onClose} title={tr('Personen')}>
      <div className="stack" data-testid="personen-blatt">
        {fehler && (
          <p className="fil-hint" role="alert">
            {fehler}
          </p>
        )}
        {!stand && !fehler && <Spinner label={tr('Wird geladen …')} />}
        {stand && (
          <>
            {zeigbar && (
              <>
                {gesichter === null ? (
                  sucht ? (
                    <Spinner
                      label={tr('Gesichter werden gesucht … Beim ersten Mal dauert es etwas.')}
                    />
                  ) : (
                    <>
                      {ohneRahmen && (
                        <p className="fil-hint" role="status">
                          {ohneRahmen}
                        </p>
                      )}
                      <button
                        type="button"
                        className="btn"
                        data-testid="gesichter-zeigen"
                        onClick={() => void gesichterHolen()}
                      >
                        {tr('Gesichter in diesem Foto zeigen')}
                      </button>
                    </>
                  )
                ) : (
                  <GesichterImBild
                    datei={datei}
                    gesichter={gesichter}
                    funde={stand.funde}
                    ich={ich}
                    gewaehlt={gesicht}
                    busy={busy}
                    onWahl={setGesicht}
                  />
                )}
                {!gesicht && gesichter !== null && gesichter.length > 0 && (
                  <p className="fil-hint" style={{ margin: 0 }}>
                    {tr('Tippe auf ein Gesicht, um es zuzuordnen.')}
                  </p>
                )}
                {gesicht && (
                  <div className="stack" role="group" aria-label={tr('Wer ist das?')}>
                    {gewaehlterFund?.zustand === 'vorschlag' && (
                      <div className="per-zeile" data-testid="gesicht-frage">
                        <strong className="per-name">
                          {gewaehlterFund.userId === ich
                            ? tr('Bist du das?')
                            : tr('Ist das {name}?', { name: gewaehlterFund.name })}
                        </strong>
                        {urteil(gewaehlterFund)}
                      </div>
                    )}
                    <h3 className="fil-abschnitt">{tr('Wer ist das?')}</h3>
                    {stand.zugestimmt && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => void benennen(tr('Gemerkt.'))}
                      >
                        {tr('Das bin ich')}
                      </button>
                    )}
                    {stand.zuordenbar.length > 0 && (
                      <>
                        <select
                          className="input"
                          value=""
                          disabled={busy}
                          aria-label={tr('Mitglied zuordnen')}
                          onChange={(e) => {
                            const wer = stand.zuordenbar.find((z) => z.id === e.target.value);
                            if (wer) {
                              void benennen(
                                tr('{name} bekommt den Vorschlag und bestätigt ihn selbst.', {
                                  name: wer.name,
                                }),
                                { userId: wer.id },
                              );
                            }
                          }}
                        >
                          <option value="">{tr('Das ist …')}</option>
                          {stand.zuordenbar.map((z) => (
                            <option key={z.id} value={z.id}>
                              {z.name}
                            </option>
                          ))}
                        </select>
                        <p className="fil-hint" style={{ margin: 0 }}>
                          {tr(
                            'Hier stehen nur Mitglieder, die das erlaubt haben. Alle anderen kannst du unten ohne Gesichtsdaten markieren.',
                          )}
                        </p>
                      </>
                    )}
                    {stand.privatErlaubt && (
                      <form
                        className="per-zeile"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (privatName.trim()) {
                            void benennen(tr('Gemerkt – nur du siehst das.'), { name: privatName });
                          }
                        }}
                      >
                        <input
                          className="input"
                          value={privatName}
                          maxLength={80}
                          placeholder={tr('Name, nur für dich')}
                          aria-label={tr('Name, nur für dich')}
                          onChange={(e) => setPrivatName(e.target.value)}
                        />
                        <button type="submit" className="btn" disabled={busy || !privatName.trim()}>
                          {tr('Privat merken')}
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </>
            )}
            {stand.funde.length === 0 && stand.markierungen.length === 0 && (
              <p className="fil-hint" style={{ margin: 0 }}>
                {tr('Noch niemand eingetragen.')}
              </p>
            )}
            <ul className="per-liste" aria-label={tr('Zu sehen')}>
              {stand.funde.map((f) => (
                <li key={f.id} data-testid="person-fund">
                  <span className="per-name">
                    {f.userId === ich ? tr('Du') : f.name}
                    <span className="fil-meta">
                      {f.zustand === 'abgelehnt'
                        ? tr('von dir abgelehnt')
                        : f.zustand === 'bestaetigt'
                          ? tr('bestätigt')
                          : f.von
                            ? tr('zugeordnet von {von}, noch nicht bestätigt', { von: f.von })
                            : tr('vermutet')}
                      {f.stelleMs != null &&
                        tr(' · ab {formatDuration}', {
                          formatDuration: formatDuration(f.stelleMs),
                        })}
                      {f.privat && tr(' · nur für dich')}
                    </span>
                  </span>
                  {urteil(f)}
                </li>
              ))}
              {stand.markierungen.map((m) => (
                <li key={m.id} data-testid="person-markierung">
                  <span className="per-name">
                    {m.userId === ich ? tr('Du') : m.name}
                    <span className="fil-meta">{tr('von Hand markiert')}</span>
                  </span>
                  {m.loeschbar && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      aria-label={tr('Markierung {wert} entfernen', {
                        wert: m.userId === ich ? tr('von dir') : m.name,
                      })}
                      onClick={() => void tun(() => personenApi.markierungLoeschen(m.id))}
                    >
                      {tr('Entfernen')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {stand.funde.some((f) => f.beurteilbar) && (
              <p className="fil-hint" style={{ margin: 0 }}>
                {tr(
                  'Deine Antwort verbessert die Suche. „Stimmt“ gibt es nur bei Mitgliedern, die das Zuordnen durch andere erlaubt haben; endgültig bestätigt jede Person sich selbst.',
                )}
              </p>
            )}
            <h3 className="fil-abschnitt">{tr('Jemanden markieren')}</h3>
            <form
              className="per-zeile"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                void tun(() => personenApi.markieren(datei.id, { name })).then(
                  (gut) => gut && setName(''),
                );
              }}
            >
              <input
                className="input"
                value={name}
                maxLength={80}
                placeholder={tr('Name, z. B. Oma Erna')}
                aria-label={tr('Name')}
                onChange={(e) => setName(e.target.value)}
              />
              <button type="submit" className="btn" disabled={busy || !name.trim()}>
                {tr('Markieren')}
              </button>
            </form>
            <PersonenWahl
              label={tr('Mitglied markieren')}
              einzeln
              vorschlaege={[]}
              gewaehlt={[]}
              ausschluss={[...markierte]}
              suchePlatzhalter={tr('Oder ein Mitglied suchen …')}
              onChange={(ids) => {
                if (ids[0]) void tun(() => personenApi.markieren(datei.id, { userId: ids[0] }));
              }}
            />
            <p className="fil-hint">
              {tr(
                'Markierungen sehen alle, die diese Datei öffnen dürfen. Wer markiert ist, kann sich selbst wieder entfernen.',
              )}
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}
