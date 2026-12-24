import { useEffect, useState, type ReactNode } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import {
  aktivesPaket,
  katalogLaden,
  nachrichtUmwandeln,
  spracheZuTextMoeglich,
  umwandelnAbbrechen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import { SttWahlBlatt, type SttWahlModus } from './SttWahlBlatt.js';
import { sttSprachName } from './SttSprachWahl.js';
import { mediaSrc } from './helpers.js';
import { validAccessToken } from '../../lib/api.js';
import { medienWeg } from '../../lib/medienWeg.js';
import { surfaceClass } from './MediaFrame.js';
import './spracheZuText.css';
import { tr } from '../../lib/sprache.js';

/**
 * Die Bytes der Sprachnachricht – mit Medien-Keks UND Zugangstoken. Der Keks
 * fehlt, wo App und API auf verschiedenen Stellen liegen; der Token gilt
 * immer (die Medienroute nimmt beides).
 */
async function tonHolen(attachment: AttachmentDto): Promise<ArrayBuffer> {
  try {
    const token = await validAccessToken();
    const antwort = await fetch(medienWeg(mediaSrc(attachment), 'bytes'), {
      credentials: 'include',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!antwort.ok) throw new Error(String(antwort.status));
    return await antwort.arrayBuffer();
  } catch {
    throw new Error(tr('Die Sprachnachricht ließ sich nicht laden.'));
  }
}

/**
 * „Als Text“ unter einer Sprachnachricht – umgewandelt auf diesem Gerät.
 *
 * Der Tipp öffnet das Wahlblatt (Modell und Sprache, {@link SttWahlBlatt});
 * fehlt das gewählte Modell, sagt es Name und Größe, bevor etwas geladen
 * wird. Unter einem fertigen Text geht „Nochmal mit anderem Modell“ – der
 * alte Text bleibt stehen, bis der neue da ist. Der Text bleibt nur auf
 * diesem Gerät.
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
  const auftrag = useSpracheZuText((s) => s.auftrag[messageId]);
  const stand = useSpracheZuText((s) => (auftrag ? s.laden[auftrag.paket] : undefined));
  const [versteckt, setVersteckt] = useState(false);
  const [blatt, setBlatt] = useState<SttWahlModus | null>(null);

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

  const modellName = (id: string) => katalog?.pakete.find((p) => p.id === id)?.name ?? null;
  const oeffnen = (modus: SttWahlModus) => {
    setVersteckt(false);
    setBlatt(modus);
  };
  const wahlBlatt = blatt && (
    <SttWahlBlatt
      messageId={messageId}
      daten={() => tonHolen(attachment)}
      absender={absender}
      modus={blatt}
      bisher={text}
      onClose={() => setBlatt(null)}
    />
  );
  const mitBlatt = (inhalt: ReactNode) => (
    <>
      {inhalt}
      {wahlBlatt}
    </>
  );
  /** Der bisherige Text, solange ein neuer entsteht. */
  const alterText = text && auftrag?.erneut && (
    <p className="stt-text" data-testid="stt-text">
      {text.text || tr('(Nichts Verständliches erkannt.)')}
    </p>
  );

  if (auftrag?.phase === 'laden') {
    const prozent = stand?.gesamt ? Math.round((stand.geladen / stand.gesamt) * 100) : 0;
    return mitBlatt(
      <div className={surfaceClass('stt-feld', isMine)} aria-live="polite">
        {alterText}
        <div className="stt-zeile">
          <span className="stt-hinweis">
            {tr('{modellName} wird geladen … {prozent} %', {
              modellName: modellName(auftrag.paket) ?? tr('Sprachmodell'),
              prozent,
            })}
          </span>
          <button type="button" className="stt-knopf" onClick={() => umwandelnAbbrechen(messageId)}>
            {tr('Abbrechen')}
          </button>
        </div>
        <div
          className="stt-leiste"
          role="progressbar"
          aria-label={tr('Sprachmodell laden')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={prozent}
        >
          <span style={{ width: `${Math.max(4, prozent)}%` }} />
        </div>
      </div>,
    );
  }

  if (lauf) {
    const prozent = Math.round(lauf.anteil * 100);
    const mit = auftrag ? modellName(auftrag.paket) : null;
    const was =
      lauf.phase === 'entpacken'
        ? tr('Sprachnachricht wird vorbereitet …')
        : lauf.phase === 'laden'
          ? tr('Sprachmodell wird gestartet …')
          : alterText
            ? tr('Wird neu umgewandelt{wert} … {prozent} %', {
                wert: mit ? ` (${mit})` : '',
                prozent,
              })
            : tr('Wird auf diesem Gerät umgewandelt{wert} … {prozent} %', {
                wert: mit ? ` (${mit})` : '',
                prozent,
              });
    return mitBlatt(
      <div className={surfaceClass('stt-feld', isMine)} aria-live="polite">
        {alterText}
        <div className="stt-zeile">
          <span className="stt-hinweis">{was}</span>
          <button type="button" className="stt-knopf" onClick={() => umwandelnAbbrechen(messageId)}>
            {tr('Abbrechen')}
          </button>
        </div>
        <div
          className="stt-leiste"
          role="progressbar"
          aria-label={tr('Umwandlung')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={prozent}
        >
          <span style={{ width: `${Math.max(4, prozent)}%` }} />
        </div>
        {!alterText && lauf.text && <p className="stt-text is-vorlaeufig">{lauf.text}</p>}
      </div>,
    );
  }

  if (text && !versteckt) {
    const von = modellName(text.paket);
    return mitBlatt(
      <div className={surfaceClass('stt-feld', isMine)}>
        <p className="stt-text" data-testid="stt-text">
          {text.text || tr('(Nichts Verständliches erkannt.)')}
        </p>
        {fehler && (
          <p className="stt-hinweis is-fehler" role="alert">
            {fehler}
          </p>
        )}
        <span className="stt-hinweis" data-testid="stt-herkunft">
          {tr('Auf diesem Gerät erkannt · {sttSprachName}{wert}', {
            sttSprachName: sttSprachName(text.sprache),
            wert: von ? ` · ${von}` : '',
          })}
        </span>
        <div className="stt-zeile">
          <button
            type="button"
            className="stt-knopf"
            aria-haspopup="dialog"
            onClick={() => oeffnen('modell')}
          >
            {tr('Nochmal mit anderem Modell')}
          </button>
          <button
            type="button"
            className="stt-knopf"
            aria-haspopup="dialog"
            onClick={() => oeffnen('sprache')}
          >
            {tr('Andere Sprache')}
          </button>
          <button type="button" className="stt-knopf" onClick={() => setVersteckt(true)}>
            {tr('Ausblenden')}
          </button>
        </div>
      </div>,
    );
  }

  return mitBlatt(
    <div className="stt-aussen">
      {fehler && (
        <p className="stt-hinweis is-fehler" role="alert">
          {fehler}
        </p>
      )}
      <button
        type="button"
        className={surfaceClass('stt-als-text', isMine)}
        aria-label={tr('Sprachnachricht als Text anzeigen')}
        aria-haspopup={text ? undefined : 'dialog'}
        onClick={() => (text ? setVersteckt(false) : oeffnen('neu'))}
      >
        {tr('Als Text')}
      </button>
    </div>,
  );
}
