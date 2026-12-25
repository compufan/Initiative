import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ConversationDto } from '@initiative/shared';
import type { Track } from 'livekit-client';
import { Avatar } from '../../components/Avatar.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { AnrufLeiste, MiniBild, ZurAppKnopf } from '../anruf/AnrufLeiste.js';
import { useAnruf } from '../anruf/anruf.js';
import { istBelegt } from '../anruf/klingelZustand.js';
import { browserUmgebung, teilenMoeglich } from '../anruf/bildschirm.js';
import { conversationTitle } from '../messenger/helpers.js';
import { MitschriftKnopf, UntertitelBand, useProtokollStatus } from '../mitschrift/Untertitel.js';
import {
  andereStummschalten,
  auflegen,
  beitreten,
  bannerWegklicken,
  bildschirmSchalten,
  entfernen,
  fuerAlleBeenden,
  kameraSchalten,
  kameraWechseln,
  standLaden,
  rauschfilterSchalten,
  stummSchalten,
  tonFreigeben,
  useGruppenanruf,
  verkleinern,
  type Kachel,
} from './gruppenanruf.js';
import { RauschfilterKnopf } from '../anruf/RauschfilterKnopf.js';
import { DazuholenBlatt } from './DazuholenBlatt.js';
import { dazuholen } from './einladen.js';
import { Klingelt } from './Klingelt.js';
import { klingelndeLaden, useKlingelt } from './klingeln.js';
import {
  GUTE_TEXT,
  SPRECHER_AB,
  dauer,
  hauptkachel,
  istMobil,
  namensliste,
  raster,
} from './logik.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/** Eine Videospur an einem `<video>` – LiveKit misst daran die Kachelgröße (adaptiveStream). */
function Video({ spur, spiegeln, ganz }: { spur: Track; spiegeln: boolean; ganz: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    spur.attach(element);
    return () => {
      spur.detach(element);
    };
  }, [spur]);
  return (
    <video
      ref={ref}
      className={`ganruf-video${spiegeln ? ' anruf-spiegel' : ''}${ganz ? ' ganruf-ganz' : ''}`}
      autoPlay
      playsInline
      muted
    />
  );
}

function rang(rolle: string | undefined): number {
  return rolle === 'owner' ? 2 : rolle === 'admin' ? 1 : 0;
}

function KachelAnsicht({
  kachel,
  chat,
  gross,
  frontKamera,
  darfModerieren,
  angeheftet,
  anheften,
}: {
  kachel: Kachel;
  chat: ConversationDto | null;
  gross: boolean;
  frontKamera: boolean;
  darfModerieren: (userId: string) => boolean;
  angeheftet: boolean;
  anheften: () => void;
}) {
  const [menue, setMenue] = useState(false);
  const mitglied = chat?.members.find((m) => m.userId === kachel.userId);
  const name = kachel.lokal
    ? tr('Du')
    : mitglied?.nickname?.trim() || mitglied?.user.displayName || kachel.name;
  const titel = kachel.bildschirm ? tr('Bildschirm von {name}', { name }) : name;
  return (
    <div
      className={`ganruf-kachel${kachel.spricht ? ' ganruf-spricht' : ''}${gross ? ' ganruf-gross' : ''}`}
      data-testid="gruppenanruf-kachel"
      data-lokal={kachel.lokal || undefined}
      aria-label={`${titel}${kachel.stumm ? tr(', stumm') : ''}${kachel.spricht ? tr(', spricht') : ''}`}
    >
      <button
        type="button"
        className="ganruf-flaeche"
        onClick={anheften}
        aria-pressed={angeheftet}
        title={angeheftet ? tr('Nicht mehr groß zeigen') : tr('Groß zeigen')}
      >
        {kachel.spur ? (
          <Video
            spur={kachel.spur}
            spiegeln={kachel.lokal && !kachel.bildschirm && frontKamera}
            ganz={kachel.bildschirm}
          />
        ) : (
          <Avatar
            name={name}
            id={kachel.userId}
            url={mitglied?.user.avatarUrl ?? null}
            size={gross ? 96 : 56}
          />
        )}
      </button>
      <span className="ganruf-schild">
        {kachel.stumm && !kachel.bildschirm && <span aria-hidden="true">🔇 </span>}
        {titel}
        {kachel.gute && kachel.gute !== 'gut' && (
          <span
            className={`ganruf-gute ganruf-gute-${kachel.gute}`}
            title={GUTE_TEXT[kachel.gute]}
            aria-label={GUTE_TEXT[kachel.gute]}
          >
            {' '}
            ●
          </span>
        )}
      </span>
      {!kachel.lokal && !kachel.bildschirm && darfModerieren(kachel.userId) && (
        <>
          <button
            type="button"
            className="ganruf-mehr"
            aria-label={tr('Mehr zu {name}', { name })}
            aria-expanded={menue}
            onClick={() => setMenue((offen) => !offen)}
          >
            ⋯
          </button>
          {menue && (
            <div className="ganruf-menue" role="menu">
              {!kachel.stumm && kachel.mikroSid && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenue(false);
                    void andereStummschalten(kachel);
                  }}
                >
                  {tr('Stummschalten')}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="ganruf-gefahr"
                onClick={() => {
                  setMenue(false);
                  void entfernen(kachel);
                }}
              >
                {tr('Aus dem Anruf entfernen')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Die Grösse des Fensters – für das Raster. */
function useFenster() {
  const [groesse, setGroesse] = useState(() => ({ b: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const neu = () => setGroesse({ b: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', neu);
    return () => window.removeEventListener('resize', neu);
  }, []);
  return groesse;
}

/**
 * Gruppenanrufe: Vollbild mit Raster- oder Sprecheransicht, Leiste wenn
 * verkleinert, und das Banner „Gruppenanruf läuft – beitreten“.
 */
export function GruppenanrufOberflaeche() {
  const g = useGruppenanruf();
  const myId = useMyId();
  const location = useLocation();
  const navigate = useNavigate();
  const conversations = useChat((s) => s.conversations);
  const chat = g.conversationId
    ? (conversations.find((c) => c.id === g.conversationId) ?? null)
    : null;
  const [jetzt, setJetzt] = useState(Date.now());
  const [angeheftet, setAngeheftet] = useState<string | null>(null);
  const [sprecherWahl, setSprecherWahl] = useState<boolean | null>(null);
  const [mehr, setMehr] = useState(false);
  const [dazu, setDazu] = useState(false);
  const klingelt = useKlingelt((s) => s.jetzt);
  const protokoll = useProtokollStatus();
  const einzelBelegt = useAnruf((s) => istBelegt(s));
  const fenster = useFenster();
  const [teilen] = useState(() => teilenMoeglich(browserUmgebung()));
  const [mobil] = useState(() => istMobil(navigator.userAgent, navigator.maxTouchPoints ?? 0));
  const imAnruf = g.phase === 'verbindet' || g.phase === 'verbunden' || g.phase === 'sucht';

  // Aus der Mitteilung geöffnet: `/chats/<id>?gruppenanruf=beitreten` – Stand
  // holen, das Banner zeigt dann „Beitreten“ (ein Tipp: iOS gibt den Ton nur
  // nach einer Geste frei).
  useEffect(() => {
    // Dazugeholte kommen über `?konferenz=<id>`. Ob in der Mitteilung schon
    // „Annehmen“ getippt wurde, weiss die Ablage, nicht die Adresse.
    const suche = new URLSearchParams(location.search);
    const parameter = suche.get('gruppenanruf');
    const treffer = /^\/chats\/([^/?#]+)/.exec(location.pathname);
    if (parameter && treffer?.[1]) void standLaden(treffer[1]);
    if (parameter || suche.get('konferenz')) void klingelndeLaden();
  }, [location.pathname, location.search]);

  // „Zurück“ macht den Anruf klein (wie beim Anruf zu zweit).
  const pfad = useRef(location.pathname);
  useEffect(() => {
    if (pfad.current === location.pathname) return;
    pfad.current = location.pathname;
    if (useGruppenanruf.getState().phase === 'verbunden') verkleinern(true);
  }, [location.pathname]);

  useEffect(() => {
    if (!imAnruf && g.phase !== 'vorbei') return undefined;
    const takt = window.setInterval(() => setJetzt(Date.now()), 1000);
    return () => window.clearInterval(takt);
  }, [imAnruf, g.phase]);

  useEffect(() => {
    if (!imAnruf) {
      setAngeheftet(null);
      setSprecherWahl(null);
      setMehr(false);
      setDazu(false);
    }
  }, [imAnruf]);

  const kacheln = g.kacheln;
  const haupt = useMemo(() => hauptkachel(kacheln, angeheftet), [kacheln, angeheftet]);
  const jemandTeilt = kacheln.some((k) => k.bildschirm);
  const sprecher = sprecherWahl ?? (kacheln.length >= SPRECHER_AB || jemandTeilt);

  // Banner: ein laufender Anruf, bei dem ich nicht bin.
  const banner = useMemo(() => {
    if (imAnruf || einzelBelegt) return null;
    for (const [chatId, anruf] of Object.entries(g.laufend)) {
      if (!anruf || g.bannerWeg[anruf.id]) continue;
      if (anruf.teilnehmer.some((t) => t.userId === myId)) continue;
      if (anruf.teilnehmer.length === 0) continue;
      const gespraech = conversations.find((c) => c.id === chatId);
      if (!gespraech) continue;
      return { anruf, gespraech };
    }
    return null;
  }, [imAnruf, einzelBelegt, g.laufend, g.bannerWeg, myId, conversations]);

  if (klingelt && !imAnruf) return <Klingelt wer={klingelt} />;

  if (banner && g.phase === 'ruhe') {
    const titel = conversationTitle(banner.gespraech, myId);
    const anzahl = banner.anruf.teilnehmer.length;
    return (
      <div className="ganruf-banner" role="status" data-testid="gruppenanruf-banner">
        <span aria-hidden="true">{banner.anruf.video ? '🎥' : '📞'}</span>
        <span className="ganruf-banner-text">
          {banner.anruf.konferenz
            ? trx('Konferenz läuft – {titel}', { titel: <strong>{titel}</strong> })
            : trx('Gruppenanruf läuft – {titel}', { titel: <strong>{titel}</strong> })}
          <small>
            {' '}
            {anzahl === 1 ? tr('· 1 Person dabei') : tr('· {anzahl} Personen dabei', { anzahl })}
          </small>
        </span>
        <button
          type="button"
          className="btn btn-primary ganruf-banner-knopf"
          onClick={() => {
            navigate(`/chats/${banner.gespraech.id}`);
            void beitreten(banner.gespraech.id, banner.anruf.video);
          }}
        >
          {tr('Beitreten')}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Ausblenden')}
          onClick={() => bannerWegklicken(banner.anruf.id)}
        >
          ✕
        </button>
      </div>
    );
  }

  // Während des Umzugs zeigt noch der Anruf zu zweit, was los ist.
  if (g.phase === 'ruhe' || g.hintergrund) return null;

  if (g.phase === 'vorbei') {
    return (
      <div className="ganruf-banner" role="alert" data-testid="gruppenanruf-ende">
        <span aria-hidden="true">📞</span>
        <span className="ganruf-banner-text">{g.hinweis}</span>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Schließen')}
          onClick={() => useGruppenanruf.setState({ phase: 'ruhe', hinweis: null })}
        >
          ✕
        </button>
      </div>
    );
  }

  // Eine Konferenz heisst nach denen, die dabei sind – ein Gast kennt den Chat
  // nicht, und der Name eines Direktchats nennt nur eine Person.
  const konferenz = g.gast || g.anruf?.konferenz === true;
  const andere = kacheln.filter((k) => !k.lokal && !k.bildschirm).map((k) => k.name);
  const titel =
    chat && !konferenz
      ? conversationTitle(chat, myId)
      : andere.length > 0
        ? namensliste(andere)
        : tr('Konferenz');
  const klingeltBei = g.anruf?.klingelt.map((k) => k.name) ?? [];
  const seit = g.begonnenAt ? dauer((jetzt - Date.parse(g.begonnenAt)) / 1000) : null;
  const status =
    g.phase === 'verbindet'
      ? tr('Verbinde …')
      : g.phase === 'sucht'
        ? tr('Verbindung wird gesucht …')
        : `${kacheln.length === 1 ? tr('Nur du') : tr('{anzahl} dabei', { anzahl: kacheln.filter((k) => !k.bildschirm).length })}${seit ? ` · ${seit}` : ''}`;
  const meinRang = rang(chat?.members.find((m) => m.userId === myId)?.role);
  const darfModerieren = (userId: string) =>
    !konferenz &&
    meinRang > 0 &&
    meinRang > rang(chat?.members.find((m) => m.userId === userId)?.role);
  const darfBeenden = !konferenz && (meinRang > 0 || g.anruf?.gestartetVon === myId);
  const eigeneGute = kacheln.find((k) => k.lokal)?.gute ?? null;

  if (g.klein) {
    const mini =
      kacheln.find((k) => k.schluessel === haupt && !k.lokal && k.spur) ??
      kacheln.find((k) => !k.lokal && k.spur);
    return (
      <>
        <AnrufLeiste
          testId="gruppenanruf-leiste"
          symbol={g.video ? '🎥' : '📞'}
          titel={titel}
          status={[protokoll, status].filter(Boolean).join(' · ')}
          stumm={g.stumm}
          hinweis={
            g.tonGesperrt
              ? { text: tr('🔊 Ton einschalten'), onClick: () => void tonFreigeben() }
              : null
          }
          onZurueck={() => verkleinern(false)}
          onStumm={() => void stummSchalten()}
          onAuflegen={() => void auflegen()}
        />
        {mini?.spur && (
          <MiniBild titel={titel} onZurueck={() => verkleinern(false)}>
            <Video spur={mini.spur} spiegeln={false} ganz={mini.bildschirm} />
          </MiniBild>
        )}
      </>
    );
  }

  const kachelProps = (kachel: Kachel, gross: boolean) => ({
    kachel,
    chat,
    gross,
    frontKamera: g.frontKamera,
    darfModerieren,
    angeheftet: angeheftet === kachel.schluessel,
    anheften: () =>
      setAngeheftet((vorher) => (vorher === kachel.schluessel ? null : kachel.schluessel)),
  });
  const gitter = raster(kacheln.length, fenster.b, Math.max(200, fenster.h - 220));
  const hauptKachel = kacheln.find((k) => k.schluessel === haupt) ?? null;

  return (
    <div
      className="anruf anruf-video ganruf"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ganruf-titel"
      data-testid="gruppenanruf"
    >
      <div className="ganruf-kopf">
        <ZurAppKnopf onClick={() => verkleinern(true)} />
        <div className="ganruf-kopf-text">
          <h2 id="ganruf-titel" className="ganruf-titel">
            {titel}
          </h2>
          <p
            className="ganruf-status"
            aria-live="polite"
            data-phase={g.phase}
            data-testid="gruppenanruf-status"
          >
            {g.verschluesselt && (
              <span
                title={tr('Ende-zu-Ende verschlüsselt')}
                aria-label={tr('Ende-zu-Ende verschlüsselt')}
              >
                🔒{' '}
              </span>
            )}
            {status}
            {eigeneGute && eigeneGute !== 'gut' && g.phase === 'verbunden' && (
              <span className={`ganruf-gute ganruf-gute-${eigeneGute}`}>
                {' '}
                · {GUTE_TEXT[eigeneGute]}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label={sprecher ? tr('Rasteransicht') : tr('Sprecheransicht')}
          title={sprecher ? tr('Alle gleich groß') : tr('Wer spricht, groß')}
          onClick={() => setSprecherWahl(!sprecher)}
          disabled={kacheln.length < 2}
        >
          {sprecher ? '▦' : '▣'}
        </button>
      </div>
      {g.hinweis && (
        <p className="anruf-teilt ganruf-hinweis" role="status">
          {g.hinweis}
        </p>
      )}
      {klingeltBei.length > 0 && (
        <p
          className="anruf-teilt ganruf-hinweis"
          role="status"
          data-testid="gruppenanruf-klingelt-bei"
        >
          {tr('Klingelt bei {namen} …', { namen: namensliste(klingeltBei) })}
        </p>
      )}
      {g.tonGesperrt && (
        <button type="button" className="btn btn-primary" onClick={() => void tonFreigeben()}>
          {tr('🔊 Ton einschalten')}
        </button>
      )}
      {sprecher && hauptKachel ? (
        <div className="ganruf-sprecher">
          <div className="ganruf-buehne">
            <KachelAnsicht {...kachelProps(hauptKachel, true)} />
          </div>
          {kacheln.length > 1 && (
            <div className="ganruf-streifen">
              {kacheln
                .filter((k) => k.schluessel !== hauptKachel.schluessel)
                .map((k) => (
                  <KachelAnsicht key={k.schluessel} {...kachelProps(k, false)} />
                ))}
            </div>
          )}
        </div>
      ) : (
        <div
          className="ganruf-raster"
          style={{
            gridTemplateColumns: `repeat(${gitter.spalten}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${gitter.zeilen}, minmax(0, 1fr))`,
          }}
        >
          {kacheln.map((k) => (
            <KachelAnsicht key={k.schluessel} {...kachelProps(k, false)} />
          ))}
        </div>
      )}
      <UntertitelBand />
      <div className="anruf-knoepfe ganruf-knoepfe">
        <button
          type="button"
          className={`anruf-rund${g.stumm ? ' anruf-an' : ''}`}
          onClick={() => void stummSchalten()}
          aria-pressed={g.stumm}
          aria-label={tr('Stumm')}
          disabled={g.phase === 'verbindet'}
        >
          <span aria-hidden="true">{g.stumm ? '🔇' : '🎙️'}</span>
          <span className="anruf-beschriftung">{tr('Stumm')}</span>
        </button>
        <button
          type="button"
          className={`anruf-rund${g.kameraAus ? ' anruf-an' : ''}`}
          onClick={() => void kameraSchalten()}
          aria-pressed={g.kameraAus}
          aria-label={tr('Kamera aus')}
          disabled={g.phase === 'verbindet'}
        >
          <span aria-hidden="true">{g.kameraAus ? '🚫' : '📷'}</span>
          <span className="anruf-beschriftung">{tr('Kamera aus')}</span>
        </button>
        {mobil && !g.kameraAus && (
          <button
            type="button"
            className="anruf-rund"
            onClick={() => void kameraWechseln()}
            aria-label={tr('Kamera wechseln')}
          >
            <span aria-hidden="true">🔄</span>
            <span className="anruf-beschriftung">{tr('Wechseln')}</span>
          </button>
        )}
        {teilen.moeglich && (
          <button
            type="button"
            className={`anruf-rund${g.teile ? ' anruf-an' : ''}`}
            onClick={() => void bildschirmSchalten()}
            aria-pressed={g.teile}
            aria-label={g.teile ? tr('Teilen beenden') : tr('Bildschirm teilen')}
            disabled={g.phase !== 'verbunden'}
          >
            <span aria-hidden="true">🖥️</span>
            <span className="anruf-beschriftung">{g.teile ? tr('Beenden') : tr('Teilen')}</span>
          </button>
        )}
        {g.phase === 'verbunden' && <RauschfilterKnopf onClick={rauschfilterSchalten} />}
        <MitschriftKnopf aus={g.phase === 'verbindet'} />
        {!g.gast && g.phase === 'verbunden' && (
          <button
            type="button"
            className="anruf-rund"
            onClick={() => setDazu(true)}
            aria-label={tr('Person hinzufügen')}
          >
            <span aria-hidden="true">➕</span>
            <span className="anruf-beschriftung">{tr('Hinzufügen')}</span>
          </button>
        )}
        {darfBeenden && (
          <div className="ganruf-mehr-halter">
            <button
              type="button"
              className="anruf-rund"
              aria-label={tr('Weitere Aktionen')}
              aria-expanded={mehr}
              onClick={() => setMehr((offen) => !offen)}
            >
              <span aria-hidden="true">⋯</span>
              <span className="anruf-beschriftung">{tr('Mehr')}</span>
            </button>
            {mehr && (
              <div className="ganruf-menue ganruf-menue-oben" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="ganruf-gefahr"
                  onClick={() => {
                    setMehr(false);
                    void fuerAlleBeenden();
                  }}
                >
                  {tr('Für alle beenden')}
                </button>
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          className="anruf-rund anruf-rot"
          onClick={() => void auflegen()}
          aria-label={tr('Auflegen')}
        >
          <span aria-hidden="true">✆</span>
          <span className="anruf-beschriftung">{tr('Auflegen')}</span>
        </button>
      </div>
      <DazuholenBlatt
        offen={dazu && g.phase === 'verbunden'}
        onClose={() => setDazu(false)}
        schonDabei={[
          ...(g.anruf?.teilnehmer.map((t) => t.userId) ?? []),
          ...(g.anruf?.klingelt.map((k) => k.userId) ?? []),
        ]}
        holen={(personen) =>
          dazuholen(
            {
              id: g.anrufId ?? '',
              conversationId: g.conversationId ?? '',
              verschluesselt: g.verschluesselt,
              eigenerSchluessel: g.anruf?.eigenerSchluessel ?? false,
            },
            personen,
          )
        }
      />
    </div>
  );
}
