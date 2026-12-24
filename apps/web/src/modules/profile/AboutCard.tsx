import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { clearOfflineData } from '../../lib/db.js';
import { nachUpdateSuchen, neueFassungAnwenden, seiteIstAktuell } from '../../lib/aktualisieren.js';
import { toast, useUi } from '../../state/ui.js';
import { useAppName } from '../instanzen/stand.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { hilfeOeffnen } from '../hilfe/hilfeStore.js';
import { api } from '../../lib/api.js';
import { ladeAppStand, APP_VERSION, REPO_URL, errorMessage } from './helpers.js';

/** Version, source code and the emergency button for the offline cache. */
export function AboutCard() {
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [apiCommit, setApiCommit] = useState<string | null>(null);
  const [appCommit, setAppCommit] = useState<string | null>(null);
  const [veraltet, setVeraltet] = useState(false);
  const appName = useAppName();
  const [sucht, setSucht] = useState(false);
  // Liegt schon etwas bereit, ist der Knopf ein Aktualisieren-Knopf.
  const bereit = useUi((state) => state.swUpdateReady);

  // Zeigt, welcher Stand wirklich laeuft – Frontend und API getrennt, weil sie
  // von verschiedenen Diensten gebaut werden und kurz auseinanderlaufen koennen.
  useEffect(() => {
    let cancelled = false;
    void ladeAppStand().then((stand) => {
      if (!cancelled) setAppCommit(stand);
    });
    // `stand.txt` nennt, was auf dem Server liegt – nicht, was hier läuft.
    void ladeAppStand()
      .then((stand) => (stand === 'dev' ? true : seiteIstAktuell()))
      .then((aktuell) => {
        if (!cancelled) setVeraltet(!aktuell);
      });
    void api
      .health()
      .then((value) => {
        if (!cancelled) setApiCommit(value.version ?? 'unbekannt');
      })
      .catch(() => {
        if (!cancelled) setApiCommit('nicht erreichbar');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Selbst nachsehen, statt auf das Band zu warten.
   *
   * Der Browser prueft von sich aus nur beim Laden der Seite, und eine
   * installierte App laedt praktisch nie neu – sie liegt im App-Umschalter.
   * Wer auf eine bestimmte Aenderung wartet, will einen Knopf.
   */
  async function updateSuchen() {
    if (bereit) {
      bereit();
      return;
    }
    setSucht(true);
    try {
      const stand = await nachUpdateSuchen();
      // Beim Fund setzt `onNeedRefresh` das Band – dann steht der Knopf ab
      // jetzt auf „Jetzt aktualisieren“ und niemand muss zweimal tippen.
      //
      // „Konnte nicht nachsehen“ ist ausdrücklich kein Erfolg: Hier stand
      // vorher „Du hast schon den neuesten Stand“ auch dann, wenn es gar
      // keine Service-Worker-Anmeldung gab und niemand irgendwo nachgesehen
      // hatte.
      if (stand === 'aktuell') toast('Du hast schon den neuesten Stand', 'success');
      // Gefunden und fertig geladen, aber das Band kam nicht (iOS meldet den
      // wartenden Arbeiter nicht immer an workbox-window): Wer hier tippt,
      // will aktualisieren – also gleich anwenden statt auf das Band zu warten.
      if (stand === 'neu' && !useUi.getState().swUpdateReady) {
        toast('Neue Version wird geladen …', 'info');
        neueFassungAnwenden();
      }
      // „Gefunden, aber noch nicht fertig geladen" ist ein eigener Fall: Als
      // Erfolg gemeldet, widerspräche er dem Band, das kurz darauf erscheint.
      if (stand === 'laedt') {
        toast('Eine neue Fassung wird gerade geladen – gleich meldet sie sich oben.', 'info');
      }
      /*
          „Es hat nicht geklappt" deckt beide Fälle ehrlich ab.
          `unmoeglich` heisst entweder „es gab gar nichts nachzusehen" (kein
          Service Worker) oder „gefunden, aber das Laden ist gescheitert"
          (`redundant`). Der frühere Satz „Konnte nicht nachsehen" behauptete
          für den zweiten Fall etwas Falsches: Nachgesehen wurde sehr wohl.
      */
      if (stand === 'unmoeglich') {
        toast('Hat gerade nicht geklappt – lade die Seite neu und versuch es dann.', 'error');
      }
    } catch (error) {
      toast(errorMessage(error, 'Nach Updates suchen ging gerade nicht'), 'error');
    } finally {
      setSucht(false);
    }
  }

  async function clearCache() {
    setBusy(true);
    try {
      await clearOfflineData();
      setConfirmClear(false);
      toast('Offline-Daten gelöscht', 'success');
    } catch (error) {
      toast(errorMessage(error, 'Offline-Daten konnten nicht gelöscht werden'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="prf-about-title">
      <h2 className="prf-block-title" id="prf-about-title">
        Über
      </h2>
      <div className="row row-between">
        <span>
          <strong>{appName}</strong>
          <span className="prf-hint"> · Messenger, Kalender, Umfragen und Mini-Spiele</span>
        </span>
        <span className="badge">Version {APP_VERSION}</span>
      </div>

      <div className="stack" style={{ gap: 2 }}>
        <span className="prf-hint">
          App-Stand: <code>{appCommit ?? '…'}</code>
          {veraltet && ' – hier läuft noch eine ältere Fassung'}
        </span>
        <span className="prf-hint">
          API-Stand: <code>{apiCommit ?? '…'}</code>
        </span>
        <span className="prf-hint">
          Das sind die kurzen Commit-Kennungen. Nach einem Push müssen sie zu dem passen, was hier
          im Chat steht.
        </span>
      </div>

      <button
        type="button"
        className={bereit ? 'btn btn-primary btn-block' : 'btn btn-block'}
        disabled={sucht}
        onClick={() => void updateSuchen()}
      >
        {bereit ? '⬆️ Jetzt aktualisieren' : sucht ? 'Wird gesucht …' : '🔄 Nach Updates suchen'}
      </button>
      <p className="prf-hint">
        {bereit
          ? 'Eine neue Fassung liegt bereit. Die App lädt dabei einmal neu.'
          : 'Die App sieht von allein nach, aber nur alle halbe Stunde. Wer auf etwas Bestimmtes wartet, drückt hier.'}
      </p>

      <button type="button" className="btn btn-block" onClick={() => hilfeOeffnen('neuigkeiten')}>
        ✨ Was ist neu
      </button>

      <a className="btn btn-block" href={REPO_URL} target="_blank" rel="noreferrer noopener">
        ⌨️ Quellcode auf GitHub
      </a>

      <Link className="btn btn-block" to="/profil/lizenzen">
        ⚖️ Verwendete Software
      </Link>
      <p className="prf-hint">
        Diese App steht auf fremder Arbeit – Bibliotheken, Rechenwerke und Modelle von anderen.
        Deren Lizenzen verlangen, dass sie genannt werden. Hier stehen sie.
      </p>

      <button
        type="button"
        className="btn btn-ghost btn-block"
        disabled={busy}
        onClick={() => setConfirmClear(true)}
      >
        🧹 Offline-Daten löschen
      </button>
      <p className="prf-hint">
        Löscht die zwischengespeicherten Chats auf diesem Gerät. Angemeldet bleibst du; alles Nötige
        wird beim nächsten Öffnen wieder geladen.
      </p>

      <ConfirmDialog
        open={confirmClear}
        title="Offline-Daten löschen?"
        description="Noch nicht gesendete Nachrichten in der Warteschlange gehen dabei verloren."
        confirmLabel="Löschen"
        danger
        busy={busy}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void clearCache()}
      />
    </section>
  );
}
