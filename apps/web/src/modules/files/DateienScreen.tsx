import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import {
  ATTACHMENT_KINDS,
  allowsLevel,
  formatBytes,
  istFesteSammlung,
  type AttachmentDto,
  type AttachmentKind,
  type CollectionDto,
  type CollectionItemDto,
} from '@initiative/shared';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { api } from '../../lib/api.js';
import { bearbeitetSpeichern, imChatTeilen } from './bearbeitetSpeichern.js';
import { gruppenWort, gruppieren } from './bearbeitetZiel.js';
import { useListenfilter, type Facette } from '../../components/Listenfilter.js';
import { useNamen } from '../../state/leute.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { CollectionSheet } from './CollectionSheet.js';
import { SammlungAblegenSheet } from './AddToCollectionSheet.js';
import { UploadToCollectionSheet } from './UploadToCollectionSheet.js';
import { FileViewer } from './FileViewer.js';
import { DateiAktionen } from '../media/DateiAktionen.js';
import { ShareSheet } from './ShareSheet.js';
import { FernsehSheet } from '../fernseher/FernsehSheet.js';
import { CastKnopf } from '../fernseher/CastKnopf.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { miniaturSrc } from '../media/helpers.js';
import { FreigabeFehltKachel } from '../media/FreigabeFehlt.js';
import { useLongPress } from '../messenger/useLongPress.js';
import { pfadZu, useFiles } from './state.js';
import { WeiterLaden } from './WeiterLaden.js';
import { KachelRahmen } from './FundAnzeige.js';
import type { Kasten } from './fundstellen.js';
import { DateiSuche } from './DateiSuche.js';
import { DokumenteListe } from '../dokumente/DokumenteListe.js';
import { NeuInSammlung } from './NeuInSammlung.js';
import { NotizSheet } from './NotizSheet.js';
import { dauerText, istNotiz, istTextnotiz, notizenErlaubt, notizInfo } from './notiz.js';
import { tr } from '../../lib/sprache.js';

const ART_TEXT: Record<AttachmentKind, string> = {
  image: tr('Bilder'),
  video: tr('Videos'),
  audio: tr('Ton'),
  file: tr('Dateien'),
  sticker: tr('Sticker'),
};

/** „Mein Zugriff“ im Filter der Sammlungen. */
const ZUGRIFF_TEXT: Record<'own' | 'edit' | 'view', string> = {
  own: tr('Gehört mir'),
  edit: tr('Bearbeiten'),
  view: tr('Ansehen'),
};

/**
 * „Dateien“ – die Ordneransicht.
 *
 * Ein Bildschirm für beides: die oberste Ebene (ohne Kennung in der Adresse)
 * und ein geöffneter Ordner. Das spart eine zweite, fast gleiche Ansicht und
 * hält die Brotkrumen-Leiste an einer Stelle.
 */
export function DateienScreen() {
  const { collectionId } = useParams<{ collectionId?: string }>();
  const navigate = useNavigate();
  const myId = useMyId();

  const collections = useFiles((state) => state.collections);
  const status = useFiles((state) => state.status);
  const fehler = useFiles((state) => state.error);
  const [loeschFrage, setLoeschFrage] = useState(false);
  const [loeschtGerade, setLoeschtGerade] = useState(false);
  const alleItems = useFiles((state) => state.items);
  const geladen = useFiles((state) => state.loaded);
  const load = useFiles((state) => state.load);
  const loadItems = useFiles((state) => state.loadItems);

  const [neu, setNeu] = useState(false);
  const [hochladen, setHochladen] = useState(false);
  const [bearbeiten, setBearbeiten] = useState(false);
  const [teilen, setTeilen] = useState(false);
  const [fernseher, setFernseher] = useState(false);
  /**
   * Welche Datei im Betrachter offen ist – als Kennung, nicht als Platznummer.
   *
   * Eine Platznummer stimmte nur so lange, wie die Liste unveraendert bleibt.
   * Sobald gefiltert wird oder eine Datei dazukommt, zeigte sie auf etwas
   * anderes – und man tippt auf ein Foto und bekommt ein PDF. Mit der Kennung
   * schliesst sich der Betrachter von selbst, wenn die Datei aus der Auswahl
   * faellt.
   */
  const [betrachterId, setBetrachterId] = useState<string | null>(null);
  /** Eine Notiz (Text, ggf. mit Ton) – sie öffnet im Notizblatt statt im Betrachter. */
  const [notizItem, setNotizItem] = useState<CollectionItemDto | null>(null);
  /** Ist diese Sammlung Ende-zu-Ende-verschlüsselt? (Für den Hinweis beim Anlegen.) */
  const [e2eAn, setE2eAn] = useState(false);
  useEffect(() => {
    setE2eAn(false);
    if (!collectionId) return undefined;
    let aktiv = true;
    void import('../../lib/e2e/sammlungen.js')
      .then((m) => m.standLaden(collectionId))
      .then((stand) => {
        if (aktiv) setE2eAn(stand.an);
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [collectionId]);
  /**
   * Die Mehrfachauswahl – als Kennungen der EINTRÄGE, nicht der Anhänge.
   *
   * Dieselbe Datei kann zweimal in derselben Sammlung liegen (einmal aus dem
   * Chat, einmal direkt abgelegt). Mit Anhangskennungen liesse sich der eine
   * Eintrag nicht vom anderen unterscheiden, und „diesen hier löschen" träfe
   * beide.
   */
  const [auswahl, setAuswahl] = useState<string[]>([]);
  const [auswahlAktionen, setAuswahlAktionen] = useState(false);
  /** „Zu Sammlung hinzufügen“ für die Auswahl – ohne neue Bytes. */
  const [ablegen, setAblegen] = useState(false);

  const aktuell = collectionId ? collections.find((entry) => entry.id === collectionId) : undefined;
  // Nicht als Selektor: `childrenOf` baut jedes Mal ein neues Feld, und zustand
  // haelt das fuer eine Aenderung – die Ansicht liefe endlos im Kreis und
  // bliebe leer. Deshalb aus `collections` ableiten, das sich wirklich nur
  // aendert, wenn es sich geaendert hat.
  const ordner = useMemo(
    () => useFiles.getState().childrenOf(collectionId ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [collections, collectionId],
  );
  const items = collectionId ? (alleItems[collectionId] ?? []) : [];
  /*
   * Chat-Sammlung und „Meine Uploads“ entstehen von selbst: kein Umbenennen,
   * Löschen, Teilen, keine Unterordner. Ganz oben stehen sie getrennt –
   * „Meine Uploads“ zuerst, die Chats für sich (nur die mit Dateien), damit
   * die eigenen Ordner nicht zwischen hundert Chats verschwinden.
   */
  const fest = aktuell ? istFesteSammlung(aktuell) : false;
  const istChat = aktuell?.art === 'chat';
  /*
   * Filter und Suche für die oberste Ebene – wie in der Chatliste. Chats ohne
   * Dateien stehen dort nie, also zählen sie auch hier nicht mit.
   */
  const obenBasis = useMemo(
    () =>
      collectionId
        ? []
        : // „Bearbeitete Dateien“ erst, wenn es etwas darin gibt.
          ordner.filter((c) => (c.art !== 'chat' && c.art !== 'bearbeitet') || c.itemCount > 0),
    [collectionId, ordner],
  );
  const ordnerFacetten: Facette<CollectionDto>[] = useMemo(
    () => [
      {
        key: 'art',
        label: tr('Art'),
        reihenfolge: ['eigene', 'angelegt', 'geteilt', 'chat'],
        werte: (c) => [
          c.art === 'eigene' || c.art === 'bearbeitet' || c.art === 'tresor'
            ? { id: 'eigene', label: tr('Meine Uploads') }
            : c.art === 'chat'
              ? { id: 'chat', label: tr('Chats') }
              : c.createdBy === myId
                ? { id: 'angelegt', label: tr('Von mir angelegt') }
                : { id: 'geteilt', label: tr('Mit mir geteilt') },
        ],
      },
      {
        key: 'zugriff',
        label: tr('Mein Zugriff'),
        reihenfolge: ['own', 'edit', 'view'],
        werte: (c) =>
          istFesteSammlung(c) || c.myLevel === 'none'
            ? []
            : [{ id: c.myLevel, label: ZUGRIFF_TEXT[c.myLevel] }],
      },
      {
        key: 'inhalt',
        label: tr('Inhalt'),
        reihenfolge: ['voll', 'leer'],
        werte: (c) => [
          c.itemCount > 0
            ? { id: 'voll', label: tr('Mit Dateien') }
            : { id: 'leer', label: tr('Leer') },
        ],
      },
    ],
    [myId],
  );
  const ordnerFilter = useListenfilter(obenBasis, {
    suchePlatzhalter: tr('Sammlungen und Dateien suchen …'),
    suchtext: (c) => `${c.name} ${c.description ?? ''}`,
    facetten: ordnerFacetten,
  });
  const obenSichtbar = ordnerFilter.gefiltert;
  const oben = collectionId
    ? { eigene: [], normale: ordner, chats: [] }
    : {
        eigene: obenSichtbar.filter(
          (c) => c.art === 'eigene' || c.art === 'bearbeitet' || c.art === 'tresor',
        ),
        normale: obenSichtbar.filter((c) => !istFesteSammlung(c)),
        chats: obenSichtbar.filter((c) => c.art === 'chat'),
      };
  /** Nur abgelegte Einträge lassen sich herausnehmen; Chat und Uploads folgen ihrer Quelle. */
  const herausnehmbar = (item: CollectionItemDto) => (item.herkunft ?? 'eintrag') === 'eintrag';
  /*
   * Wie viel sich davon überhaupt auf einem Fernseher zeigen lässt.
   *
   * Ein Ordner mit Tonaufnahmen und PDFs bekommt keinen Fernsehknopf: Der
   * Server wiese die Liste ab („weder Fotos noch Videos"), und ein Knopf, der
   * zuverlässig eine Fehlermeldung ergibt, ist schlechter als keiner.
   */
  const zeigbareAnhaenge = items
    .map((eintrag) => eintrag.attachment)
    .filter((anhang) => anhang.kind === 'image' || anhang.kind === 'video');
  const zeigbareIds = zeigbareAnhaenge.map((anhang) => anhang.id);
  const zeigbare = zeigbareIds.length;
  const inhaltGeladen = collectionId ? Boolean(geladen[collectionId]) : true;

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (collectionId) void loadItems(collectionId);
  }, [collectionId, loadItems]);

  const pfad = useMemo(
    () => (collectionId ? pfadZu(collections, collectionId) : []),
    [collections, collectionId],
  );

  // Wer eine Datei hinzugefuegt hat, steht nur als Kennung am Eintrag.
  const namen = useNamen(
    items.map((item) => item.addedBy),
    myId,
  );

  const facetten: Facette<CollectionItemDto>[] = useMemo(
    () => [
      {
        key: 'art',
        label: tr('Art'),
        reihenfolge: [...ATTACHMENT_KINDS],
        werte: (item) => [{ id: item.attachment.kind, label: ART_TEXT[item.attachment.kind] }],
      },
      {
        key: 'herkunft',
        label: tr('Herkunft'),
        reihenfolge: ['chat', 'direkt'],
        werte: (item) => [
          item.messageId
            ? { id: 'chat', label: tr('Aus dem Chat') }
            : { id: 'direkt', label: tr('Direkt abgelegt') },
        ],
      },
      {
        key: 'von',
        label: tr('Hinzugefügt von'),
        werte: (item) => (item.addedBy ? [{ id: item.addedBy, label: namen(item.addedBy) }] : []),
      },
    ],
    [namen],
  );

  const filter = useListenfilter(items, {
    suchePlatzhalter: tr('Datei suchen …'),
    suchtext: (item) => `${item.title ?? ''} ${item.attachment.fileName ?? ''} ${item.note ?? ''}`,
    facetten,
  });

  /*
   * Jeder Ordner geht ungefiltert auf.
   *
   * Beide Routen zeigen dieselbe Komponenteninstanz (App.tsx setzt keinen
   * `key`), also überlebte der Filterzustand den Ordnerwechsel: Man suchte in
   * einem Ordner nach „Vertrag“, ging eine Ebene tiefer – und der neue Ordner
   * sah leer aus. Die Filterleiste erscheint zudem erst ab zwei Dateien, der
   * Grund war also unter Umständen gar nicht zu sehen.
   *
   * Die Rücksetzfunktion wird über eine Referenz gelesen: Sie entsteht bei
   * jedem Bild neu, im Abhängigkeitsfeld liefe der Effekt dauernd.
   */
  const zuruecksetzenRef = useRef(filter.zuruecksetzen);
  zuruecksetzenRef.current = filter.zuruecksetzen;
  useEffect(() => {
    zuruecksetzenRef.current();
    // Eine Auswahl aus dem vorigen Ordner gilt hier nicht mehr. Ohne das
    // stünde „3 ausgewählt" über einem Ordner, in dem keine dieser Dateien
    // liegt.
    setAuswahl([]);
  }, [collectionId]);

  // Der Betrachter haengt an einem Index – und zwar in GENAU der Liste, die
  // gerade gezeigt wird. Kaeme er aus `items` und die Kacheln aus der
  // gefilterten Liste, oeffnete ein Tipp die falsche Datei.
  const sichtbar = filter.gefiltert;
  /** Was die Liste schon zeigt, wiederholt die Suche darunter nicht. */
  const gezeigteIds = useMemo(() => new Set(sichtbar.map((i) => i.attachment.id)), [sichtbar]);
  // Einträge ohne Freigabe bleiben aus dem Betrachter draussen: Es gibt
  // nichts zu zeigen, und beim Blättern stünde dort ein leeres Bild.
  const oeffenbar = sichtbar.filter((item) => !item.attachment.freigabeFehlt);
  const anhaenge: AttachmentDto[] = oeffenbar.map((item) => item.attachment);
  const betrachterIndex = betrachterId
    ? oeffenbar.findIndex((item) => item.id === betrachterId)
    : -1;
  const darfAendern = aktuell ? allowsLevel(aktuell.myLevel, 'edit') : true;
  const darfBesitzen = aktuell ? allowsLevel(aktuell.myLevel, 'own') : false;

  /*
   * Die Auswahl, aber nur, was auch wirklich noch da ist.
   *
   * Zwischen dem Antippen und dem Handeln kann gefiltert, gelöscht oder neu
   * geladen worden sein. Ohne diesen Abgleich stünde „5 ausgewählt" über drei
   * Kacheln, und die Sammelaktion arbeitete auf Kennungen ins Leere.
   */
  const gewaehlt = useMemo(
    () => sichtbar.filter((item) => auswahl.includes(item.id)),
    [sichtbar, auswahl],
  );
  const auswahlAktiv = gewaehlt.length > 0;

  function auswahlUmschalten(itemId: string) {
    setAuswahl((liste) =>
      liste.includes(itemId) ? liste.filter((wert) => wert !== itemId) : [...liste, itemId],
    );
  }

  /** Alle ausgewählten Einträge entfernen – nacheinander, damit ein Fehler den Rest nicht mitnimmt. */
  async function gewaehlteEntfernen() {
    if (!collectionId) return;
    let weg = 0;
    const gescheitert: string[] = [];
    for (const item of gewaehlt) {
      try {
        await api.collections.removeItem(collectionId, item.id);
        weg += 1;
      } catch {
        gescheitert.push(item.title ?? item.attachment.fileName ?? tr('Datei'));
      }
    }
    await useFiles.getState().loadItems(collectionId, true);
    setAuswahl([]);
    if (gescheitert.length > 0) {
      toast(
        tr('{weg} entfernt, {anzahl} nicht: {gescheitert}', {
          weg,
          anzahl: gescheitert.length,
          gescheitert: gescheitert.join(', '),
        }),
        'error',
      );
    } else {
      toast(weg === 1 ? tr('Entfernt.') : tr('{weg} Dateien entfernt.', { weg }), 'success');
    }
  }

  /**
   * Einen einzelnen Eintrag entfernen – aus dem Betrachter heraus.
   *
   * Sucht über den ANHANG, weil der Betrachter nur Anhänge kennt: Er bekommt
   * `AttachmentDto[]`, keine Sammlungseinträge.
   */
  async function eintragEntfernen(anhangId: string) {
    if (!collectionId) return;
    const eintrag = items.find((wert) => wert.attachment.id === anhangId);
    if (!eintrag) return;
    if (!herausnehmbar(eintrag)) {
      toast(
        tr(
          'Diese Datei liegt hier, weil du sie hochgeladen hast – entfernen geht dort, wo sie geteilt wurde.',
        ),
      );
      return;
    }
    await api.collections.removeItem(collectionId, eintrag.id);
    await useFiles.getState().loadItems(collectionId, true);
  }

  /**
   * Eine Sammlung löschen – mit Rückfrage und gegen Doppeltippen gesperrt.
   *
   * Vorher lag das auf einem einzigen Tipp, unmittelbar neben „Bearbeiten“,
   * und es gibt kein Rückgängig. Überall sonst in dieser App steht vor dem
   * Löschen ein zweiter Schritt; hier fehlte er als einziger.
   */
  async function loeschen() {
    if (!aktuell || loeschtGerade) return;
    setLoeschtGerade(true);
    try {
      await api.collections.remove(aktuell.id);
      useFiles.getState().forget(aktuell.id);
      setLoeschFrage(false);
      toast(tr('Sammlung gelöscht. Die Dateien selbst bleiben im Chat.'));
      navigate(aktuell.parentId ? `/dateien/${aktuell.parentId}` : '/dateien');
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Löschen fehlgeschlagen'), 'error');
    } finally {
      setLoeschtGerade(false);
    }
  }

  const laedtNoch = status === 'loading' && collections.length === 0;
  // Der Tresor hat seine eigene Ansicht (Schloss, Entschlüsseln im Speicher).
  if (aktuell?.art === 'tresor') return <Navigate to="/tresor" replace />;

  return (
    <Screen
      title={aktuell?.name ?? tr('Dateien')}
      subtitle={
        aktuell?.description ??
        (collectionId ? undefined : tr('Ordner und Dateien, geteilt mit wem du willst'))
      }
      back={
        collectionId ? (aktuell?.parentId ? `/dateien/${aktuell.parentId}` : '/dateien') : false
      }
      actions={
        darfAendern && (
          <>
            {/* Der Weg, der bisher ganz fehlte: eine Datei direkt hierher
                legen, ohne sie vorher durch einen Chat zu schicken. */}
            {collectionId && !istChat && aktuell?.art !== 'bearbeitet' && (
              <button
                type="button"
                className="icon-btn"
                aria-label={tr('Dateien hinzufügen')}
                data-tipp={tr('Dateien hinzufügen')}
                title={tr('Dateien hinzufügen')}
                onClick={() => setHochladen(true)}
              >
                ⬆️
              </button>
            )}
            {collectionId && notizenErlaubt(aktuell) && (
              <NeuInSammlung collectionId={collectionId} verschluesselt={e2eAn} />
            )}
            {!fest && (
              <button
                type="button"
                className="icon-btn"
                aria-label={tr('Neue Sammlung')}
                data-tipp={tr('Neue Sammlung')}
                onClick={() => setNeu(true)}
              >
                ＋
              </button>
            )}
          </>
        )
      }
    >
      {pfad.length > 1 && (
        <nav className="fil-breadcrumb" aria-label={tr('Pfad')}>
          <button type="button" className="fil-crumb" onClick={() => navigate('/dateien')}>
            {tr('Alle')}
          </button>
          {pfad.map((eintrag, index) => (
            <span key={eintrag.id} className="fil-crumb-wrap">
              <span aria-hidden="true">›</span>
              {index === pfad.length - 1 ? (
                <span className="fil-crumb fil-crumb-current">{eintrag.name}</span>
              ) : (
                <button
                  type="button"
                  className="fil-crumb"
                  onClick={() => navigate(`/dateien/${eintrag.id}`)}
                >
                  {eintrag.name}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
      {aktuell && (
        <div className="fil-toolbar">
          <span className="fil-badge">{RECHT_TEXT[aktuell.myLevel]}</span>
          {/*
           * Auch für den, der nur ansehen darf: Etwas auf dem eigenen
           * Fernseher zu zeigen ist Ansehen, nicht Ändern.
           */}
          {aktuell.myLevel !== 'none' && zeigbare > 0 && (
            <>
              {/*
                Zwei Wege, und einer davon ist der erste.

                Bis hierher standen sie gleichberechtigt nebeneinander – ein
                nacktes Symbol neben einem beschrifteten Knopf „📺 Auf den
                Fernseher". Der beschriftete gewinnt jeden Blick, und ein
                Anwender hat es genau so berichtet: „In der Sammlung kann ich
                'Auf den Fernseher' anklicken, dann kommt die Anweisung mit dem
                Code, kein Chromecast."

                Es sind aber keine gleichwertigen Wege. Chromecast ist ein
                Fingertipp. Der Code-Weg kostet acht Handgriffe an zwei
                Geräten, zwei davon mit der Fernbedienung. Er ist die
                Rückfallebene – dafür eine sehr gute, denn er läuft auf jedem
                Fernseher mit Browser und er läuft weiter, wenn das Telefon in
                der Tasche steckt.

                Also: Cast vorn und beschriftet, der Code-Weg dahinter und
                ohne 📺, damit er dem Cast-Symbol keine Konkurrenz macht.
              */}
              <CastKnopf
                stuecke={zeigbareIds}
                sekunden={8}
                was={aktuell.name}
                modusWahl
                stil="leiste"
              />
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setFernseher(true)}
                data-tipp={tr(
                  'Läuft auf jedem Fernseher mit Browser – auch ohne Chromecast, und auch wenn das Telefon in der Tasche steckt',
                )}
              >
                {tr('Kein Chromecast? Code am Fernseher')}
              </button>
            </>
          )}
          {fest && (
            <span className="fil-hint" role="note">
              {aktuell?.art === 'bearbeitet'
                ? tr(
                    'Nur du siehst diese Sammlung. Hier steht jede Datei, die du bearbeitet hast, zusammen mit ihren bearbeiteten Versionen – als Paar, Triplett, Quartett … Sie füllt sich von selbst; von Hand lässt sich nichts hinzufügen.',
                  )
                : istChat
                  ? tr(
                      'Alle im Chat haben Zugang. Du siehst die Dateien ab dem Zeitpunkt, ab dem du den Chat siehst; Bilder anderer ohne Freigabe stehen als 🔒. Diese Sammlung gehört zum Chat: Löschen, Umbenennen und Teilen gehen nicht, solange es den Chat gibt.',
                    )
                  : tr(
                      'Nur du siehst diese Sammlung. Alles, was du hochlädst, landet hier von selbst. Sie gehört zu deinem Konto und lässt sich nicht löschen, umbenennen oder teilen.',
                    )}
            </span>
          )}
          {darfBesitzen && !fest && (
            <>
              <button type="button" className="btn btn-sm" onClick={() => setTeilen(true)}>
                {tr('Teilen')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setBearbeiten(true)}>
                {tr('Bearbeiten')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => setLoeschFrage(true)}
                data-tipp={tr('Diese Sammlung entfernen – die Dateien bleiben im Chat')}
              >
                {tr('Löschen')}
              </button>
            </>
          )}
          {!darfBesitzen && !fest && aktuell.myLevel !== 'none' && (
            <button type="button" className="btn btn-sm" onClick={() => setTeilen(true)}>
              {tr('Wer hat Zugriff?')}
            </button>
          )}
        </div>
      )}
      {/*
        Früher stand hier zusätzlich `status === 'error'`. Damit blieb ein
        gescheitertes Laden des ORDNERINHALTS stumm: `loadItems` setzt nur
        `error`, nicht `status`. Sichtbar war das als Ladeanzeige, die sich
        endlos dreht und nie sagt, was los ist.
      */}
      {/* Gemeinsam bearbeitete Dokumente dieser Sammlung (bzw. dieses Chats). */}
      {/* „Bearbeitete Dateien“ füllt sich nur von selbst – auch keine Dokumente. */}
      {aktuell && aktuell.myLevel !== 'none' && aktuell.art !== 'bearbeitet' && (
        <DokumenteListe collectionId={aktuell.id} darfAnlegen={istChat || darfAendern} />
      )}
      {fehler && (
        <p className="fil-hint fil-hint-warn" role="status">
          {fehler}
        </p>
      )}
      {laedtNoch ? (
        <Spinner label={tr('Sammlungen werden geladen …')} />
      ) : ordner.length === 0 && items.length === 0 && inhaltGeladen ? (
        <EmptyState
          emoji="📁"
          title={collectionId ? tr('Noch nichts drin') : tr('Noch keine Sammlung')}
          description={
            istChat
              ? tr(
                  'Sobald im Chat ein Foto, Video oder Dokument geschickt wird, liegt es auch hier.',
                )
              : collectionId
                ? tr(
                    'Lade Dateien direkt hoch – oder öffne im Chat bei einer Nachricht „⋯“ und wähle „Zur Sammlung hinzufügen“.',
                  )
                : tr(
                    'Leg eine Sammlung an. Dateien kommen dann direkt hinein oder aus einem Chat dazu.',
                  )
          }
          action={
            collectionId && darfAendern && !istChat && aktuell?.art !== 'bearbeitet' ? (
              <button type="button" className="btn btn-primary" onClick={() => setHochladen(true)}>
                {tr('Dateien hinzufügen')}
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="stack">
          {!collectionId && obenBasis.length > 0 && ordnerFilter.steuerung}
          {!collectionId && ordnerFilter.aktiv && obenSichtbar.length === 0 && (
            <p className="fil-hint" role="status">
              {tr('Keine Sammlung passt zu Suche und Filter.')}
            </p>
          )}
          {[...oben.eigene, ...oben.normale].length > 0 && (
            <ul className="list" aria-label={tr('Sammlungen')}>
              {[...oben.eigene, ...oben.normale].map((eintrag) => (
                <OrdnerZeile key={eintrag.id} eintrag={eintrag} />
              ))}
            </ul>
          )}
          {oben.chats.length > 0 && (
            <section className="stack" aria-label={tr('Chats')}>
              <h2 className="fil-abschnitt">{tr('Chats')}</h2>
              <ul className="list">
                {oben.chats.map((eintrag) => (
                  <OrdnerZeile key={eintrag.id} eintrag={eintrag} />
                ))}
              </ul>
            </section>
          )}
          {!collectionId && (
            <DateiSuche
              suche={ordnerFilter.suche}
              bild={(anhang, kaesten) => <Kachelbild attachment={anhang} kaesten={kaesten} />}
            />
          )}
          {collectionId && !inhaltGeladen && !fehler && (
            <Spinner label={tr('Inhalt wird geladen …')} />
          )}
          {items.length > 1 && !auswahlAktiv && filter.steuerung}
          {/*
            Die Auswahlleiste ersetzt die Filterleiste, statt sich darunter zu
            schieben. Beides zugleich wären zwei Werkzeugleisten übereinander
            auf einem Telefon – und filtern will hier gerade niemand.
          */}
          {auswahlAktiv && (
            <div className="fil-toolbar fil-auswahlleiste" role="status">
              <strong>{tr('{anzahl} ausgewählt', { anzahl: gewaehlt.length })}</strong>
              {/* Gleich nach dem langen Drücken: sagen, was die Auswahl ist. */}
              {gewaehlt.length === 1 && (
                <span className="fil-auswahl-erklaerung">
                  {tr('Tippe weitere Dateien an, um sie dazuzunehmen.')}
                </span>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setAuswahl(sichtbar.map((item) => item.id))}
              >
                {tr('Alle')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setAuswahl([])}>
                {tr('Aufheben##auswahl')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setAblegen(true)}>
                {tr('Zu Sammlung')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setAuswahlAktionen(true)}
              >
                {tr('⋯ Aktionen')}
              </button>
            </div>
          )}
          {sichtbar.length > 0 && aktuell?.art === 'bearbeitet' && (
            <div className="fil-gruppen">
              {gruppieren(sichtbar).map(({ gruppe, eintraege }) => (
                <section
                  key={gruppe}
                  className="fil-gruppe"
                  aria-label={gruppenWort(eintraege.length)}
                >
                  <span className="fil-gruppe-wort">{gruppenWort(eintraege.length)}</span>
                  <ul className="fil-grid fil-gruppe-reihe">
                    {eintraege.map((item) => (
                      <DateiKachel
                        key={item.id}
                        item={item}
                        collectionId={collectionId!}
                        ausgewaehlt={auswahl.includes(item.id)}
                        auswahlAktiv={auswahlAktiv}
                        onWaehlen={() => auswahlUmschalten(item.id)}
                        onOpen={() => setBetrachterId(item.id)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {sichtbar.length > 0 && aktuell?.art !== 'bearbeitet' && (
            <ul className="fil-grid">
              {sichtbar.map((item) => (
                <DateiKachel
                  key={item.id}
                  item={item}
                  collectionId={collectionId!}
                  ausgewaehlt={auswahl.includes(item.id)}
                  auswahlAktiv={auswahlAktiv}
                  onWaehlen={() => auswahlUmschalten(item.id)}
                  onOpen={() =>
                    notizenErlaubt(aktuell) &&
                    istNotiz(item) &&
                    (istTextnotiz(item.attachment) || notizInfo(item).text)
                      ? setNotizItem(item)
                      : setBetrachterId(item.id)
                  }
                  chatId={istChat ? (aktuell?.conversationId ?? undefined) : undefined}
                />
              ))}
            </ul>
          )}
          {collectionId && <WeiterLaden collectionId={collectionId} />}
          {items.length > 0 && sichtbar.length === 0 && (
            <p className="fil-hint">
              {tr('Nichts gefunden.')}{' '}
              <button type="button" className="btn btn-sm" onClick={filter.zuruecksetzen}>
                {tr('Filter zurücksetzen')}
              </button>
            </p>
          )}
          {collectionId && items.length > 1 && !auswahlAktiv && (
            <DateiSuche
              key={collectionId}
              suche={filter.suche}
              sammlung={collectionId}
              schonGezeigt={gezeigteIds}
              bild={(anhang, kaesten) => <Kachelbild attachment={anhang} kaesten={kaesten} />}
            />
          )}
        </div>
      )}
      {collectionId && notizItem && (
        <NotizSheet
          collectionId={collectionId}
          eintrag={notizItem}
          verschluesselt={e2eAn}
          onClose={() => setNotizItem(null)}
        />
      )}
      {collectionId && (
        <UploadToCollectionSheet
          open={hochladen}
          onClose={() => setHochladen(false)}
          collectionId={collectionId}
        />
      )}
      <CollectionSheet
        open={neu}
        onClose={() => setNeu(false)}
        parentId={collectionId ?? null}
        conversationId={aktuell?.conversationId ?? null}
        onSaved={(collection) => navigate(`/dateien/${collection.id}`)}
      />
      {aktuell && (
        <CollectionSheet
          key={`bearbeiten-${aktuell.updatedAt}`}
          open={bearbeiten}
          onClose={() => setBearbeiten(false)}
          collection={aktuell}
        />
      )}
      {aktuell && teilen && (
        <ShareSheet open={teilen} onClose={() => setTeilen(false)} collection={aktuell} />
      )}
      {aktuell && fernseher && (
        <FernsehSheet
          open={fernseher}
          onClose={() => setFernseher(false)}
          collection={aktuell}
          ansicht={zeigbareAnhaenge}
          titel={tr('„{name}“ auf den Fernseher', { name: aktuell.name })}
        />
      )}
      {aktuell && (
        <ConfirmDialog
          open={loeschFrage}
          title={tr('„{name}“ löschen?', { name: aktuell.name })}
          description={tr(
            'Der Ordner samt seiner Einträge verschwindet. Die Dateien selbst bleiben im Chat, in dem sie geschickt wurden – und lassen sich von dort wieder ablegen.',
          )}
          confirmLabel={tr('Löschen')}
          danger
          busy={loeschtGerade}
          onCancel={() => setLoeschFrage(false)}
          onConfirm={() => void loeschen()}
        />
      )}
      {ablegen && (
        <SammlungAblegenSheet
          eintraege={gewaehlt
            .filter((item) => !item.attachment.freigabeFehlt)
            .map((item) => ({
              anhang: item.attachment,
              ...(item.messageId ? { messageId: item.messageId } : {}),
            }))}
          conversationId={aktuell?.conversationId ?? null}
          onClose={() => {
            setAblegen(false);
            setAuswahl([]);
          }}
        />
      )}
      {collectionId && (
        <DateiAktionen
          open={auswahlAktionen}
          onClose={() => setAuswahlAktionen(false)}
          anhaenge={gewaehlt.map((item) => item.attachment)}
          loeschen={darfAendern && gewaehlt.every(herausnehmbar) ? gewaehlteEntfernen : undefined}
          loeschText={
            gewaehlt.every((item) => item.messageId)
              ? tr(
                  'Die Dateien bleiben in den Chats, aus denen sie kommen – sie sind nur nicht mehr in dieser Sammlung.',
                )
              : tr(
                  'Ein Teil davon wurde direkt hier abgelegt und liegt in keinem Chat. Diese Dateien sind danach nicht mehr erreichbar.',
                )
          }
          onGeaendert={() => void loadItems(collectionId, true)}
        />
      )}
      {betrachterIndex >= 0 && (
        <FileViewer
          items={anhaenge}
          index={betrachterIndex}
          onClose={() => setBetrachterId(null)}
          zielName={darfAendern && !fest ? tr('In die Sammlung') : tr('Speichern')}
          aktionen={
            collectionId
              ? {
                  loeschen:
                    darfAendern && !istChat ? (datei) => eintragEntfernen(datei.id) : undefined,
                  loeschText: (datei) =>
                    items.find((item) => item.attachment.id === datei.id)?.messageId
                      ? tr(
                          'Die Datei bleibt im Chat, aus dem sie kommt – sie ist nur nicht mehr in dieser Sammlung.',
                        )
                      : tr(
                          'Diese Datei wurde direkt hier abgelegt und liegt in keinem Chat. Nach dem Entfernen ist sie nicht mehr erreichbar.',
                        ),
                  onGeaendert: () => void loadItems(collectionId, true),
                }
              : undefined
          }
          ablegen={
            aktuell
              ? async (blob, name, quelle) => {
                  // Eine eigene Fassung mit Verweis aufs Original: in diese
                  // Sammlung, wenn man hier ablegen darf; aus der Sammlung
                  // eines Chats heraus nur bei mir (`bearbeitetSpeichern`).
                  await bearbeitetSpeichern({ quelle, blob, name, ort: { sammlung: aktuell } });
                  await useFiles.getState().loadItems(aktuell.id, true);
                }
              : undefined
          }
        />
      )}
    </Screen>
  );
}

/** Eine Zeile in der Ordnerliste – mit dem Symbol ihrer Art. */
function OrdnerZeile({ eintrag }: { eintrag: CollectionDto }) {
  const navigate = useNavigate();
  const symbol =
    eintrag.art === 'chat'
      ? '💬'
      : eintrag.art === 'eigene'
        ? '⬆️'
        : eintrag.art === 'bearbeitet'
          ? '✎'
          : eintrag.art === 'tresor'
            ? '🔐'
            : '📁';
  return (
    <li>
      <button
        type="button"
        className="list-row"
        onClick={() => navigate(eintrag.art === 'tresor' ? '/tresor' : `/dateien/${eintrag.id}`)}
      >
        <span aria-hidden="true">{symbol}</span>
        <span className="truncate">{eintrag.name}</span>
        <span className="fil-meta">
          {eintrag.itemCount === 1
            ? tr('1 Datei')
            : tr('{itemCount} Dateien', { itemCount: eintrag.itemCount })}
        </span>
      </button>
    </li>
  );
}

const RECHT_TEXT: Record<CollectionDto['myLevel'], string> = {
  none: tr('kein Zugriff'),
  view: tr('nur ansehen'),
  edit: tr('ansehen und ändern'),
  own: tr('gehört dir'),
};

const SYMBOLE: Record<string, string> = {
  image: '🖼️',
  video: '🎬',
  audio: '🎵',
  file: '📄',
  sticker: '🌟',
};

/**
 * Das Bild einer Kachel – erst der Klecks, dann das Miniaturbild.
 *
 * Die eingebettete Vorschau steht sofort da (sie liegt schon in der Liste),
 * das Miniaturbild vom Server wird darüber eingeblendet. Ohne den Klecks
 * darunter blitzte beim Blättern eine leere Fläche auf; ohne das Miniaturbild
 * bliebe es bei 160 Punkten, und das ist auf einer Kachel eines Tablets
 * sichtbar zu wenig.
 *
 * `loading="lazy"`: In einem Ordner mit vierzig Dateien sind höchstens sechs
 * zu sehen. Ohne das holte der Browser alle vierzig.
 *
 * Schlägt das Miniaturbild fehl – ein Video, ein HEIC vom iPhone, eine PDF –,
 * bleibt der Klecks stehen beziehungsweise das Symbol. Das ist die richtige
 * Antwort und kein Fehler: Für diese Typen kann der Server keines rechnen.
 */
function Kachelbild({
  attachment,
  kaesten,
}: {
  attachment: AttachmentDto;
  /** Aus der Suche: wo auf dem Foto das Gesuchte steckt. */
  kaesten?: Kasten[];
}) {
  const [masse, setMasse] = useState<[number, number]>([0, 0]);
  const [da, setDa] = useState(false);
  const [kaputt, setKaputt] = useState(false);
  const bildhaft = attachment.kind === 'image' || attachment.kind === 'sticker';

  if (!attachment.previewDataUrl && !bildhaft) {
    return (
      <span className="fil-thumb fil-thumb-icon" aria-hidden="true">
        {istTextnotiz(attachment) ? '📝' : (SYMBOLE[attachment.kind] ?? '📄')}
      </span>
    );
  }

  return (
    <span className="fil-thumb-stapel">
      {attachment.previewDataUrl && (
        <img className="fil-thumb fil-thumb-klecks" src={attachment.previewDataUrl} alt="" />
      )}
      {bildhaft && !kaputt && (
        <img
          className={da ? 'fil-thumb is-da' : 'fil-thumb'}
          src={miniaturSrc(attachment, 160)}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(e) => {
            setDa(true);
            setMasse([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight]);
          }}
          onError={() => setKaputt(true)}
        />
      )}
      {kaesten && kaesten.length > 0 && (
        <KachelRahmen breite={masse[0]} hoehe={masse[1]} kaesten={kaesten} />
      )}
      {!attachment.previewDataUrl && !da && (
        <span className="fil-thumb fil-thumb-icon" aria-hidden="true">
          {SYMBOLE[attachment.kind] ?? '📄'}
        </span>
      )}
    </span>
  );
}

/**
 * Eine Kachel – und der Einstieg in die Mehrfachauswahl.
 *
 * Langes Drücken wählt aus, wie überall sonst in dieser App (im Chat öffnet
 * es das Nachrichtenmenü, hier die Auswahl). Solange etwas ausgewählt ist,
 * wählt ein kurzer Tipp weiter aus, statt die Datei zu öffnen – sonst müsste
 * man zwischen zwei Dateien jedes Mal den Betrachter wegklicken.
 */
function DateiKachel({
  item,
  collectionId,
  ausgewaehlt,
  auswahlAktiv,
  onWaehlen,
  onOpen,
  chatId,
}: {
  item: CollectionItemDto;
  collectionId: string;
  ausgewaehlt: boolean;
  auswahlAktiv: boolean;
  onWaehlen: () => void;
  onOpen: () => void;
  /** In der Sammlung eines Chats: dessen Kennung („Im Chat teilen“). */
  chatId?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [frage, setFrage] = useState(false);
  const darfAendern = allowsLevel(item.myLevel, 'edit');
  const notiz = istNotiz(item) ? notizInfo(item) : null;
  const name =
    (notiz && (istTextnotiz(item.attachment) || notiz.text) ? notiz.titel : null) ??
    item.title ??
    item.attachment.fileName ??
    tr('Datei');
  const meineId = useMyId();
  const fehlt = item.attachment.freigabeFehlt === true;
  // Ein Eintrag, den jemand anderes abgelegt hat, gilt nur für die, die das
  // Bild schon vorher sehen durften – bis der Besitzer ihn freigibt.
  const freigebbar = item.freigegeben === false && item.besitzerId === meineId;
  /*
   * Langes Drücken UND der Klick danach – das ist ein Ereignis zu viel.
   *
   * `useLongPress` schlägt nach 450 ms zu, der Finger liegt aber noch auf der
   * Kachel. Beim Loslassen feuert der Browser zusätzlich ein `click`, und der
   * traf hier denselben Knopf: Die Auswahl ging auf, und im selben Atemzug
   * wieder zu. Sichtbar war davon nichts – man drückte lange und es geschah
   * scheinbar gar nichts.
   *
   * Im Chat fällt das nicht auf, weil dort ein Blatt aufgeht und der Klick auf
   * dessen Hintergrund landet. Hier bleibt die Kachel, wo sie ist.
   *
   * Zurückgesetzt wird beim nächsten Zeigerdruck und nicht nach dem Klick:
   * Über das Kontextmenü (rechte Maustaste) folgt gar kein Klick, und eine
   * Sperre, die dann liegen bliebe, frässe den nächsten echten Tipp.
   */
  const langGedrueckt = useRef(false);
  const roh = useLongPress(() => {
    langGedrueckt.current = true;
    onWaehlen();
  });
  const langdruck = {
    ...roh,
    onPointerDown(event: ReactPointerEvent) {
      langGedrueckt.current = false;
      roh.onPointerDown(event);
    },
  };

  async function freigeben() {
    setBusy(true);
    try {
      await api.collections.freigeben(collectionId, item.id);
      await useFiles.getState().loadItems(collectionId, true);
      toast(tr('Für alle in dieser Sammlung freigegeben.'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Freigeben fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  async function entfernen() {
    setBusy(true);
    setFrage(false);
    try {
      await api.collections.removeItem(collectionId, item.id);
      await useFiles.getState().loadItems(collectionId, true);
      toast(tr('„{name}“ entfernt.', { name }), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Entfernen fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={ausgewaehlt ? 'fil-tile is-gewaehlt' : 'fil-tile'}>
      <button
        type="button"
        className="fil-tile-open"
        aria-pressed={auswahlAktiv ? ausgewaehlt : undefined}
        onClick={() => {
          /*
           * Die Sperre wird VERBRAUCHT, nicht nur gelesen.
           *
           * Sie stand vorher bis zum nächsten Zeigerdruck. Für die Maus
           * stimmte das – nach einem Rechtsklick kommt kein Klick. Für die
           * Tastatur nicht: Enter und die Leertaste erzeugen auf einem
           * `<button>` ein `click` ganz ohne Zeigerereignis. Wer die Kachel
           * mit der Kontextmenü-Taste ausgewählt hatte, konnte sie danach mit
           * Enter weder abwählen noch öffnen – die Sperre lag für immer auf
           * genau dieser Kachel.
           */
          if (langGedrueckt.current) {
            langGedrueckt.current = false;
            return;
          }
          if (auswahlAktiv) onWaehlen();
          else if (fehlt)
            toast(tr('Die Person, der das Bild gehört, hat es für dich nicht freigegeben.'));
          else onOpen();
        }}
        {...langdruck}
      >
        {fehlt ? (
          <FreigabeFehltKachel anhang={item.attachment} />
        ) : (
          <Kachelbild attachment={item.attachment} />
        )}
        <span className="fil-tile-name truncate">
          {item.attachment.bearbeitetAus && (
            <span
              className="fil-badge-bearbeitet"
              title={tr('Bearbeitete Version')}
              aria-label={tr('Bearbeitete Version')}
            >
              ✎{' '}
            </span>
          )}
          {name}
        </span>
        {item.attachment.imChatGeteilt !== undefined && (
          <span
            className={item.attachment.imChatGeteilt ? 'fil-chatstand' : 'fil-chatstand is-offen'}
          >
            {item.attachment.imChatGeteilt ? tr('Im Chat geteilt') : tr('Nicht im Chat geteilt')}
          </span>
        )}
        <span className="fil-meta">
          {notiz?.dauerMs != null
            ? `▶ ${dauerText(notiz.dauerMs)}`
            : formatBytes(item.attachment.size)}
          {/*
            Ein ausgelagertes Foto lädt beim ersten Mal länger. Das hier ist
            der Unterschied zwischen „langsam" und „langsam, weil es dort
            liegt" – und damit zwischen kaputt und erklärt.
          */}
          {item.attachment.ablage === 'fern' && (
            <span
              data-tipp={tr(
                'Liegt auf dem grossen Speicher – das erste Laden dauert einen Moment länger.',
              )}
            >
              {' '}
              ☁️
            </span>
          )}
        </span>
      </button>
      {auswahlAktiv && (
        <span className="fil-tile-haken" aria-hidden="true">
          {ausgewaehlt ? '☑️' : '⬜'}
        </span>
      )}
      {/*
          Das ✕ fragt nach.

          Es sitzt 26 × 26 Pixel gross direkt auf dem Vorschaubild – also
          genau dort, wohin der Daumen beim Öffnen der Datei geht – und
          entfernte den Eintrag ohne Rückfrage, ohne Meldung und ohne
          Rückgängig. Überall sonst in dieser App steht vor dem Entfernen ein
          zweiter Schritt.
      */}
      {freigebbar && !auswahlAktiv && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          data-tipp={tr(
            'Jemand anderes hat dein Bild hier abgelegt. Wer die Sammlung erst danach bekommen hat, sieht es noch nicht.',
          )}
          onClick={() => void freigeben()}
        >
          {tr('Für alle in dieser Sammlung freigeben')}
        </button>
      )}
      {chatId && item.attachment.imChatGeteilt === false && !auswahlAktiv && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          data-tipp={tr(
            'Bisher siehst nur du diese bearbeitete Version. Teilen schickt sie als Nachricht in den Chat.',
          )}
          onClick={() => {
            setBusy(true);
            imChatTeilen(item.attachment.id, chatId)
              .then(() => useFiles.getState().loadItems(collectionId, true))
              .catch((fehler: unknown) =>
                toast(
                  fehler instanceof Error ? fehler.message : tr('Teilen fehlgeschlagen'),
                  'error',
                ),
              )
              .finally(() => setBusy(false));
          }}
        >
          {tr('Im Chat teilen')}
        </button>
      )}
      {darfAendern && !auswahlAktiv && (
        <button
          type="button"
          className="fil-tile-remove"
          aria-label={tr('„{name}“ aus der Sammlung entfernen', { name })}
          data-tipp={
            item.messageId
              ? tr('Nimmt die Datei aus dieser Sammlung – im Chat bleibt sie stehen')
              : tr('Diese Datei liegt nur hier – nach dem Entfernen ist sie fort')
          }
          disabled={busy}
          onClick={() => setFrage(true)}
        >
          ✕
        </button>
      )}
      {frage && (
        <ConfirmDialog
          open
          title={tr('„{name}“ entfernen?', { name })}
          /*
              Zwei Herkünfte, zwei Wahrheiten.

              Hier stand für jede Datei „Die Datei bleibt dort, wo sie
              herkommt". Für eine über „Dateien hinzufügen" direkt abgelegte
              Datei stimmt das nicht: Sie hängt an keiner Nachricht, dieser
              Eintrag ist ihr einziger Ort, und nach dem Entfernen ist sie
              nicht mehr erreichbar. Derselbe Bildschirm unterscheidet die
              beiden Fälle im Filter „Herkunft" längst.
          */
          description={
            item.messageId
              ? tr(
                  'Die Datei bleibt im Chat, aus dem sie kommt – sie ist nur nicht mehr in dieser Sammlung.',
                )
              : tr(
                  'Diese Datei wurde direkt hier abgelegt und liegt in keinem Chat. Nach dem Entfernen ist sie nicht mehr erreichbar.',
                )
          }
          confirmLabel={tr('Entfernen')}
          danger
          busy={busy}
          onCancel={() => setFrage(false)}
          onConfirm={() => void entfernen()}
        />
      )}
    </li>
  );
}
