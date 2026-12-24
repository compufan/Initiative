import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror';
import type { Command } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { herunterladen } from '../../lib/herunterladen.js';
import { useMyId, useMyName } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { lokalLaden, lokalSpeichern, lokalVergessen } from './ablage.js';
import { dokumenteApi, type DokumentDto, type DokumentVersionDto } from './dokumenteApi.js';
import {
  alsHtml,
  alsMarkdown,
  befehle,
  blockAktiv,
  editorErstellen,
  klartext,
  markeAktiv,
  schema,
  sichererLink,
} from './editor.js';
import { ENDGUELTIG, entpacken, farbeFuer } from './protokoll.js';
import { DokSync, type StartInfo } from './sync.js';
import { DokVerbindung, type LeitungsZustand } from './verbindung.js';
import { gebiet, tr } from '../../lib/sprache.js';

/** Name des Fragments im Y.Doc – fest, sonst finden sich alte Stände nicht. */
const FRAGMENT = 'prosemirror';

interface Anwesend {
  id: number;
  name: string;
  farbe: string;
}

function dateiname(titel: string, endung: string): string {
  return `${titel.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || tr('Dokument')}.${endung}`;
}

/**
 * Der Dokument-Bildschirm: Vollbild-Editor, gemeinsam in Echtzeit.
 *
 * Wird nachgeladen (`module.ts`) – Yjs und ProseMirror liegen nicht im
 * Startbündel.
 */
export default function DokumentScreen() {
  const { id = '' } = useParams();
  // Neue Runde = frisches Y.Doc (nach einer Abweichung ohne lokalen Stand).
  const [runde, setRunde] = useState(0);
  return (
    <DokumentSitzung
      key={`${id}:${runde}`}
      id={id}
      neuOhneLokal={() => {
        void lokalVergessen(id).then(() => setRunde((r) => r + 1));
      }}
    />
  );
}

function DokumentSitzung({ id, neuOhneLokal }: { id: string; neuOhneLokal: () => void }) {
  const navigate = useNavigate();
  const myId = useMyId();
  const myName = useMyName();
  const [meta, setMeta] = useState<DokumentDto | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [titel, setTitel] = useState('');
  const [rechte, setRechte] = useState<StartInfo | null>(null);
  const [leitung, setLeitung] = useState<LeitungsZustand>('verbinde');
  const [endGrund, setEndGrund] = useState<string | null>(null);
  const [anwesend, setAnwesend] = useState<Anwesend[]>([]);
  const [menue, setMenue] = useState(false);
  const [verlauf, setVerlauf] = useState(false);
  const [, setTick] = useState(0);
  const ziel = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const syncRef = useRef<DokSync | null>(null);
  const schreibbar = useRef(false);

  useEffect(() => {
    let aus = false;
    dokumenteApi
      .laden(id)
      .then((dto) => {
        if (aus) return;
        setMeta(dto);
        setTitel(dto.titel);
      })
      .catch((error: unknown) => {
        if (aus) return;
        setFehler(
          error instanceof ApiError && error.status === 404
            ? tr('Dieses Dokument gibt es nicht (mehr), oder du hast keinen Zugang.')
            : tr('Das Dokument konnte nicht geladen werden.'),
        );
      });
    return () => {
      aus = true;
    };
  }, [id]);

  const offline = !meta && !fehler;

  useEffect(() => {
    if (!ziel.current || fehler) return undefined;
    let beendet = false;
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalStateField('user', {
      name: myName || tr('Jemand'),
      color: farbeFuer(myId || String(doc.clientID)),
    });
    const anwesenheitZeigen = () => {
      const liste: Anwesend[] = [];
      awareness.getStates().forEach((zustand, client) => {
        const user = (zustand as { user?: { name?: string; color?: string } }).user;
        if (client !== doc.clientID && user?.name) {
          liste.push({ id: client, name: user.name, farbe: user.color ?? '#888' });
        }
      });
      setAnwesend(liste);
    };
    awareness.on('change', anwesenheitZeigen);

    let speicherUhr: number | null = null;
    let auszugUhr: number | null = null;
    // Nach einer Abweichung wird der lokale Stand verworfen: Er darf dann auch
    // beim Abbauen nicht mehr gesichert werden – sonst lädt die nächste Runde
    // ihn wieder, weicht wieder ab, und so fort.
    let verworfen = false;
    const sync = new DokSync(doc, awareness, {
      onStart: (info) => {
        schreibbar.current = info.darfSchreiben;
        setRechte(info);
        setTitel(info.titel);
        viewRef.current?.setProps({ editable: () => schreibbar.current });
      },
      onTitel: setTitel,
      onAbweichung: () => {
        verworfen = true;
        if (speicherUhr != null) window.clearTimeout(speicherUhr);
        speicherUhr = null;
        neuOhneLokal();
      },
      textAuszug: () => (viewRef.current ? klartext(viewRef.current.state.doc) : ''),
    });
    syncRef.current = sync;
    doc.on('update', () => {
      if (verworfen) return;
      if (speicherUhr != null) window.clearTimeout(speicherUhr);
      speicherUhr = window.setTimeout(() => {
        void lokalSpeichern(id, Y.encodeStateAsUpdate(doc));
      }, 800);
    });

    let verbindung: DokVerbindung | null = null;
    void lokalLaden(id).then((lokal) => {
      if (beendet || !ziel.current) return;
      if (lokal) {
        try {
          Y.applyUpdate(doc, lokal, 'lokal');
        } catch {
          void lokalVergessen(id);
        }
      }
      viewRef.current = editorErstellen(ziel.current, {
        fragment: doc.getXmlFragment(FRAGMENT),
        awareness,
        editierbar: () => schreibbar.current,
        onAenderung: (view) => {
          setTick((t) => t + 1);
          if (auszugUhr != null) window.clearTimeout(auszugUhr);
          auszugUhr = window.setTimeout(() => sync.auszugSenden(klartext(view.state.doc)), 8000);
        },
      });
      // Auswahl ändert die Werkzeugleiste (fett an/aus …).
      viewRef.current.dom.addEventListener('keyup', () => setTick((t) => t + 1));
      viewRef.current.dom.addEventListener('mouseup', () => setTick((t) => t + 1));
      verbindung = new DokVerbindung(id, sync, (zustand, grund) => {
        setLeitung(zustand);
        if (zustand === 'ende') {
          schreibbar.current = false;
          viewRef.current?.setProps({ editable: () => false });
          setEndGrund(grund ?? null);
          if (grund && grund !== ENDGUELTIG[4413]) void lokalVergessen(id);
        }
      });
      verbindung.start();
    });

    return () => {
      beendet = true;
      if (speicherUhr != null) {
        window.clearTimeout(speicherUhr);
        void lokalSpeichern(id, Y.encodeStateAsUpdate(doc));
      }
      if (auszugUhr != null && viewRef.current) {
        window.clearTimeout(auszugUhr);
        sync.auszugSenden(klartext(viewRef.current.state.doc));
      }
      verbindung?.beenden();
      awareness.off('change', anwesenheitZeigen);
      viewRef.current?.destroy();
      viewRef.current = null;
      syncRef.current = null;
      awareness.destroy();
      doc.destroy();
    };
    // `fehler`: Ohne Zugang wird gar nicht erst verbunden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fehler]);

  const ausfuehren = useCallback((befehl: Command) => {
    const view = viewRef.current;
    if (!view || !schreibbar.current) return;
    befehl(view.state, view.dispatch);
    view.focus();
  }, []);

  async function umbenennen(): Promise<void> {
    const neu = window.prompt(tr('Neuer Titel'), titel)?.trim();
    if (!neu || neu === titel) return;
    try {
      const dto = await dokumenteApi.aendern(id, { titel: neu });
      setTitel(dto.titel);
      setMeta(dto);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Umbenennen fehlgeschlagen'), 'error');
    }
  }

  async function sperren(gesperrt: boolean): Promise<void> {
    try {
      setMeta(await dokumenteApi.aendern(id, { gesperrt }));
      toast(
        gesperrt ? tr('Dokument gesperrt – niemand kann es ändern.') : tr('Dokument entsperrt.'),
      );
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Das ging nicht'), 'error');
    }
    setMenue(false);
  }

  async function loeschen(): Promise<void> {
    if (
      !window.confirm(
        tr('„{titel}“ für alle löschen? Das lässt sich nicht rückgängig machen.', { titel }),
      )
    )
      return;
    try {
      await dokumenteApi.loeschen(id);
      await lokalVergessen(id);
      toast(tr('Dokument gelöscht'));
      navigate(-1);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Löschen fehlgeschlagen'), 'error');
    }
  }

  async function versionSpeichern(): Promise<void> {
    const name = window.prompt(tr('Name der Version (optional)'), '') ?? null;
    if (name === null) return;
    try {
      await dokumenteApi.versionSpeichern(id, name || undefined);
      toast(tr('Version gespeichert'));
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Speichern fehlgeschlagen'), 'error');
    }
    setMenue(false);
  }

  async function exportieren(art: 'md' | 'html' | 'druck'): Promise<void> {
    const view = viewRef.current;
    if (!view) return;
    setMenue(false);
    if (art === 'druck') {
      // PDF über den Druckdialog des Browsers („Als PDF speichern“).
      const fenster = window.open('', '_blank');
      if (!fenster) {
        toast(tr('Das Druckfenster wurde blockiert.'), 'error');
        return;
      }
      fenster.document.write(alsHtml(view.state.doc, titel));
      fenster.document.close();
      fenster.focus();
      fenster.print();
      return;
    }
    const inhalt =
      art === 'md' ? alsMarkdown(view.state.doc, titel) : alsHtml(view.state.doc, titel);
    const typ = art === 'md' ? 'text/markdown' : 'text/html';
    await herunterladen(
      new Blob([inhalt], { type: `${typ};charset=utf-8` }),
      dateiname(titel, art),
    );
  }

  async function wiederherstellen(version: DokumentVersionDto): Promise<void> {
    const view = viewRef.current;
    if (!view || !schreibbar.current) return;
    if (
      !window.confirm(
        tr(
          'Inhalt auf „{name}“ zurücksetzen? Der jetzige Stand wird vorher als Version gesichert.',
          { name: version.name },
        ),
      )
    )
      return;
    try {
      await dokumenteApi.versionSpeichern(id, tr('Vor dem Wiederherstellen'));
      const alt = new Y.Doc();
      for (const teil of entpacken(await dokumenteApi.version(id, version.id)))
        Y.applyUpdate(alt, teil);
      const knoten = yXmlFragmentToProseMirrorRootNode(alt.getXmlFragment(FRAGMENT), schema);
      alt.destroy();
      // Als NEUE Änderung: Alle sehen den alten Inhalt, der Verlauf bleibt.
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, knoten.content));
      toast(tr('„{name}“ wiederhergestellt', { name: version.name }));
      setVerlauf(false);
    } catch (error) {
      toast(
        error instanceof ApiError ? error.message : tr('Wiederherstellen fehlgeschlagen'),
        'error',
      );
    }
  }

  if (fehler) {
    return (
      <Screen title={tr('Dokument')} back>
        <p className="muted">{fehler}</p>
      </Screen>
    );
  }

  const darfSchreiben = Boolean(rechte?.darfSchreiben) && leitung !== 'ende';
  const darfVerwalten = Boolean(rechte?.darfVerwalten ?? meta?.darfVerwalten);
  const gesperrt = rechte?.gesperrt ?? meta?.gesperrt ?? false;
  const status = endGrund
    ? endGrund
    : leitung === 'online'
      ? gesperrt
        ? tr('Gesperrt – nur lesen')
        : darfSchreiben
          ? tr('Verbunden – Änderungen werden sofort geteilt')
          : tr('Nur lesen')
      : leitung === 'verbinde' || offline
        ? tr('Verbinde …')
        : rechte?.darfSchreiben
          ? tr('Offline – deine Änderungen werden später übertragen')
          : tr('Offline');
  const view = viewRef.current;
  const st = view?.state;

  const knopf = (label: string, zeichen: string, befehl: Command, aktiv = false) => (
    <button
      type="button"
      className={`dok-werkzeug${aktiv ? ' is-aktiv' : ''}`}
      aria-label={label}
      aria-pressed={aktiv}
      data-tipp={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => ausfuehren(befehl)}
    >
      {zeichen}
    </button>
  );

  return (
    <Screen
      title={titel || tr('Dokument')}
      subtitle={
        <span className={`dok-status dok-status-${leitung}`} role="status">
          {status}
        </span>
      }
      back
      bare
      actions={
        <div className="row" style={{ gap: 'var(--space-2)', alignItems: 'center' }}>
          <ul className="dok-anwesend" aria-label={tr('Gerade im Dokument')}>
            {anwesend.slice(0, 4).map((a) => (
              <li key={a.id} style={{ background: a.farbe }} title={a.name} aria-label={a.name}>
                {a.name.slice(0, 1).toUpperCase()}
              </li>
            ))}
            {anwesend.length > 4 && <li className="dok-anwesend-mehr">+{anwesend.length - 4}</li>}
          </ul>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Dokument-Menü')}
            data-tipp={tr('Menü')}
            onClick={() => setMenue(true)}
          >
            ⋯
          </button>
        </div>
      }
    >
      <div className="dok-seite">
        {darfSchreiben && st && (
          <div className="dok-werkzeuge" role="toolbar" aria-label={tr('Formatierung')}>
            {knopf(tr('Fett'), 'B', befehle.fett, markeAktiv(st, schema.marks.strong))}
            {knopf(tr('Kursiv'), 'I', befehle.kursiv, markeAktiv(st, schema.marks.em))}
            {knopf(
              tr('Durchgestrichen'),
              'S',
              befehle.durchgestrichen,
              markeAktiv(st, schema.marks.strike),
            )}
            {knopf(
              tr('Überschrift 1'),
              'H1',
              befehle.ueberschrift(1),
              blockAktiv(st, 'heading', { level: 1 }),
            )}
            {knopf(
              tr('Überschrift 2'),
              'H2',
              befehle.ueberschrift(2),
              blockAktiv(st, 'heading', { level: 2 }),
            )}
            {knopf(
              tr('Aufzählung'),
              '•',
              befehle.liste('bullet_list'),
              blockAktiv(st, 'bullet_list'),
            )}
            {knopf(
              tr('Nummerierte Liste'),
              '1.',
              befehle.liste('ordered_list'),
              blockAktiv(st, 'ordered_list'),
            )}
            {knopf(
              tr('Checkliste'),
              '☑',
              befehle.liste('checkliste'),
              blockAktiv(st, 'checkliste'),
            )}
            {knopf(tr('Zitat'), '❝', befehle.zitat, blockAktiv(st, 'blockquote'))}
            <button
              type="button"
              className={`dok-werkzeug${markeAktiv(st, schema.marks.link) ? ' is-aktiv' : ''}`}
              aria-label={tr('Link')}
              data-tipp={tr('Link')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (markeAktiv(st, schema.marks.link)) {
                  ausfuehren(befehle.link(null));
                  return;
                }
                const eingabe = window.prompt(tr('Adresse des Links'), 'https://');
                if (eingabe == null) return;
                const href = sichererLink(eingabe);
                if (!href) {
                  toast(tr('Nur http(s)- und Mail-Adressen sind erlaubt.'), 'error');
                  return;
                }
                ausfuehren(befehle.link(href));
              }}
            >
              🔗
            </button>
            {knopf(tr('Rückgängig'), '↶', befehle.rueckgaengig)}
            {knopf(tr('Wiederholen'), '↷', befehle.wiederholen)}
          </div>
        )}
        <div ref={ziel} className="dok-editor" data-schreibbar={darfSchreiben ? 'ja' : 'nein'} />
      </div>
      <Sheet open={menue} onClose={() => setMenue(false)} title={tr('Dokument')}>
        <div className="stack">
          {darfSchreiben && (
            <button type="button" className="btn btn-block" onClick={() => void umbenennen()}>
              {tr('Umbenennen')}
            </button>
          )}
          {darfSchreiben && (
            <button type="button" className="btn btn-block" onClick={() => void versionSpeichern()}>
              {tr('Version speichern')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-block"
            onClick={() => {
              setMenue(false);
              setVerlauf(true);
            }}
          >
            {tr('Verlauf')}
          </button>
          <button type="button" className="btn btn-block" onClick={() => void exportieren('druck')}>
            {tr('Drucken / als PDF speichern')}
          </button>
          <button type="button" className="btn btn-block" onClick={() => void exportieren('md')}>
            {tr('Als Markdown herunterladen')}
          </button>
          <button type="button" className="btn btn-block" onClick={() => void exportieren('html')}>
            {tr('Als HTML herunterladen')}
          </button>
          {meta?.conversationId && (
            <button
              type="button"
              className="btn btn-block"
              onClick={() => navigate(`/chats/${meta.conversationId}`)}
            >
              {tr('Zum Chat')}
            </button>
          )}
          {darfVerwalten && (
            <button type="button" className="btn btn-block" onClick={() => void sperren(!gesperrt)}>
              {gesperrt ? tr('Entsperren') : tr('Sperren (niemand kann mehr ändern)')}
            </button>
          )}
          {darfVerwalten && (
            <button
              type="button"
              className="btn btn-block btn-danger"
              onClick={() => void loeschen()}
            >
              {tr('Löschen')}
            </button>
          )}
        </div>
      </Sheet>
      <VerlaufSheet
        open={verlauf}
        id={id}
        darfWiederherstellen={darfSchreiben}
        onClose={() => setVerlauf(false)}
        onWiederherstellen={(v) => void wiederherstellen(v)}
      />
    </Screen>
  );
}

function VerlaufSheet({
  open,
  id,
  darfWiederherstellen,
  onClose,
  onWiederherstellen,
}: {
  open: boolean;
  id: string;
  darfWiederherstellen: boolean;
  onClose: () => void;
  onWiederherstellen: (version: DokumentVersionDto) => void;
}) {
  const [liste, setListe] = useState<DokumentVersionDto[] | null>(null);
  const [vorschau, setVorschau] = useState<{ name: string; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setListe(null);
    setVorschau(null);
    dokumenteApi
      .versionen(id)
      .then(setListe)
      .catch(() => setListe([]));
  }, [open, id]);

  async function ansehen(version: DokumentVersionDto): Promise<void> {
    try {
      const alt = new Y.Doc();
      for (const teil of entpacken(await dokumenteApi.version(id, version.id)))
        Y.applyUpdate(alt, teil);
      const knoten = yXmlFragmentToProseMirrorRootNode(alt.getXmlFragment(FRAGMENT), schema);
      alt.destroy();
      setVorschau({ name: version.name, text: klartext(knoten) || tr('(leer)') });
    } catch {
      toast(tr('Version konnte nicht geladen werden'), 'error');
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={tr('Verlauf')}>
      {vorschau ? (
        <div className="stack">
          <strong>{vorschau.name}</strong>
          <pre className="dok-vorschau">{vorschau.text}</pre>
          <button type="button" className="btn" onClick={() => setVorschau(null)}>
            {tr('Zurück zur Liste')}
          </button>
        </div>
      ) : liste === null ? (
        <p className="muted">{tr('Lädt …')}</p>
      ) : liste.length === 0 ? (
        <p className="muted">
          {tr(
            'Noch keine Versionen. Mit „Version speichern“ hältst du einen Stand fest; einmal am Tag sichert die App automatisch.',
          )}
        </p>
      ) : (
        <ul className="dok-versionen">
          {liste.map((v) => (
            <li key={v.id}>
              <div>
                <strong>{v.name}</strong>
                <span className="muted">
                  {v.automatisch
                    ? tr('{createdAt} · automatisch', {
                        createdAt: new Date(v.createdAt).toLocaleString(gebiet(), {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }),
                      })
                    : `${new Date(v.createdAt).toLocaleString(gebiet(), {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}`}
                </span>
              </div>
              <div className="row" style={{ gap: 'var(--space-2)' }}>
                <button type="button" className="btn btn-sm" onClick={() => void ansehen(v)}>
                  {tr('Ansehen')}
                </button>
                {darfWiederherstellen && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onWiederherstellen(v)}
                  >
                    {tr('Wiederherstellen')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
