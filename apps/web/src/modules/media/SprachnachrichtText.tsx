import { useEffect, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import type { AttachmentDto } from '@initiative/shared';
import {
  absenderSprache,
  aktivesPaket,
  katalogLaden,
  nachrichtUmwandeln,
  paketLaden,
  paketLadenAbbrechen,
  spracheZuTextMoeglich,
  transkriptVerwerfen,
  umwandelnAbbrechen,
  useSpracheZuText,
  vorgeschlagenesPaket,
  wahlZeigen,
} from '../../lib/spracheZuText.js';
import { sttFaehigkeit } from '../../lib/spracheZuText/geraet.js';
import { SttSprachWahl, sttSprachName } from './SttSprachWahl.js';
import { mediaSrc } from './helpers.js';
import { validAccessToken } from '../../lib/api.js';
import { surfaceClass } from './MediaFrame.js';
import './spracheZuText.css';

/**
 * Die Bytes der Sprachnachricht – mit Medien-Keks UND Zugangstoken. Der Keks
 * fehlt, wo App und API auf verschiedenen Stellen liegen; der Token gilt
 * immer (die Medienroute nimmt beides).
 */
async function tonHolen(attachment: AttachmentDto): Promise<ArrayBuffer> {
  try {
    const token = await validAccessToken();
    const antwort = await fetch(`${mediaSrc(attachment)}/bytes`, {
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!antwort.ok) throw new Error(String(antwort.status));
    return await antwort.arrayBuffer();
  } catch {
    throw new Error('Die Sprachnachricht ließ sich nicht laden.');
  }
}

/**
 * „Als Text“ unter einer Sprachnachricht – umgewandelt auf diesem Gerät.
 *
 * Fehlt das Modell, fragt die Blase erst (Name und Größe), bevor etwas
 * geladen wird. Der Text bleibt nur auf diesem Gerät.
 */
export function SprachnachrichtText({
  messageId,
  attachment,
  isMine,
  absender,
}: {
  messageId: string;
  attachment: AttachmentDto;
  isMine: boolean;
  /** Wer sie geschickt hat – dessen Sprache merkt sich das Gerät. */
  absender?: string | null;
}) {
  const katalog = useSpracheZuText((s) => s.katalog);
  const installiert = useSpracheZuText((s) => s.installiert);
  const einstellung = useSpracheZuText((s) => s.einstellung);
  const text = useSpracheZuText((s) => s.texte[messageId]);
  const lauf = useSpracheZuText((s) => s.laeuft[messageId]);
  const fehler = useSpracheZuText((s) => s.fehler[messageId]);
  const wahl = useSpracheZuText((s) => !!s.wahl[messageId]);
  const laden = useSpracheZuText((s) => s.laden);
  const [versteckt, setVersteckt] = useState(false);
  const [sprache, setSprache] = useState(() => absenderSprache(absender) ?? einstellung.sprache);
  /** Hat die Person die Sprache hier selbst gewählt? Dann gilt sie fest. */
  const [gewaehlt, setGewaehlt] = useState(false);

  useEffect(() => {
    void katalogLaden();
  }, []);

  const lage = { katalog, installiert, einstellung };
  const moeglich = spracheZuTextMoeglich(lage);
  const paket = aktivesPaket(lage);

  // Automatisch: nur fremde Nachrichten, nur mit Modell, nur einmal.
  const auto = moeglich && einstellung.auto && !!paket && !isMine;
  useEffect(() => {
    if (auto && !text && !lauf && !fehler) {
      void nachrichtUmwandeln(messageId, () => tonHolen(attachment), { absender });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, messageId]);

  if (!moeglich) return null;

  /** Ohne Sprache: Vorgabe bzw. gemerkte Sprache, mit Horchen. Mit: genau diese. */
  const starten = (code?: string) => {
    setVersteckt(false);
    void nachrichtUmwandeln(messageId, () => tonHolen(attachment), {
      absender,
      sprache: code,
    });
  };

  if (lauf) {
    const prozent = Math.round(lauf.anteil * 100);
    const was =
      lauf.phase === 'entpacken'
        ? 'Sprachnachricht wird vorbereitet …'
        : lauf.phase === 'laden'
          ? 'Sprachmodell wird gestartet …'
          : `Wird auf diesem Gerät umgewandelt … ${prozent} %`;
    return (
      <div className={surfaceClass('stt-feld', isMine)} aria-live="polite">
        <div className="stt-zeile">
          <span className="stt-hinweis">{was}</span>
          <button type="button" className="stt-knopf" onClick={() => umwandelnAbbrechen(messageId)}>
            Abbrechen
          </button>
        </div>
        <div
          className="stt-leiste"
          role="progressbar"
          aria-label="Umwandlung"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={prozent}
        >
          <span style={{ width: `${Math.max(4, prozent)}%` }} />
        </div>
        {lauf.text && <p className="stt-text is-vorlaeufig">{lauf.text}</p>}
      </div>
    );
  }

  if (wahl) {
    const vorschlag = paket ?? vorgeschlagenesPaket(lage);
    const ladend = vorschlag ? laden[vorschlag.id] : undefined;
    const warnung = sttFaehigkeit().warnung;
    const losLaden = async () => {
      if (!vorschlag) return;
      try {
        await paketLaden(vorschlag.id);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        useSpracheZuText.setState((s) => ({
          fehler: {
            ...s.fehler,
            [messageId]: e instanceof Error ? e.message : 'Laden hat nicht geklappt.',
          },
        }));
        wahlZeigen(messageId, false);
        return;
      }
      if (aktivesPaket(useSpracheZuText.getState())) starten(gewaehlt ? sprache : undefined);
    };
    return (
      <div className={surfaceClass('stt-feld', isMine)} data-testid="stt-wahl">
        {!paket && vorschlag && (
          <p className="stt-hinweis">
            Dafür braucht dieses Gerät einmal das Sprachmodell <strong>{vorschlag.name}</strong> (
            {formatBytes(vorschlag.groesse)}). Es kommt von eurem eigenen Server und bleibt hier;
            die Sprachnachricht verlässt das Gerät nicht.
          </p>
        )}
        {warnung && (
          <p className="stt-hinweis" role="note">
            {warnung}
          </p>
        )}
        <SttSprachWahl
          id={`stt-sprache-${messageId}`}
          wert={sprache}
          onWahl={(code) => {
            setSprache(code);
            setGewaehlt(true);
          }}
        />
        {ladend ? (
          <div className="stt-zeile" aria-live="polite">
            <span className="stt-hinweis">
              Lädt … {ladend.gesamt ? Math.round((ladend.geladen / ladend.gesamt) * 100) : 0} %
            </span>
            <button
              type="button"
              className="stt-knopf"
              onClick={() => vorschlag && paketLadenAbbrechen(vorschlag.id)}
            >
              Abbrechen
            </button>
          </div>
        ) : (
          <div className="stt-zeile">
            <button
              type="button"
              className="stt-knopf is-haupt"
              onClick={() => (paket ? starten(gewaehlt ? sprache : undefined) : void losLaden())}
            >
              {paket ? 'Umwandeln' : 'Modell laden und umwandeln'}
            </button>
            <button
              type="button"
              className="stt-knopf"
              onClick={() => wahlZeigen(messageId, false)}
            >
              Abbrechen
            </button>
          </div>
        )}
      </div>
    );
  }

  if (text && !versteckt) {
    return (
      <div className={surfaceClass('stt-feld', isMine)}>
        <p className="stt-text" data-testid="stt-text">
          {text.text || '(Nichts Verständliches erkannt.)'}
        </p>
        <div className="stt-zeile">
          <span className="stt-hinweis">
            Auf diesem Gerät erkannt · {sttSprachName(text.sprache)}
          </span>
          <button
            type="button"
            className="stt-knopf"
            onClick={() => {
              transkriptVerwerfen(messageId);
              setSprache(text.sprache);
              wahlZeigen(messageId, true);
            }}
          >
            Andere Sprache
          </button>
          <button type="button" className="stt-knopf" onClick={() => setVersteckt(true)}>
            Ausblenden
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="stt-aussen">
      {fehler && (
        <p className="stt-hinweis is-fehler" role="alert">
          {fehler}
        </p>
      )}
      <button
        type="button"
        className={surfaceClass('stt-als-text', isMine)}
        aria-label="Sprachnachricht als Text anzeigen"
        onClick={() => {
          if (text) setVersteckt(false);
          else if (paket && !fehler) starten();
          else wahlZeigen(messageId, true);
        }}
      >
        Als Text
      </button>
    </div>
  );
}
