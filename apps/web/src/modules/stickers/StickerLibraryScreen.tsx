import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { LIMITS, type StickerDto, type StickerPackDto } from '@initiative/shared';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { herunterladen } from '../../lib/herunterladen.js';
import { uploadBlob } from '../../lib/upload.js';
import { errorMessage, stickerBytes, stickerFileName, stickerSrc } from './helpers.js';
import { StickerStudio } from '../werkstaetten.js';
import { TonWaehlen } from '../media/TonWaehlen.js';
import type { TonErgebnis } from '../media/TonWerkstatt.js';
import { formatClock, timestampName } from '../media/helpers.js';
import { tr } from '../../lib/sprache.js';

type Tab = 'mine' | 'discover';

interface PromptState {
  title: string;
  label: string;
  value: string;
  confirmLabel: string;
  onSubmit: (value: string) => void;
}

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}

function PackGrid({
  stickers,
  onPick,
}: {
  stickers: StickerDto[];
  onPick?: (sticker: StickerDto) => void;
}) {
  if (stickers.length === 0) {
    return <p className="stk-hint">{tr('Dieses Paket hat noch keine Sticker.')}</p>;
  }
  return (
    <div className="stk-grid">
      {stickers.map((sticker) => (
        <button
          key={sticker.id}
          type="button"
          className="stk-cell"
          onClick={() => onPick?.(sticker)}
          aria-label={onPick ? tr('Sticker öffnen') : tr('Sticker')}
          disabled={!onPick}
        >
          <img src={stickerSrc(sticker.url)} alt="" loading="lazy" decoding="async" />
          {sticker.tonUrl && (
            /* Nur das Abzeichen: Gehoert wird beim Antippen im Gespraech. Ein
               Vorhoeren in der Tastatur hiesse, dass ein Wischen durch sechzig
               Kacheln sechzig Toene anstoesst. */
            <span className="stk-kachel-ton" aria-hidden="true">
              🔊
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function PackHeader({ pack, actions }: { pack: StickerPackDto; actions?: ReactNode }) {
  return (
    <div className="row row-between">
      <div style={{ minWidth: 0 }}>
        <strong className="truncate">{pack.name}</strong>
        <div className="muted" style={{ fontSize: '0.8rem' }}>
          {pack.isPublic
            ? tr('{stickerCount} Sticker · öffentlich', { stickerCount: pack.stickerCount })
            : tr('{stickerCount} Sticker · privat', { stickerCount: pack.stickerCount })}
        </div>
      </div>
      {actions}
    </div>
  );
}

/** `/sticker` – own packs, installed packs and the public directory. */
export function StickerLibraryScreen() {
  const myId = useMyId();
  const [tab, setTab] = useState<Tab>('mine');
  const [packs, setPacks] = useState<StickerPackDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [discovered, setDiscovered] = useState<StickerPackDto[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [stickerAction, setStickerAction] = useState<{
    pack: StickerPackDto;
    sticker: StickerDto;
  } | null>(null);
  const [promptValue, setPromptValue] = useState('');
  /**
   * Die Bytes des gerade offenen Stickers – schon geholt, bevor jemand tippt.
   *
   * Auf dem iPhone laeuft das Speichern in der installierten App ueber das
   * Teilen-Blatt, und das verlangt eine frische Nutzerhandlung. Erst auf
   * Knopfdruck zu laden und danach zu teilen verbraucht sie unterwegs.
   */
  const [stickerDaten, setStickerDaten] = useState<Blob | null>(null);
  /**
   * Ob im Sticker-Blatt gerade ein Ton ausgesucht wird.
   *
   * Der Ton laesst sich seit jeher beim Anlegen anhaengen, und der Server
   * kennt auch beide Wege zum Nachruesten (`PUT`/`DELETE .../ton`). Gerufen
   * hat sie bisher niemand: Wer den Ton beim Speichern uebersehen hatte,
   * musste den Sticker loeschen und neu bauen.
   */
  const [tonOffen, setTonOffen] = useState(false);

  const offenerSticker = stickerAction?.sticker.url;
  useEffect(() => {
    setStickerDaten(null);
    // Ein anderer Sticker ist ein anderer Ton: Bliebe die Auswahl offen,
    // landete die naechste Aufnahme am falschen Bild.
    setTonOffen(false);
    if (!offenerSticker) return undefined;
    let weg = false;
    stickerBytes(offenerSticker)
      .then((blob) => {
        if (!weg) setStickerDaten(blob);
      })
      .catch(() => {
        // Kein Toast: Das Blatt zeigt es am gesperrten Knopf, und ein
        // Fehlerbanner fuer etwas, das man vielleicht gar nicht wollte, ist
        // Laerm.
      });
    return () => {
      weg = true;
    };
  }, [offenerSticker]);

  async function aufsGeraet() {
    if (!stickerDaten) return;
    try {
      const weg = await herunterladen(stickerDaten, stickerFileName(stickerDaten.type));
      if (weg === 'geladen') toast(tr('Sticker gespeichert.'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
    }
  }

  const load = useCallback(async () => {
    try {
      const { items } = await api.stickers.packs();
      setPacks(items);
    } catch (error) {
      toast(errorMessage(error, tr('Pakete konnten nicht geladen werden')), 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab !== 'discover') return undefined;
    const term = query.trim();
    setDiscovering(true);
    // Eine ältere, langsamere Antwort darf die zum neuen Begriff nicht überschreiben.
    let aktiv = true;
    const timer = window.setTimeout(async () => {
      try {
        const { items } = await api.stickers.discover(term.length > 0 ? term : undefined);
        if (aktiv) setDiscovered(items);
      } catch (error) {
        if (aktiv) {
          toast(
            errorMessage(error, tr('Öffentliche Pakete konnten nicht geladen werden')),
            'error',
          );
        }
      } finally {
        if (aktiv) setDiscovering(false);
      }
    }, 300);
    return () => {
      aktiv = false;
      window.clearTimeout(timer);
    };
  }, [tab, query]);

  function replacePack(pack: StickerPackDto) {
    setPacks((current) => {
      const index = current.findIndex((item) => item.id === pack.id);
      if (index < 0) return [...current, pack];
      const next = current.slice();
      next[index] = pack;
      return next;
    });
    setDiscovered((current) =>
      current.map((item) => (item.id === pack.id ? { ...pack, stickers: item.stickers } : item)),
    );
  }

  function openPrompt(state: PromptState) {
    setPromptValue(state.value);
    setPrompt(state);
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast(errorMessage(error, fallback), 'error');
    } finally {
      setBusy(false);
    }
  }

  const own = packs.filter((pack) => pack.ownerId === myId);
  const installed = packs.filter((pack) => pack.ownerId !== myId);

  function createPack() {
    openPrompt({
      title: tr('Neues Paket'),
      label: tr('Name'),
      value: '',
      confirmLabel: tr('Anlegen'),
      onSubmit: (value) => {
        const name = value.trim();
        if (name.length === 0) return;
        setPrompt(null);
        void run(async () => {
          const pack = await api.stickers.createPack({ name });
          replacePack(pack);
          toast(tr('Paket angelegt'), 'success');
        }, tr('Paket konnte nicht angelegt werden'));
      },
    });
  }

  function renamePack(pack: StickerPackDto) {
    openPrompt({
      title: tr('Paket umbenennen'),
      label: tr('Name'),
      value: pack.name,
      confirmLabel: tr('Speichern'),
      onSubmit: (value) => {
        const name = value.trim();
        if (name.length === 0) return;
        setPrompt(null);
        void run(async () => {
          replacePack(await api.stickers.updatePack(pack.id, { name }));
        }, tr('Paket konnte nicht umbenannt werden'));
      },
    });
  }

  function togglePublic(pack: StickerPackDto) {
    void run(async () => {
      replacePack(await api.stickers.updatePack(pack.id, { isPublic: !pack.isPublic }));
      toast(
        pack.isPublic ? tr('Paket ist wieder privat') : tr('Paket ist jetzt öffentlich'),
        'success',
      );
    }, tr('Sichtbarkeit konnte nicht geändert werden'));
  }

  function deletePack(pack: StickerPackDto) {
    setConfirm({
      title: tr('Paket löschen'),
      description: tr(
        '„{name}“ und alle enthaltenen Sticker werden gelöscht. Das lässt sich nicht rückgängig machen.',
        { name: pack.name },
      ),
      confirmLabel: tr('Löschen'),
      onConfirm: () => {
        setConfirm(null);
        void run(async () => {
          await api.stickers.deletePack(pack.id);
          setPacks((current) => current.filter((item) => item.id !== pack.id));
          setDiscovered((current) => current.filter((item) => item.id !== pack.id));
          toast(tr('Paket gelöscht'), 'success');
        }, tr('Paket konnte nicht gelöscht werden'));
      },
    });
  }

  function setCover(pack: StickerPackDto, sticker: StickerDto) {
    setStickerAction(null);
    void run(async () => {
      replacePack(await api.stickers.updatePack(pack.id, { coverStickerId: sticker.id }));
      toast(tr('Cover gesetzt'), 'success');
    }, tr('Cover konnte nicht gesetzt werden'));
  }

  /*
   * Ton nachruesten – erst hochladen, dann anhaengen.
   *
   * Dieselbe Reihenfolge wie beim Anlegen in `SavePackSheet`: Bricht der
   * Upload ab, liegt ein Anhang ohne Sticker herum, und das ist der harmlose
   * Fall. Andersherum stuende am Sticker ein Ton, der nie ankam.
   */
  function tonSetzen(pack: StickerPackDto, sticker: StickerDto, ergebnis: TonErgebnis) {
    /*
     * Die Werkstatt bleibt offen, bis der Ton wirklich oben ist.
     *
     * Sie hält Aufnahme, Schnitt, Klangprofil und fünf Regler – und zwar
     * NUR sie. Wird sie vor dem Hochladen ausgebaut, ist bei einem Fehler
     * im Zug alles davon weg, und es bleibt ein Fehlerbanner über einem
     * leeren Blatt. `SavePackSheet` macht es aus demselben Grund
     * andersherum: Dort liegt das Ergebnis im Zustand des Blattes.
     */
    void run(async () => {
      const anhang = await uploadBlob({
        kind: 'audio',
        mime: ergebnis.mime,
        fileName: timestampName('stickerton', ergebnis.mime),
        blob: ergebnis.blob,
        durationMs: ergebnis.dauerMs,
      });
      const neu = await api.stickers.setzeTon(pack.id, sticker.id, {
        attachmentId: anhang.id,
        dauerMs: ergebnis.dauerMs,
      });
      replacePack(neu);
      // Das offene Blatt haelt eine Kopie des Stickers. Ohne diese Zeile
      // stuende dort weiter „Ton hinzufuegen“, obwohl gerade einer dran ist.
      setStickerAction({
        pack: neu,
        sticker: neu.stickers.find((eintrag) => eintrag.id === sticker.id) ?? sticker,
      });
      setTonOffen(false);
      toast(tr('Ton gespeichert'), 'success');
    }, tr('Der Ton konnte nicht gespeichert werden'));
  }

  function tonEntfernen(pack: StickerPackDto, sticker: StickerDto) {
    void run(async () => {
      const neu = await api.stickers.entferneTon(pack.id, sticker.id);
      replacePack(neu);
      setStickerAction({
        pack: neu,
        sticker: neu.stickers.find((eintrag) => eintrag.id === sticker.id) ?? sticker,
      });
      toast(tr('Ton entfernt'), 'info');
    }, tr('Der Ton konnte nicht entfernt werden'));
  }

  function deleteSticker(pack: StickerPackDto, sticker: StickerDto) {
    setStickerAction(null);
    setConfirm({
      title: tr('Sticker löschen'),
      description: tr(
        'Der Sticker verschwindet aus dem Paket. Bereits gesendete Nachrichten bleiben leer.',
      ),
      confirmLabel: tr('Löschen'),
      onConfirm: () => {
        setConfirm(null);
        void run(async () => {
          await api.stickers.removeSticker(pack.id, sticker.id);
          const stickers = pack.stickers.filter((item) => item.id !== sticker.id);
          replacePack({
            ...pack,
            stickers,
            stickerCount: stickers.length,
            coverUrl: pack.coverUrl === sticker.url ? (stickers[0]?.url ?? null) : pack.coverUrl,
          });
          toast(tr('Sticker gelöscht'), 'success');
        }, tr('Sticker konnte nicht gelöscht werden'));
      },
    });
  }

  function install(pack: StickerPackDto) {
    void run(async () => {
      const updated = await api.stickers.install(pack.id);
      replacePack(updated);
      toast(tr('Paket installiert'), 'success');
    }, tr('Paket konnte nicht installiert werden'));
  }

  function uninstall(pack: StickerPackDto) {
    void run(async () => {
      await api.stickers.uninstall(pack.id);
      setPacks((current) => current.filter((item) => item.id !== pack.id));
      setDiscovered((current) =>
        current.map((item) => (item.id === pack.id ? { ...item, installed: false } : item)),
      );
      toast(tr('Paket entfernt'), 'info');
    }, tr('Paket konnte nicht entfernt werden'));
  }

  return (
    <Screen
      title={tr('Sticker')}
      back="/chats"
      actions={
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Sticker erstellen')}
          data-tipp={tr('Sticker erstellen')}
          onClick={() => setStudioOpen(true)}
        >
          ✏️
        </button>
      }
    >
      <div className="stk-tabs-inline" role="tablist" aria-label={tr('Sticker-Bereiche')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mine'}
          className={`stk-tab-inline ${tab === 'mine' ? 'is-active' : ''}`}
          onClick={() => setTab('mine')}
        >
          {tr('Meine Pakete')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'discover'}
          className={`stk-tab-inline ${tab === 'discover' ? 'is-active' : ''}`}
          onClick={() => setTab('discover')}
        >
          {tr('Entdecken')}
        </button>
      </div>
      {tab === 'mine' && (
        <>
          <div className="stk-btn-row">
            <button type="button" className="btn btn-primary" onClick={() => setStudioOpen(true)}>
              {tr('✏️ Sticker erstellen')}
            </button>
            <button type="button" className="btn" onClick={createPack} disabled={busy}>
              {tr('＋ Neues Paket')}
            </button>
          </div>
          {loading && <Spinner label={tr('Pakete werden geladen …')} />}
          {!loading && own.length === 0 && installed.length === 0 && (
            <EmptyState
              emoji="🌟"
              title={tr('Noch keine Pakete')}
              description={tr(
                'Erstelle deinen ersten Sticker – daraus entsteht automatisch ein Paket.',
              )}
            />
          )}
          {own.map((pack) => (
            <section className="card stack" key={pack.id}>
              <PackHeader pack={pack} />
              <PackGrid
                stickers={pack.stickers}
                onPick={(sticker) => setStickerAction({ pack, sticker })}
              />
              <div className="stk-btn-row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => renamePack(pack)}
                  disabled={busy}
                >
                  {tr('Umbenennen')}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${pack.isPublic ? 'stk-chip-active' : ''}`}
                  onClick={() => togglePublic(pack)}
                  disabled={busy}
                >
                  {pack.isPublic ? tr('Öffentlich') : tr('Privat')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => deletePack(pack)}
                  disabled={busy}
                >
                  {tr('Löschen')}
                </button>
              </div>
              {pack.stickerCount >= LIMITS.stickersPerPackMax && (
                <p className="stk-hint">
                  {tr('Dieses Paket ist voll ({stickersPerPackMax} Sticker).', {
                    stickersPerPackMax: LIMITS.stickersPerPackMax,
                  })}
                </p>
              )}
            </section>
          ))}
          {installed.length > 0 && (
            <>
              <h2 className="stk-section-title">{tr('Installierte Pakete')}</h2>
              {installed.map((pack) => (
                <section className="card stack" key={pack.id}>
                  <PackHeader
                    pack={pack}
                    actions={
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => uninstall(pack)}
                        disabled={busy}
                      >
                        {tr('Entfernen')}
                      </button>
                    }
                  />
                  <PackGrid
                    stickers={pack.stickers}
                    onPick={(sticker) => setStickerAction({ pack, sticker })}
                  />
                </section>
              ))}
            </>
          )}
        </>
      )}
      {tab === 'discover' && (
        <>
          <input
            className="input"
            type="search"
            inputMode="search"
            placeholder={tr('Öffentliche Pakete suchen')}
            aria-label={tr('Öffentliche Pakete suchen')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {discovering && <Spinner label={tr('Wird gesucht …')} />}
          {!discovering && discovered.length === 0 && (
            <EmptyState
              emoji="🔍"
              title={tr('Nichts gefunden')}
              description={tr('Es gibt noch keine passenden öffentlichen Pakete.')}
            />
          )}
          {discovered.map((pack) => (
            <section className="card stack" key={pack.id}>
              <PackHeader
                pack={pack}
                actions={
                  <button
                    type="button"
                    className={pack.installed ? 'btn btn-sm' : 'btn btn-sm btn-primary'}
                    onClick={() => (pack.installed ? uninstall(pack) : install(pack))}
                    disabled={busy}
                  >
                    {pack.installed ? tr('Entfernen') : tr('Installieren')}
                  </button>
                }
              />
              <PackGrid
                stickers={pack.stickers}
                onPick={(sticker) => setStickerAction({ pack, sticker })}
              />
            </section>
          ))}
        </>
      )}
      {stickerAction && (
        <Sheet open onClose={() => setStickerAction(null)} title={tr('Sticker')}>
          <div className="stk-save-preview">
            <img
              src={stickerSrc(stickerAction.sticker.url)}
              alt=""
              width={128}
              height={128}
              loading="lazy"
            />
          </div>
          {/* Speichern geht bei jedem Sticker – auch bei einem aus einem
              fremden Paket. Ein Bild behalten zu duerfen, das man sieht, ist
              keine Frage der Rechte am Paket; genau so steht es auch in
              module.ts fuer den Chat. Cover und Loeschen dagegen sind Eingriffe
              am Paket und nur beim eigenen zu haben. */}
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={!stickerDaten}
            onClick={() => void aufsGeraet()}
          >
            {stickerDaten ? tr('⬇ Aufs Handy speichern') : tr('Wird vorbereitet …')}
          </button>
          {stickerAction.pack.ownerId === myId && (
            <>
              {/* Der Ton steht vor Cover und Loeschen, weil er das einzige
                  hier ist, das den Sticker selbst veraendert – die beiden
                  anderen ordnen nur das Paket. */}
              {tonOffen ? (
                <TonWaehlen
                  maxSekunden={Math.round(LIMITS.stickerTonMaxMs / 1000)}
                  onAbbruch={() => setTonOffen(false)}
                  onFertig={(ergebnis) =>
                    tonSetzen(stickerAction.pack, stickerAction.sticker, ergebnis)
                  }
                />
              ) : stickerAction.sticker.tonUrl ? (
                <div className="row row-between">
                  <span className="muted">
                    🔊 {formatClock(stickerAction.sticker.tonDauerMs ?? 0)}
                  </span>
                  <div className="row" style={{ gap: 'var(--space-2)' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => setTonOffen(true)}
                    >
                      {tr('Ton ändern')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => tonEntfernen(stickerAction.pack, stickerAction.sticker)}
                    >
                      {tr('Ton entfernen')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-block"
                  disabled={busy}
                  onClick={() => setTonOffen(true)}
                >
                  {tr('🔊 Ton hinzufügen')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-block"
                onClick={() => setCover(stickerAction.pack, stickerAction.sticker)}
              >
                {tr('Als Cover festlegen')}
              </button>
              <button
                type="button"
                className="btn btn-danger btn-block"
                onClick={() => deleteSticker(stickerAction.pack, stickerAction.sticker)}
              >
                {tr('Sticker löschen')}
              </button>
            </>
          )}
        </Sheet>
      )}
      {prompt && (
        <Sheet open onClose={() => setPrompt(null)} title={prompt.title}>
          <div className="field">
            <label htmlFor="stk-prompt">{prompt.label}</label>
            <input
              id="stk-prompt"
              className="input"
              autoFocus
              value={promptValue}
              maxLength={LIMITS.stickerPackNameMax}
              onChange={(event) => setPromptValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') prompt.onSubmit(promptValue);
              }}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={() => prompt.onSubmit(promptValue)}
            disabled={promptValue.trim().length === 0}
          >
            {prompt.confirmLabel}
          </button>
        </Sheet>
      )}
      {confirm && (
        <Sheet open onClose={() => setConfirm(null)} title={confirm.title} variant="modal">
          <p className="muted" style={{ marginTop: 0 }}>
            {confirm.description}
          </p>
          <div className="stk-btn-row">
            <button type="button" className="btn" onClick={() => setConfirm(null)}>
              {tr('Abbrechen')}
            </button>
            <button type="button" className="btn btn-danger" onClick={confirm.onConfirm}>
              {confirm.confirmLabel}
            </button>
          </div>
        </Sheet>
      )}
      {studioOpen && (
        <StickerStudio
          onClose={() => setStudioOpen(false)}
          /*
              Nur übernehmen, nicht schliessen.

              Ob das Studio zu ist, weiss das Studio – es arbeitet seit dem
              Paketbau eine Reihe von Bildern ab und ruft `onClose` selbst,
              wenn nichts mehr wartet. Wer hier zumacht, beendet die Reihe
              nach dem ersten Sticker.
          */
          onSaved={(pack) => replacePack(pack)}
        />
      )}
    </Screen>
  );
}
