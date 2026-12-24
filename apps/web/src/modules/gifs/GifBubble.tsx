import { useEffect, useMemo, useState } from 'react';
import type { MessageRendererProps } from '../types.js';
import { useSession } from '../../state/session.js';
import { gifEinstellungenLaden, gifsGewuenscht, useGifs } from './giphy.js';
import { bewegungReduziert } from './bewegung.js';
import { tr } from '../../lib/sprache.js';

/**
 * Ein GIF im Verlauf – animiertes WebP (sonst stummes Schleifen-MP4) direkt von GIPHY.
 *
 * Direkt, weil GIPHY Proxys verbietet (siehe `modules/gifs.rs`). Deshalb
 * lädt die Blase NUR von selbst, wenn die Person die GIF-Suche nicht
 * abgeschaltet hat und der Server GIPHY eingerichtet hat. Sonst steht ein
 * Platzhalter da, und erst ein Tipp lädt – vorher erfährt GIPHY nichts.
 *
 * Bei „Bewegung reduzieren“ steht das Standbild, ein Tipp spielt ab.
 */
export function GifBubble({ message }: MessageRendererProps) {
  const gif = message.metadata?.gif;
  const einstellungen = useGifs((s) => s.einstellungen);
  const gewuenscht = useSession((s) => gifsGewuenscht(s.user));
  const vonSelbst = Boolean(einstellungen?.an) && gewuenscht;
  const [freigegeben, setFreigegeben] = useState(false);
  const reduziert = useMemo(bewegungReduziert, []);
  const [spielt, setSpielt] = useState(false);
  const [kaputt, setKaputt] = useState(false);
  const [art, setArt] = useState<'webp' | 'mp4'>(gif?.webp ? 'webp' : 'mp4');

  useEffect(() => {
    void gifEinstellungenLaden();
  }, []);

  if (!gif) return <div className="gif-fehlt">{tr('GIF nicht verfügbar')}</div>;

  const titel = gif.titel || 'GIF';
  const stil = { aspectRatio: `${gif.breite} / ${gif.hoehe}` };
  const laden = vonSelbst || freigegeben;

  if (kaputt) {
    return (
      <div className="gif-blase gif-fehlt" style={stil}>
        {tr('Dieses GIF ist bei GIPHY nicht mehr verfügbar')}
      </div>
    );
  }

  if (!laden) {
    return (
      <button
        type="button"
        className="gif-blase gif-platzhalter"
        style={stil}
        aria-label={tr('GIF „{titel}“ von GIPHY laden', { titel })}
        onClick={() => setFreigegeben(true)}
      >
        <span aria-hidden="true">🎞️</span>
        <span>{tr('GIF · Tippen lädt von GIPHY')}</span>
      </button>
    );
  }

  const abspielen = (
    <button
      type="button"
      className="gif-abspielen"
      aria-label={tr('GIF „{titel}“ abspielen', { titel })}
      onClick={() => setSpielt(true)}
    >
      ▶
    </button>
  );
  const marke = (
    <span className="gif-marke" lang="en">
      {tr('GIPHY')}
    </span>
  );

  // Animiertes WebP als Bild: läuft überall ohne Video-Codec (auch in
  // Chromium ohne H.264). Fällt es aus, springt das MP4 ein.
  if (art === 'webp' && gif.webp) {
    const stehen = reduziert && !spielt && gif.standbild;
    return (
      <div className="gif-blase" style={stil}>
        <img
          className="gif-video"
          src={stehen ? gif.standbild! : gif.webp}
          alt={titel}
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setArt('mp4')}
          onClick={reduziert && spielt ? () => setSpielt(false) : undefined}
        />
        {stehen && abspielen}
        {marke}
      </div>
    );
  }

  return (
    <div className="gif-blase" style={stil}>
      <video
        className="gif-video"
        src={gif.mp4}
        poster={gif.standbild ?? undefined}
        muted
        loop
        playsInline
        autoPlay={!reduziert || spielt}
        preload={reduziert && !spielt ? 'none' : 'auto'}
        aria-label={titel}
        onError={() => setKaputt(true)}
        onClick={(event) => {
          if (!reduziert) return;
          const element = event.currentTarget;
          if (element.paused) void element.play().catch(() => undefined);
          else element.pause();
          setSpielt(!element.paused);
        }}
      />
      {reduziert && !spielt && abspielen}
      {marke}
    </div>
  );
}
