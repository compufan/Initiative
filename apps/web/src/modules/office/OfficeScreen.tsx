import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { formatBytes } from '@initiative/shared';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { useDialogAnmeldung } from '../../lib/dialogAnmeldung.js';
import { toast, useHideNav } from '../../state/ui.js';
import { officeApi, type OfficeFassung, type OfficeOffen } from './office.js';
import { gebiet, tr } from '../../lib/sprache.js';

/** So lange darf der Editor zum Starten brauchen, dann ein Hinweis. */
const GEDULD_MS = 45_000;
/** So bald nach einer Änderung speichert, wer schreibt. */
const SPEICHERN_MS = 2_500;
/** So lange wartet das Schliessen höchstens auf das letzte Speichern. */
const ABSCHIED_MS = 6_000;

/**
 * Handys öffnen zuerst nur zum Lesen: Ein Handy, das bloss zusieht, darf sich
 * nicht als schreibend anmelden – sonst scheitert das letzte Speichern der
 * anderen (siehe `Oeffnen::nur_lesen` in `modules/office.rs`).
 */
const istHandy = () => /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

/**
 * Eine Word-, Excel- oder PowerPoint-Datei im Editor.
 *
 * Der Editor (Collabora Online) läuft in einem iframe unter einer eigenen
 * Herkunft und kommt nicht an die Anmeldung der App. Er bekommt nur einen
 * Ausweis für diese eine Datei – per Formular, damit der nicht in der Adresse
 * steht.
 */
export default function OfficeScreen() {
  const { id = '' } = useParams();
  const gleich = (useLocation().state as { schreiben?: boolean } | null)?.schreiben === true;
  const [ansehen, setAnsehen] = useState(() => istHandy() && !gleich);
  // Neue Runde: Editor frisch öffnen (nach einem Fehler oder altem Stand).
  const [runde, setRunde] = useState(0);
  return (
    <Sitzung
      key={`${id}:${runde}:${ansehen}`}
      id={id}
      ansehen={ansehen}
      bearbeiten={() => setAnsehen(false)}
      neu={() => setRunde((r) => r + 1)}
    />
  );
}

function Sitzung({
  id,
  ansehen,
  bearbeiten,
  neu,
}: {
  id: string;
  ansehen: boolean;
  bearbeiten: () => void;
  neu: () => void;
}) {
  useHideNav();
  const navigate = useNavigate();
  const [offen, setOffen] = useState<OfficeOffen | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [bereit, setBereit] = useState(false);
  const [menue, setMenue] = useState(false);
  const formular = useRef<HTMLFormElement>(null);
  const rahmen = useRef<HTMLIFrameElement>(null);
  const geaendert = useRef(false);
  const [geht, setGeht] = useState(false);
  const schreibt = offen?.schreiben === true && !ansehen && bereit && !fehler;

  const sagen = useCallback(
    (nachricht: object) => {
      if (!offen) return;
      rahmen.current?.contentWindow?.postMessage(
        JSON.stringify({ SendTime: Date.now(), ...nachricht }),
        offen.herkunft,
      );
    },
    [offen],
  );

  // Zurück (Knopf, Geste, ✕ im Editor): erst speichern, dann gehen.
  const zurueck = useCallback(() => {
    if (schreibt) setGeht(true);
    else navigate(-1);
  }, [schreibt, navigate]);
  useDialogAnmeldung(schreibt && !geht, () => setGeht(true));
  useEffect(() => {
    if (!geht) return undefined;
    // Beendet auch eine angefangene Zelle, damit ihr Inhalt mitkommt.
    sagen({
      MessageId: 'Action_Save',
      Values: { DontTerminateEdit: false, DontSaveIfUnmodified: true, Notify: false },
    });
    const ab = Date.now();
    const uhr = setInterval(() => {
      const her = Date.now() - ab;
      if (her < 500 || (geaendert.current && her < ABSCHIED_MS)) return;
      clearInterval(uhr);
      if (geaendert.current) {
        toast(
          tr('Das letzte Speichern wurde nicht bestätigt. Sieh bitte noch einmal nach.'),
          'error',
        );
      }
      navigate(-1);
    }, 100);
    return () => clearInterval(uhr);
  }, [geht, sagen, navigate]);

  const zurueckRef = useRef(zurueck);
  zurueckRef.current = zurueck;

  useEffect(() => {
    let aus = false;
    officeApi
      .oeffnen(id, gebiet().slice(0, 2), ansehen)
      .then((antwort) => {
        if (!aus) setOffen(antwort);
      })
      .catch((e: unknown) => {
        if (!aus) {
          setFehler(e instanceof ApiError ? e.message : tr('Die Datei lässt sich nicht öffnen.'));
        }
      });
    return () => {
      aus = true;
    };
  }, [id, ansehen]);

  useEffect(() => {
    if (!offen) return undefined;
    formular.current?.submit();
    let speichern: ReturnType<typeof setTimeout> | undefined;
    const uhr = setTimeout(
      () => setFehler(tr('Der Editor meldet sich nicht. Bitte versuche es gleich noch einmal.')),
      GEDULD_MS,
    );
    const hoeren = (ereignis: MessageEvent) => {
      if (ereignis.origin !== offen.herkunft || ereignis.source !== rahmen.current?.contentWindow) {
        return;
      }
      let nachricht: { MessageId?: string; Values?: { Status?: string; Modified?: boolean } };
      try {
        nachricht = JSON.parse(String(ereignis.data)) as typeof nachricht;
      } catch {
        return;
      }
      if (nachricht.MessageId === 'App_LoadingStatus') {
        clearTimeout(uhr);
        if (nachricht.Values?.Status === 'Frame_Ready') {
          sagen({ MessageId: 'Host_PostmessageReady' });
        }
        setBereit(true);
      } else if (nachricht.MessageId === 'Doc_ModifiedStatus') {
        clearTimeout(speichern);
        geaendert.current = nachricht.Values?.Modified === true;
        if (nachricht.Values?.Modified && offen.schreiben && !ansehen) {
          speichern = setTimeout(
            () =>
              sagen({
                MessageId: 'Action_Save',
                Values: { DontTerminateEdit: true, DontSaveIfUnmodified: true, Notify: false },
              }),
            SPEICHERN_MS,
          );
        }
      } else if (nachricht.MessageId === 'UI_Close') {
        zurueckRef.current();
      }
    };
    window.addEventListener('message', hoeren);
    return () => {
      clearTimeout(uhr);
      clearTimeout(speichern);
      window.removeEventListener('message', hoeren);
    };
  }, [offen, sagen, ansehen]);

  return (
    <Screen
      title={offen?.name ?? tr('Office-Datei')}
      subtitle={
        geht
          ? tr('Wird gespeichert …')
          : offen
            ? !offen.schreiben || ansehen
              ? tr('Nur ansehen')
              : istHandy()
                ? tr('Zum Schreiben auf den runden Stift tippen')
                : tr('Wird von selbst gespeichert')
            : undefined
      }
      back={zurueck}
      bare
      eigeneSuche
      actions={
        offen?.schreiben ? (
          <>
            {ansehen && (
              <button type="button" className="btn btn-primary" onClick={bearbeiten}>
                {tr('Bearbeiten')}
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label={tr('Mehr')}
              data-tipp={tr('Mitbearbeiten und frühere Stände')}
              onClick={() => setMenue(true)}
            >
              ⋯
            </button>
          </>
        ) : undefined
      }
    >
      <div className="office-flaeche">
        {fehler ? (
          <div className="office-hinweis">
            <p role="alert">{fehler}</p>
            <button type="button" className="btn btn-primary" onClick={neu}>
              {tr('Noch einmal versuchen')}
            </button>
          </div>
        ) : (
          !bereit && <p className="office-hinweis muted">{tr('Der Editor startet …')}</p>
        )}
        {offen && !fehler && (
          <>
            <form
              ref={formular}
              action={offen.adresse}
              method="post"
              target={`office-${id}`}
              encType="multipart/form-data"
              hidden
            >
              <input name="access_token" type="hidden" value={offen.ausweis} readOnly />
              <input name="access_token_ttl" type="hidden" value={offen.gueltigBis} readOnly />
            </form>
            <iframe
              ref={rahmen}
              name={`office-${id}`}
              className="office-rahmen"
              title={offen.name ?? tr('Office-Datei')}
              allow="clipboard-read *; clipboard-write *; fullscreen *"
              referrerPolicy="no-referrer"
            />
          </>
        )}
      </div>
      {menue && offen && (
        <Menue
          id={id}
          offen={offen}
          onMitbearbeiten={(an) => setOffen({ ...offen, mitbearbeiten: an })}
          onNeu={neu}
          onClose={() => setMenue(false)}
        />
      )}
    </Screen>
  );
}

function Menue({
  id,
  offen,
  onMitbearbeiten,
  onNeu,
  onClose,
}: {
  id: string;
  offen: OfficeOffen;
  onMitbearbeiten: (an: boolean) => void;
  onNeu: () => void;
  onClose: () => void;
}) {
  const [liste, setListe] = useState<OfficeFassung[] | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  const laden = useCallback(() => {
    officeApi
      .fassungen(id)
      .then(setListe)
      .catch(() => setListe([]));
  }, [id]);
  useEffect(laden, [laden]);

  async function tun(was: () => Promise<void>, danach: () => void): Promise<void> {
    if (laeuft) return;
    setLaeuft(true);
    try {
      await was();
      danach();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : tr('Das hat nicht geklappt.'), 'error');
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={offen.name ?? tr('Office-Datei')}>
      <div className="stack">
        {offen.besitzer && (
          <label className="row" style={{ gap: 'var(--space-3)' }}>
            <input
              type="checkbox"
              checked={offen.mitbearbeiten}
              disabled={laeuft}
              onChange={(e) => {
                const an = e.target.checked;
                void tun(
                  () => officeApi.mitbearbeiten(id, an),
                  () => onMitbearbeiten(an),
                );
              }}
            />
            <span>
              {tr('Andere dürfen mitbearbeiten')}
              <br />
              <span className="muted">
                {tr('Gilt für alle, die die Datei sehen. Sonst können sie nur lesen.')}
              </span>
            </span>
          </label>
        )}
        <h3 style={{ margin: 0 }}>{tr('Frühere Stände')}</h3>
        {liste === null ? (
          <p className="muted">{tr('Wird geladen …')}</p>
        ) : liste.length === 0 ? (
          <p className="muted">{tr('Noch keine – sie entstehen beim Bearbeiten.')}</p>
        ) : (
          liste.map((f) => (
            <div key={f.id} className="row row-between">
              <span>
                {new Date(f.standAt).toLocaleString(gebiet(), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
                <br />
                <span className="muted">
                  {f.person ? `${f.person} · ` : ''}
                  {formatBytes(f.size)}
                </span>
              </span>
              <button
                type="button"
                className="btn"
                disabled={laeuft}
                onClick={() =>
                  void tun(
                    () => officeApi.zurueckholen(id, f.id),
                    () => {
                      toast(
                        tr('Zurückgeholt. Der bisherige Stand bleibt in der Liste.'),
                        'success',
                      );
                      onNeu();
                    },
                  )
                }
              >
                {tr('Zurückholen')}
              </button>
            </div>
          ))
        )}
      </div>
    </Sheet>
  );
}
