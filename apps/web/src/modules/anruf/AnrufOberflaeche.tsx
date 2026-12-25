import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { anrufDauer } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { api } from '../../lib/api.js';
import { annehmenAusAdresse, annehmenMerken } from '../../lib/klingelEinstellung.js';
import { useChat } from '../../state/chat.js';
import { useSession } from '../../state/session.js';
import { klingelndeLaden } from '../gruppenanruf/klingeln.js';
import { memberName } from '../messenger/helpers.js';
import {
  ablehnen,
  annehmen,
  auflegen,
  bildschirmBeenden,
  bildschirmTeilen,
  kameraSchalten,
  kameraWechseln,
  lautsprecherUmschalten,
  lautsprecherWaehlbar,
  nachholen,
  rauschfilterSchalten,
  stummSchalten,
  tonFreigeben,
  useAnruf,
  verkleinern,
} from './anruf.js';
import { endeText } from './klingelZustand.js';
import { AnrufLeiste, MiniBild, ZurAppKnopf } from './AnrufLeiste.js';
import { tonElement } from './ton.js';
import { ansicht, browserUmgebung, teilenMoeglich } from './bildschirm.js';
import { DazuholenBlatt } from '../gruppenanruf/DazuholenBlatt.js';
import { ausAnrufDazuholen } from '../gruppenanruf/einladen.js';
import { RauschfilterKnopf } from './RauschfilterKnopf.js';
import { MitschriftKnopf, UntertitelBand, useProtokollStatus } from '../mitschrift/Untertitel.js';
import { tr } from '../../lib/sprache.js';

/**
 * Ein Medienstrom an einem `<video>`/`<audio>` – React kennt `srcObject` nicht.
 * Ein Rückruf-Ref, damit auch ein Element, das erst später erscheint (Phase
 * wechselt, Strom bleibt), den Strom bekommt.
 */
function useStrom<T extends HTMLMediaElement>(strom: MediaStream | null) {
  return useCallback(
    (element: T | null) => {
      if (!element) return;
      if (element.srcObject !== strom) element.srcObject = strom;
      if (strom) void element.play().catch(() => {});
    },
    [strom],
  );
}

const QUALITAET_TEXT = {
  gut: tr('Verbindung gut'),
  mittel: tr('Verbindung mittel'),
  schlecht: tr('Verbindung schlecht'),
};

/**
 * Die Anruf-Oberfläche: eingehend (Annehmen/Ablehnen), ausgehend (klingelt),
 * im Gespräch (Stumm, Kamera, Kamera wechseln, Lautsprecher, Auflegen, Dauer,
 * Qualität). Liegt als Überlagerung über der ganzen App – auch ein Anruf,
 * der kommt, während man in den Einstellungen ist, wird gesehen.
 */
export function AnrufOberflaeche() {
  const anruf = useAnruf();
  const location = useLocation();
  const chat = useChat((state) =>
    anruf.conversationId ? state.conversations.find((c) => c.id === anruf.conversationId) : null,
  );
  const mitglied = chat?.members.find((m) => m.userId === anruf.gegenueber) ?? null;
  const name = mitglied ? memberName(mitglied) : tr('Unbekannt');
  const [jetzt, setJetzt] = useState(Date.now());
  const [tippOffen, setTippOffen] = useState(false);
  const [dazu, setDazu] = useState(false);
  const annehmenRef = useRef<HTMLButtonElement | null>(null);
  const auflegenRef = useRef<HTMLButtonElement | null>(null);
  const imGespraech = anruf.phase === 'verbunden' || anruf.phase === 'verbindet';
  const teile = anruf.bildschirm !== null;
  const protokoll = useProtokollStatus();
  const ich = useSession((s) => s.user?.id);
  const bild = ansicht({ video: anruf.video, teile, fernTeilt: anruf.fernTeilt, imGespraech });
  // Der Ton läuft getrennt (`ton.ts`) – das Bild ist immer stumm.
  const entferntVideoSetzen = useStrom<HTMLVideoElement>(bild.gross ? anruf.entfernt : null);
  const lokalVideoSetzen = useStrom<HTMLVideoElement>(
    bild.klein === 'bildschirm' ? anruf.bildschirm : bild.klein === 'kamera' ? anruf.lokal : null,
  );
  const [teilen] = useState(() => teilenMoeglich(browserUmgebung()));

  // Aus einer Mitteilung geöffnet: `/chats/…?anruf=<id>`.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('anruf');
    if (id) void nachholen(id);
  }, [location.search]);

  // In der Klingel-App angenommen: `…&annehmen=<anruf>.<nachweis>`.
  useEffect(() => {
    if (!ich || !new URLSearchParams(location.search).has('annehmen')) return;
    void annehmenAusAdresse(
      location.search,
      ich,
      async (n) => (await api.push.klingelt(n)).klingelt,
    ).then(async (id) => {
      if (!id) return;
      await annehmenMerken(id);
      await Promise.all([nachholen(id), klingelndeLaden()]);
    });
  }, [location.search, ich]);

  useEffect(() => {
    if (anruf.phase !== 'verbunden') return undefined;
    const takt = window.setInterval(() => setJetzt(Date.now()), 1000);
    return () => window.clearInterval(takt);
  }, [anruf.phase]);

  // Fokus dorthin, wo die nächste Handlung liegt.
  useEffect(() => {
    if (anruf.phase === 'klingelt_ein') annehmenRef.current?.focus();
    else if (anruf.phase === 'klingelt_aus' || anruf.phase === 'verbindet')
      auflegenRef.current?.focus();
  }, [anruf.phase]);

  // Mit „Zurück“ will man in die App: Der Anruf wird klein statt unsichtbar
  // dahinter die Seite zu wechseln.
  const pfad = useRef(location.pathname);
  useEffect(() => {
    if (pfad.current === location.pathname) return;
    pfad.current = location.pathname;
    if (useAnruf.getState().phase === 'verbunden') verkleinern(true);
  }, [location.pathname]);

  // Lautsprecher: zwischen Standard und einem anderen Ausgabegerät wechseln.
  useEffect(() => {
    const element = tonElement() as
      (HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!element?.setSinkId || !navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((geraete) => {
      const ausgaenge = geraete.filter((g) => g.kind === 'audiooutput');
      const ziel = anruf.lautsprecher
        ? (ausgaenge.find((g) => /speaker|lautsprecher/i.test(g.label)) ??
          ausgaenge.find((g) => g.deviceId !== 'default'))
        : ausgaenge.find((g) => g.deviceId === 'default');
      if (ziel) void element.setSinkId?.(ziel.deviceId).catch(() => {});
    });
  }, [anruf.lautsprecher]);

  if (anruf.phase === 'ruhe') return null;

  const art = anruf.video ? tr('Videoanruf') : tr('Sprachanruf');
  const status =
    anruf.phase === 'klingelt_ein'
      ? tr('{art} – eingehend', { art })
      : anruf.phase === 'waehlt'
        ? tr('Ruft an …')
        : anruf.phase === 'klingelt_aus'
          ? tr('Klingelt …')
          : anruf.phase === 'verbindet'
            ? tr('Verbinde …')
            : anruf.phase === 'verbunden'
              ? anruf.wackelt
                ? tr('Verbindung wird gesucht …')
                : tr('Verbunden')
              : (anruf.hinweis ?? endeText(anruf.grund, anruf.richtung));
  const dauer =
    anruf.phase === 'verbunden' && anruf.verbundenSeit
      ? anrufDauer((jetzt - anruf.verbundenSeit) / 1000)
      : null;
  const zeigeVideo = bild.zeigeVideo;
  const tonText =
    anruf.phase !== 'verbunden' || !anruf.tonProblem
      ? null
      : anruf.tonProblem === 'hier'
        ? tr(
            'Dein Mikrofon liefert keinen Ton – ist es im Handy gesperrt oder von einer anderen App belegt?',
          )
        : anruf.tonProblem === 'dort'
          ? tr('Von {name} kommt kein Ton an.', { name })
          : tr('Von {name} kommt nur Stille – vielleicht ist dort das Mikrofon aus.', { name });

  if (anruf.klein && anruf.phase !== 'klingelt_ein') {
    return (
      <>
        <AnrufLeiste
          testId="anruf-leiste"
          symbol={anruf.video ? '🎥' : '📞'}
          titel={name}
          status={[protokoll, dauer ?? status].filter(Boolean).join(' · ')}
          stumm={anruf.stumm}
          hinweis={
            anruf.tonGesperrt ? { text: tr('🔊 Ton einschalten'), onClick: tonFreigeben } : null
          }
          onZurueck={() => verkleinern(false)}
          onStumm={imGespraech ? stummSchalten : undefined}
          onAuflegen={anruf.phase === 'vorbei' ? undefined : auflegen}
        />
        {bild.gross && (
          <MiniBild titel={name} onZurueck={() => verkleinern(false)}>
            <video ref={entferntVideoSetzen} autoPlay playsInline muted />
          </MiniBild>
        )}
      </>
    );
  }

  return (
    <div
      className={`anruf${zeigeVideo ? ' anruf-video' : ''}${anruf.phase === 'klingelt_ein' ? ' anruf-klingelt' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="anruf-titel"
      aria-describedby="anruf-status"
      onKeyDown={(ereignis) => {
        if (ereignis.key === 'Escape' && anruf.phase === 'klingelt_ein') ablehnen();
      }}
    >
      {zeigeVideo && bild.gross && (
        <video
          ref={entferntVideoSetzen}
          className={`anruf-fern${bild.gross === 'bildschirm' ? ' anruf-fern-bildschirm' : ''}`}
          autoPlay
          playsInline
          muted
          aria-label={
            bild.gross === 'bildschirm'
              ? tr('Bildschirm von {name}', { name })
              : tr('Video von {name}', { name })
          }
        />
      )}
      {zeigeVideo && bild.klein && (
        <video
          ref={lokalVideoSetzen}
          className={`anruf-eigen${
            bild.klein === 'bildschirm'
              ? ' anruf-eigen-bildschirm'
              : anruf.frontKamera
                ? ' anruf-spiegel'
                : ''
          }`}
          autoPlay
          playsInline
          muted
          aria-label={
            bild.klein === 'bildschirm'
              ? tr('Vorschau: dein geteilter Bildschirm')
              : tr('Eigenes Kamerabild')
          }
        />
      )}
      {anruf.phase !== 'klingelt_ein' && anruf.phase !== 'vorbei' && (
        <ZurAppKnopf onClick={() => verkleinern(true)} />
      )}
      <div className="anruf-kopf">
        {!bild.gross && (
          <Avatar
            name={name}
            id={anruf.gegenueber ?? 'anruf'}
            url={mitglied?.user.avatarUrl ?? null}
            size={96}
          />
        )}
        <h2 id="anruf-titel" className="anruf-name">
          {name}
        </h2>
        <p id="anruf-status" className="anruf-status" aria-live="polite" data-phase={anruf.phase}>
          {status}
          {dauer && (
            <>
              {' · '}
              <span className="anruf-dauer" aria-label={tr('Dauer {dauer}', { dauer })}>
                {dauer}
              </span>
            </>
          )}
        </p>
        {imGespraech && (teile || anruf.fernTeilt) && (
          <p className="anruf-teilt" data-testid="anruf-teilt">
            {teile
              ? tr('Du teilst deinen Bildschirm')
              : tr('{name} teilt den Bildschirm', { name })}
          </p>
        )}
        {imGespraech && anruf.teilenHinweis && (
          <p className="anruf-teilt" role="status">
            {anruf.teilenHinweis}
          </p>
        )}
        {imGespraech && (anruf.umzug || anruf.umzugHinweis) && (
          <p className="anruf-teilt" role="status" data-testid="anruf-umzug">
            {anruf.umzug ? tr('Konferenz wird aufgebaut …') : anruf.umzugHinweis}
          </p>
        )}
        {anruf.tonGesperrt && imGespraech && (
          <button type="button" className="btn btn-primary" onClick={tonFreigeben}>
            {tr('🔊 Ton einschalten')}
          </button>
        )}
        {tonText && (
          <p className="anruf-teilt" role="status" data-testid="anruf-ton">
            {tonText}
          </p>
        )}
        {anruf.phase === 'verbunden' && anruf.qualitaet && (
          <p className={`anruf-qualitaet anruf-qualitaet-${anruf.qualitaet}`}>
            <span aria-hidden="true">●</span> {QUALITAET_TEXT[anruf.qualitaet]}
          </p>
        )}
      </div>
      {anruf.phase === 'klingelt_ein' && (
        <div className="anruf-knoepfe">
          <button
            type="button"
            className="anruf-rund anruf-rot"
            onClick={ablehnen}
            aria-label={tr('Ablehnen')}
          >
            <span aria-hidden="true">✕</span>
            <span className="anruf-beschriftung">{tr('Ablehnen')}</span>
          </button>
          <button
            ref={annehmenRef}
            type="button"
            className="anruf-rund anruf-gruen"
            onClick={() => void annehmen()}
            aria-label={tr('Annehmen')}
          >
            <span aria-hidden="true">{anruf.video ? '🎥' : '📞'}</span>
            <span className="anruf-beschriftung">{tr('Annehmen')}</span>
          </button>
        </div>
      )}
      {anruf.phase === 'verbunden' && <UntertitelBand />}
      {(anruf.phase === 'waehlt' || anruf.phase === 'klingelt_aus' || imGespraech) && (
        <div className="anruf-knoepfe">
          {imGespraech && (
            <button
              type="button"
              className={`anruf-rund${anruf.stumm ? ' anruf-an' : ''}`}
              onClick={stummSchalten}
              aria-pressed={anruf.stumm}
              aria-label={tr('Stumm')}
            >
              <span aria-hidden="true">{anruf.stumm ? '🔇' : '🎙️'}</span>
              <span className="anruf-beschriftung">{tr('Stumm')}</span>
            </button>
          )}
          {imGespraech && anruf.video && (
            <button
              type="button"
              className={`anruf-rund${anruf.kameraAus ? ' anruf-an' : ''}`}
              onClick={kameraSchalten}
              aria-pressed={anruf.kameraAus}
              aria-label={tr('Kamera aus')}
            >
              <span aria-hidden="true">{anruf.kameraAus ? '🚫' : '📷'}</span>
              <span className="anruf-beschriftung">{tr('Kamera aus')}</span>
            </button>
          )}
          {imGespraech && anruf.video && (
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
          {anruf.phase === 'verbunden' &&
            (teilen.moeglich ? (
              <button
                type="button"
                className={`anruf-rund${teile ? ' anruf-an' : ''}`}
                onClick={() => void (teile ? bildschirmBeenden() : bildschirmTeilen())}
                aria-pressed={teile}
                aria-label={teile ? tr('Teilen beenden') : tr('Bildschirm teilen')}
                title={teile ? tr('Teilen beenden') : tr('Bildschirm teilen')}
              >
                <span aria-hidden="true">🖥️</span>
                <span className="anruf-beschriftung">{teile ? tr('Beenden') : tr('Teilen')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="anruf-rund anruf-aus"
                aria-disabled="true"
                aria-label={tr('Bildschirm teilen – {grund}', { grund: teilen.grund })}
                title={teilen.grund}
                data-tipp={teilen.grund}
                onClick={() => setTippOffen((offen) => !offen)}
              >
                <span aria-hidden="true">🖥️</span>
                <span className="anruf-beschriftung">{tr('Teilen')}</span>
              </button>
            ))}
          {imGespraech && lautsprecherWaehlbar() && (
            <button
              type="button"
              className={`anruf-rund${anruf.lautsprecher ? ' anruf-an' : ''}`}
              onClick={lautsprecherUmschalten}
              aria-pressed={anruf.lautsprecher}
              aria-label={tr('Lautsprecher')}
            >
              <span aria-hidden="true">🔊</span>
              <span className="anruf-beschriftung">{tr('Lautsprecher')}</span>
            </button>
          )}
          {anruf.phase === 'verbunden' && <RauschfilterKnopf onClick={rauschfilterSchalten} />}
          {anruf.phase === 'verbunden' && <MitschriftKnopf />}
          {anruf.phase === 'verbunden' && anruf.konferenzMoeglich && (
            <button
              type="button"
              className="anruf-rund"
              onClick={() => setDazu(true)}
              disabled={anruf.umzug}
              aria-label={tr('Person hinzufügen')}
            >
              <span aria-hidden="true">➕</span>
              <span className="anruf-beschriftung">{tr('Hinzufügen')}</span>
            </button>
          )}
          {tippOffen && !teilen.moeglich && (
            <p className="anruf-teilt anruf-tipp" role="status">
              {teilen.grund}
            </p>
          )}
          <button
            ref={auflegenRef}
            type="button"
            className="anruf-rund anruf-rot"
            onClick={auflegen}
            aria-label={tr('Auflegen')}
          >
            <span aria-hidden="true">✆</span>
            <span className="anruf-beschriftung">{tr('Auflegen')}</span>
          </button>
        </div>
      )}
      <DazuholenBlatt
        offen={dazu && anruf.phase === 'verbunden' && !anruf.umzug}
        onClose={() => setDazu(false)}
        schonDabei={anruf.gegenueber ? [anruf.gegenueber] : []}
        holen={(personen) =>
          ausAnrufDazuholen(anruf.anrufId ?? '', anruf.conversationId ?? '', personen)
        }
      />
    </div>
  );
}
