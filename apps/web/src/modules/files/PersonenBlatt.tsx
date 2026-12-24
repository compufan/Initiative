import { useCallback, useEffect, useState } from 'react';
import { formatDuration, type AttachmentDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { PersonenWahl } from '../../components/PersonenWahl.js';
import { errorMessage } from '../profile/helpers.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { GesichterWahl } from './GesichterWahl.js';
import { personenApi, type GesichtWahl, type PersonenHier } from './personen.js';

/**
 * „Personen“ im Betrachter: wer auf diesem Foto oder in diesem Video ist.
 *
 * Markieren von Hand geht immer. Vermutet und bestätigt wird nur, wer für
 * sich zugestimmt hat; „Das bin ich“ sagt jede Person selbst.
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
  const [name, setName] = useState('');
  const [gesichter, setGesichter] = useState<GesichtWahl[] | null>(null);
  const [gesicht, setGesicht] = useState<GesichtWahl | null>(null);
  const [privatName, setPrivatName] = useState('');

  const laden = useCallback(async () => {
    try {
      setStand(await personenApi.hier(datei.id));
      setFehler(null);
    } catch (e) {
      setFehler(errorMessage(e, 'Nicht geladen'));
    }
  }, [datei.id]);

  useEffect(() => {
    setStand(null);
    setGesichter(null);
    setGesicht(null);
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
      toast(errorMessage(e, 'Das hat nicht geklappt'), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function gesichterHolen() {
    setBusy(true);
    try {
      setGesichter((await personenApi.gesichter(datei.id)).gesichter);
    } catch (e) {
      toast(errorMessage(e, 'Gesichter nicht gefunden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function benennen(wer?: string) {
    if (!gesicht) return;
    const gut = await tun(
      () => personenApi.benennen(datei.id, gesicht.kasten, wer),
      wer ? 'Gemerkt – nur du siehst das.' : 'Gemerkt.',
    );
    if (gut) {
      setGesicht(null);
      setGesichter(null);
      setPrivatName('');
    }
  }

  const markierte = new Set(stand?.markierungen.map((m) => m.userId).filter(Boolean) as string[]);

  return (
    <Sheet open={open} onClose={onClose} title="Personen">
      <div className="stack" data-testid="personen-blatt">
        {fehler && (
          <p className="fil-hint" role="alert">
            {fehler}
          </p>
        )}
        {!stand && !fehler && <Spinner label="Wird geladen …" />}
        {stand && (
          <>
            {stand.funde.length === 0 && stand.markierungen.length === 0 && (
              <p className="fil-hint" style={{ margin: 0 }}>
                Noch niemand eingetragen.
              </p>
            )}
            <ul className="per-liste" aria-label="Zu sehen">
              {stand.funde.map((f) => (
                <li key={f.id} data-testid="person-fund">
                  <span className="per-name">
                    {f.userId === ich ? 'Du' : f.name}
                    <span className="fil-meta">
                      {f.zustand === 'bestaetigt' ? 'bestätigt' : 'vermutet'}
                      {f.stelleMs != null && ` · ab ${formatDuration(f.stelleMs)}`}
                      {f.privat && ' · nur für dich'}
                    </span>
                  </span>
                  {f.meins && f.zustand === 'vorschlag' && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => void tun(() => personenApi.entscheiden(f.id, true))}
                    >
                      {f.privat ? 'Stimmt' : 'Das bin ich'}
                    </button>
                  )}
                  {f.meins && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void tun(() => personenApi.entscheiden(f.id, false))}
                    >
                      {f.privat ? 'Stimmt nicht' : 'Das bin ich nicht'}
                    </button>
                  )}
                </li>
              ))}
              {stand.markierungen.map((m) => (
                <li key={m.id} data-testid="person-markierung">
                  <span className="per-name">
                    {m.userId === ich ? 'Du' : m.name}
                    <span className="fil-meta">von Hand markiert</span>
                  </span>
                  {m.loeschbar && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      aria-label={`Markierung ${m.userId === ich ? 'von dir' : m.name} entfernen`}
                      onClick={() => void tun(() => personenApi.markierungLoeschen(m.id))}
                    >
                      Entfernen
                    </button>
                  )}
                </li>
              ))}
            </ul>

            <h3 className="fil-abschnitt">Jemanden markieren</h3>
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
                placeholder="Name, z. B. Oma Erna"
                aria-label="Name"
                onChange={(e) => setName(e.target.value)}
              />
              <button type="submit" className="btn" disabled={busy || !name.trim()}>
                Markieren
              </button>
            </form>
            <PersonenWahl
              label="Mitglied markieren"
              einzeln
              vorschlaege={[]}
              gewaehlt={[]}
              ausschluss={[...markierte]}
              suchePlatzhalter="Oder ein Mitglied suchen …"
              onChange={(ids) => {
                if (ids[0]) void tun(() => personenApi.markieren(datei.id, { userId: ids[0] }));
              }}
            />
            <p className="fil-hint">
              Markierungen sehen alle, die diese Datei öffnen dürfen. Wer markiert ist, kann sich
              selbst wieder entfernen.
            </p>

            {stand.gesichter && datei.kind === 'image' && (
              <>
                <h3 className="fil-abschnitt">Gesicht auswählen</h3>
                {gesichter === null ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-testid="gesichter-zeigen"
                    onClick={() => void gesichterHolen()}
                  >
                    {busy ? 'Einen Moment …' : 'Gesichter in diesem Foto zeigen'}
                  </button>
                ) : (
                  <GesichterWahl
                    gesichter={gesichter}
                    gewaehlt={gesicht}
                    busy={busy}
                    onWahl={setGesicht}
                  />
                )}
                {gesicht && stand.zugestimmt && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void benennen()}
                  >
                    Das bin ich
                  </button>
                )}
                {gesicht && stand.privatErlaubt && (
                  <form
                    className="per-zeile"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (privatName.trim()) void benennen(privatName);
                    }}
                  >
                    <input
                      className="input"
                      value={privatName}
                      maxLength={80}
                      placeholder="Name, nur für dich"
                      aria-label="Name, nur für dich"
                      onChange={(e) => setPrivatName(e.target.value)}
                    />
                    <button type="submit" className="btn" disabled={busy || !privatName.trim()}>
                      Privat merken
                    </button>
                  </form>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
