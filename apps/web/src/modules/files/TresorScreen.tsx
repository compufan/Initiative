import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatBytes, type CollectionItemDto } from '@initiative/shared';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { kontoschluessel } from '../../lib/e2e/konto.js';
import {
  autoSperre,
  autoSperreVerdrahten,
  einrichten,
  jetztSperren,
  mitKontoOeffnen,
  mitPasskeyOeffnen,
  mitPasswortOeffnen,
  mitWiederherstellungOeffnen,
  tresorLaden,
  tresorOffen,
  type TresorStand,
} from '../../lib/e2e/tresor.js';
import { abonnieren } from '../../lib/e2e/tresorSpeicher.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { NeuInSammlung } from './NeuInSammlung.js';
import { NotizSheet } from './NotizSheet.js';
import { istNotiz, notizInfo, dauerText } from './notiz.js';
import { useFiles } from './state.js';
import { TresorSchlossSheet } from './TresorSchlossSheet.js';
import { UploadToCollectionSheet } from './UploadToCollectionSheet.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

export const TRESOR_HINWEIS = tr(
  'Alles im Tresor wird auf deinem Gerät verschlüsselt, bevor es hochgeht – auch Name und Vorschaubild. Niemand sonst sieht ihn, auch die Verwaltung nicht; teilen, weiterleiten oder durchsuchen lässt er sich nicht. Rechtswidrige Inhalte sind verboten: Erhält die Verwaltung einen begründeten Hinweis, kann sie deinen Tresor sperren oder löschen – hineinsehen kann sie dabei nicht.',
);

const SYMBOL: Record<string, string> = { image: '🖼️', video: '🎬', audio: '🎙️', file: '📄' };

/** „Tresor“ – die immer verschlüsselte, nur eigene Sammlung (Migration 0116). */
export function TresorScreen() {
  const [stand, setStand] = useState<TresorStand | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [offen, setOffen] = useState(tresorOffen());
  const [hochladen, setHochladen] = useState(false);
  const [schloss, setSchloss] = useState(false);
  const items = useFiles((s) => (stand ? s.items[stand.collectionId] : undefined));
  const loadItems = useFiles((s) => s.loadItems);

  const neuLaden = useCallback(async () => {
    try {
      const s = await tresorLaden();
      setStand(s);
      autoSperre.minutenSetzen(s.autoSperreMin);
      if (s.eingerichtet && !s.schloss && !s.gesperrt && !tresorOffen()) {
        await mitKontoOeffnen(s).catch((e: unknown) =>
          setFehler(e instanceof Error ? e.message : tr('Öffnen fehlgeschlagen')),
        );
      }
      return s;
    } catch (e) {
      setFehler(e instanceof Error ? e.message : tr('Laden fehlgeschlagen'));
      return null;
    }
  }, []);

  useEffect(() => {
    autoSperreVerdrahten();
    void neuLaden();
    return abonnieren(() => setOffen(tresorOffen()));
  }, [neuLaden]);

  // Offen: Inhalt laden. Gesperrt: Inhalt aus dem Speicher werfen.
  useEffect(() => {
    if (!stand) return;
    if (offen && !stand.gesperrt) void loadItems(stand.collectionId, true);
    if (!offen) useFiles.getState().setItems(stand.collectionId, []);
  }, [offen, stand, loadItems]);

  const titel = tr('Tresor');
  if (!stand) {
    return (
      <Screen title={titel} back="/dateien">
        {fehler ? (
          <p className="fil-hint fil-hint-warn">{fehler}</p>
        ) : (
          <Spinner label={tr('Tresor wird geladen …')} />
        )}
      </Screen>
    );
  }

  return (
    <Screen
      title={titel}
      subtitle={tr('Nur für dich – immer verschlüsselt')}
      back="/dateien"
      actions={
        offen && !stand.gesperrt ? (
          <>
            <NeuInSammlung collectionId={stand.collectionId} verschluesselt />
            <button
              type="button"
              className="icon-btn"
              aria-label={tr('Dateien hinzufügen')}
              data-tipp={tr('Dateien hinzufügen')}
              onClick={() => setHochladen(true)}
            >
              ⬆️
            </button>
          </>
        ) : undefined
      }
    >
      {stand.gesperrt && (
        <section className="card stack" role="alert">
          <strong>{tr('Von der Verwaltung gesperrt')}</strong>
          <p>
            {tr('Seit {seit}. Grund: {grund}', {
              seit: new Date(stand.gesperrt.seit).toLocaleString(gebiet()),
              grund: stand.gesperrt.grund,
            })}
          </p>
          <p className="fil-hint">
            {tr('Öffnen, Hoch- und Herunterladen gehen gerade nicht. Hineinsehen kann niemand.')}
          </p>
        </section>
      )}
      {!stand.gesperrt && !stand.eingerichtet && (
        <Einrichten stand={stand} onFertig={(s) => setStand(s)} />
      )}
      {!stand.gesperrt && stand.eingerichtet && !offen && stand.schloss && (
        <Entsperren stand={stand} />
      )}
      {!stand.gesperrt && stand.eingerichtet && !offen && !stand.schloss && fehler && (
        <p className="fil-hint fil-hint-warn" role="alert">
          {fehler}
        </p>
      )}
      {!stand.gesperrt && stand.eingerichtet && offen && (
        <div className="stack">
          <div className="fil-toolbar">
            <span className="fil-badge">{tr('🔐 Offen')}</span>
            <span className="fil-meta" data-testid="tresor-belegt">
              {stand.hoechstensBytes
                ? tr('{formatBytes} von {formatBytes2} belegt', {
                    formatBytes: formatBytes(stand.belegtBytes),
                    formatBytes2: formatBytes(stand.hoechstensBytes),
                  })
                : tr('{formatBytes} belegt', { formatBytes: formatBytes(stand.belegtBytes) })}
            </span>
            {stand.schloss && (
              <button type="button" className="btn btn-sm" onClick={() => jetztSperren()}>
                {tr('Jetzt sperren')}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setSchloss(true)}>
              {tr('Schloss und Einstellungen')}
            </button>
          </div>
          {!stand.schloss && (
            <p className="fil-hint">
              {tr(
                'Ohne eigenes Schloss öffnet sich der Tresor mit deinem Konto. Unter „Schloss und Einstellungen“ kannst du ein Tresor-Passwort oder einen Passkey setzen.',
              )}
            </p>
          )}
          {stand.wiederherstellungVeraltet && (
            <p className="fil-hint fil-hint-warn">
              {tr(
                'Dein Wiederherstellungsschlüssel wurde erneuert – hinterlege ihn unter „Schloss und Einstellungen“ neu, sonst holt er den Tresor nicht zurück.',
              )}
            </p>
          )}
          <TresorInhalt
            collectionId={stand.collectionId}
            items={items}
            onGeaendert={() => void neuLaden()}
          />
        </div>
      )}
      <p className="fil-hint">{TRESOR_HINWEIS}</p>
      {offen && (
        <UploadToCollectionSheet
          open={hochladen}
          onClose={() => {
            setHochladen(false);
            void neuLaden();
          }}
          collectionId={stand.collectionId}
        />
      )}
      {schloss && offen && (
        <TresorSchlossSheet stand={stand} onStand={setStand} onClose={() => setSchloss(false)} />
      )}
    </Screen>
  );
}

function Einrichten({
  stand,
  onFertig,
}: {
  stand: TresorStand;
  onFertig: (s: TresorStand) => void;
}) {
  const [mitPasswort, setMitPasswort] = useState(true);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [zurueck, setZurueck] = useState(true);
  const [wh, setWh] = useState('');
  const [busy, setBusy] = useState(false);
  const [ohneKonto, setOhneKonto] = useState(false);

  useEffect(() => {
    void kontoschluessel().then((k) => setOhneKonto(!k));
  }, []);

  const passt = !mitPasswort || (pw.length >= 8 && pw === pw2 && (!zurueck || wh.trim() !== ''));

  async function los() {
    setBusy(true);
    try {
      const s = await einrichten(
        stand,
        mitPasswort ? { passwort: pw, ...(zurueck ? { wiederherstellung: wh } : {}) } : {},
      );
      toast(tr('Dein Tresor ist eingerichtet.'), 'success');
      onFertig(s);
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Einrichten fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (ohneKonto) {
    return (
      <section className="card stack">
        <strong>{tr('Zuerst die Verschlüsselung')}</strong>
        <p>
          {trx(
            'Der Tresor ist immer Ende-zu-Ende-verschlüsselt. Richte dafür zuerst unter <a>Einstellungen → Verschlüsselung</a> deine Schlüssel ein.',
            { a: (x) => <Link to="/profil/einstellungen#verschluesselung">{x}</Link> },
          )}
        </p>
      </section>
    );
  }

  return (
    <section className="card stack" aria-labelledby="tresor-einrichten">
      <h2 id="tresor-einrichten">{tr('Tresor einrichten')}</h2>
      <label className="row">
        <input type="radio" checked={mitPasswort} onChange={() => setMitPasswort(true)} />{' '}
        {tr('Mit eigenem Tresor-Passwort (zusätzlich zur Anmeldung)')}
      </label>
      <label className="row">
        <input type="radio" checked={!mitPasswort} onChange={() => setMitPasswort(false)} />{' '}
        {tr('Ohne eigenes Passwort – öffnet sich mit deinem Konto')}
      </label>
      {mitPasswort && (
        <>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder={tr('Tresor-Passwort (mindestens 8 Zeichen)')}
            aria-label={tr('Tresor-Passwort')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder={tr('Passwort wiederholen')}
            aria-label={tr('Tresor-Passwort wiederholen')}
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={zurueck}
              onChange={(e) => setZurueck(e.target.checked)}
            />{' '}
            {tr('Mit dem Wiederherstellungsschlüssel zurückholbar')}
          </label>
          {zurueck ? (
            <input
              className="input"
              placeholder={tr('Dein Wiederherstellungsschlüssel (XXXX-XXXX-…)')}
              aria-label={tr('Wiederherstellungsschlüssel')}
              autoComplete="off"
              value={wh}
              onChange={(e) => setWh(e.target.value)}
            />
          ) : (
            <p className="fil-hint fil-hint-warn" role="alert">
              {tr(
                'Ohne Wiederherstellungsschlüssel gilt: Wer das Tresor-Passwort vergisst (und keinen Passkey hat), verliert alles im Tresor. Niemand kann es zurückholen.',
              )}
            </p>
          )}
        </>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!passt || busy}
        onClick={() => void los()}
      >
        {busy ? tr('Wird eingerichtet …') : tr('Tresor einrichten')}
      </button>
    </section>
  );
}

function Entsperren({ stand }: { stand: TresorStand }) {
  const [pw, setPw] = useState('');
  const [wh, setWh] = useState('');
  const [mitWh, setMitWh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [meldung, setMeldung] = useState<string | null>(null);

  async function versuchen(f: () => Promise<void>) {
    setBusy(true);
    setMeldung(null);
    try {
      await f();
      setPw('');
      setWh('');
    } catch (e) {
      setMeldung(e instanceof Error ? e.message : tr('Öffnen fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="tresor-entsperren">
      <h2 id="tresor-entsperren">{tr('🔒 Tresor gesperrt')}</h2>
      {stand.passwort && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void versuchen(() => mitPasswortOeffnen(pw));
          }}
        >
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            placeholder={tr('Tresor-Passwort')}
            aria-label={tr('Tresor-Passwort')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!pw || busy}>
            {busy ? tr('Öffnet …') : tr('Entsperren')}
          </button>
        </form>
      )}
      {stand.passkeys.map((p) => (
        <button
          key={p.id}
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void versuchen(() => mitPasskeyOeffnen(p.credentialId))}
        >
          {tr('🔑 Mit Passkey „{name}“ öffnen', { name: p.name })}
        </button>
      ))}
      {stand.wiederherstellung && !mitWh && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMitWh(true)}>
          {tr('Passwort vergessen? Mit dem Wiederherstellungsschlüssel öffnen')}
        </button>
      )}
      {mitWh && (
        <div className="stack">
          <input
            className="input"
            placeholder={tr('Wiederherstellungsschlüssel')}
            aria-label={tr('Wiederherstellungsschlüssel')}
            autoComplete="off"
            value={wh}
            onChange={(e) => setWh(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={!wh.trim() || busy}
            onClick={() => void versuchen(() => mitWiederherstellungOeffnen(wh))}
          >
            {tr('Öffnen')}
          </button>
          <p className="fil-hint">
            {tr('Danach kannst du unter „Schloss und Einstellungen“ ein neues Passwort setzen.')}
          </p>
        </div>
      )}
      {meldung && (
        <p className="fil-hint fil-hint-warn" role="alert">
          {meldung}
        </p>
      )}
      <p className="fil-hint">
        {tr(
          'Geöffnet bleibt der Tresor nur in dieser Sitzung und sperrt sich nach {autoSperreMin} Minuten ohne Bedienung oder wenn die App in den Hintergrund geht.',
          { autoSperreMin: stand.autoSperreMin },
        )}
      </p>
    </section>
  );
}

function TresorInhalt({
  collectionId,
  items,
  onGeaendert,
}: {
  collectionId: string;
  items: CollectionItemDto[] | undefined;
  onGeaendert: () => void;
}) {
  const [offen, setOffen] = useState<CollectionItemDto | null>(null);
  const [weg, setWeg] = useState<CollectionItemDto | null>(null);
  const [busy, setBusy] = useState(false);

  if (!items) return <Spinner label={tr('Inhalt wird entschlüsselt …')} />;
  if (items.length === 0) {
    return (
      <EmptyState
        emoji="🔐"
        title={tr('Noch nichts im Tresor')}
        description={tr(
          'Lade Dateien hoch oder leg eine Notiz, Sprachnotiz, ein Foto oder Video direkt hier an.',
        )}
      />
    );
  }

  async function entfernen(item: CollectionItemDto) {
    setBusy(true);
    try {
      await api.collections.removeItem(collectionId, item.id);
      await useFiles.getState().loadItems(collectionId, true);
      onGeaendert();
      toast(tr('Aus dem Tresor gelöscht.'), 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Löschen fehlgeschlagen'), 'error');
    } finally {
      setBusy(false);
      setWeg(null);
      setOffen(null);
    }
  }

  return (
    <>
      <ul className="fil-grid" aria-label={tr('Inhalt des Tresors')}>
        {items.map((item) => {
          const a = item.attachment;
          const notiz = istNotiz(item) ? notizInfo(item) : null;
          const bild =
            a.previewDataUrl ?? (a.kind === 'image' && a.url.startsWith('blob:') ? a.url : null);
          return (
            <li key={item.id} className="fil-tile">
              <button type="button" className="fil-tile-open" onClick={() => setOffen(item)}>
                {bild ? (
                  <img className="fil-thumb is-da" src={bild} alt="" />
                ) : (
                  <span className="fil-thumb fil-thumb-icon" aria-hidden="true">
                    {notiz && a.kind !== 'audio' ? '📝' : (SYMBOL[a.kind] ?? '📄')}
                  </span>
                )}
                <span className="fil-tile-name truncate">
                  {notiz?.titel ?? a.fileName ?? tr('Datei')}
                </span>
                <span className="fil-meta">
                  {notiz?.dauerMs != null ? `▶ ${dauerText(notiz.dauerMs)}` : formatBytes(a.size)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {offen && istNotiz(offen) && (
        <NotizSheet
          collectionId={collectionId}
          eintrag={offen}
          verschluesselt
          onClose={() => setOffen(null)}
        />
      )}
      {offen && !istNotiz(offen) && (
        <Sheet
          open
          onClose={() => setOffen(null)}
          title={offen.attachment.fileName ?? tr('Datei')}
          actions={
            <>
              <a
                className="btn"
                href={offen.attachment.url}
                download={offen.attachment.fileName ?? 'datei'}
              >
                {tr('Herunterladen')}
              </a>
              <button type="button" className="btn btn-danger" onClick={() => setWeg(offen)}>
                {tr('Löschen')}
              </button>
            </>
          }
        >
          {offen.attachment.kind === 'image' && (
            <img
              className="fil-tresor-bild"
              src={offen.attachment.url}
              alt={offen.attachment.fileName ?? ''}
            />
          )}
          {offen.attachment.kind === 'video' && (
            <video className="fil-tresor-bild" src={offen.attachment.url} controls playsInline />
          )}
          {offen.attachment.kind === 'file' && (
            <p className="fil-hint">{formatBytes(offen.attachment.size)}</p>
          )}
        </Sheet>
      )}
      <ConfirmDialog
        open={weg != null}
        title={tr('Endgültig löschen?')}
        description={tr('Die Datei liegt nur im Tresor – nach dem Löschen ist sie weg.')}
        confirmLabel={tr('Löschen')}
        danger
        busy={busy}
        onCancel={() => setWeg(null)}
        onConfirm={() => weg && void entfernen(weg)}
      />
    </>
  );
}
