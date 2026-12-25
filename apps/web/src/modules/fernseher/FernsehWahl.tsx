import { LangText } from '../../components/LangText.js';
import { useEffect, useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { errorMessage } from '../media/helpers.js';
import { castGrund } from './cast.js';
import { CastKnopf } from './CastKnopf.js';
import { FernsehSheet } from './FernsehSheet.js';
import { SpiegelSheet } from './SpiegelSheet.js';
import {
  geraeteWaehlen,
  istVorbereitet,
  karteEinsetzen,
  kurzesVideoInChrome,
  streamFehler,
  wegFuer,
  type Verfuegbarkeit,
} from './streamen.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * „Auf den Fernseher" an einem Video – alle Wege auf einem Blatt.
 *
 * # Warum es dieses Blatt gibt
 *
 * Der 📺 an der Videoblase erschien nur, wenn der Browser einen Fernseher
 * gefunden hatte. Wer ein Android-Telefon und einen Fernseher ohne Google Cast
 * hat – das häufigste Wohnzimmer –, sah an seinen Videos nichts: keinen Knopf,
 * keinen Satz, keinen Hinweis auf den Code-Weg. Und Chrome sucht bei Videos
 * bis 15 Sekunden gar nicht erst, also fehlte der Knopf ausgerechnet an den
 * meisten Chat-Videos.
 *
 * Jetzt steht der 📺 immer da, und wo er nicht sofort streamen kann, öffnet er
 * dieses Blatt: der Weg mit einem Tipp (wenn es ihn gibt), der Code am
 * Fernseher, die Spiegelung des Telefons – und die Antwort auf „warum finde
 * ich meinen Fernseher nicht?".
 *
 * # Warum das Blatt beim Öffnen die Karte holt
 *
 * `prompt()` muss synchron im Klick laufen (siehe `streamen.ts`). Das Öffnen
 * dieses Blattes ist der Moment, in dem jemand „ich will auf den Fernseher"
 * sagt – also wird hier die Eintrittskarte geholt und eingesetzt, und der
 * Knopf „Fernseher wählen" darunter öffnet die Liste dann ohne Umweg.
 */
export function FernsehWahl({
  open,
  onClose,
  video,
  anhang,
  geraet,
  meldungVorher = '',
}: {
  open: boolean;
  onClose: () => void;
  video: HTMLVideoElement | null;
  anhang: AttachmentDto;
  geraet: Verfuegbarkeit;
  /** Was ein Tipp auf den 📺 eben ergeben hat – steht dann oben. */
  meldungVorher?: string;
}) {
  const weg = wegFuer(video);
  const kurz = kurzesVideoInChrome(video, anhang.durationMs);
  const cast = castGrund() === 'geht';
  const [bereit, setBereit] = useState(() => istVorbereitet(video));
  const [meldung, setMeldung] = useState(meldungVorher);
  const [erklaerung, setErklaerung] = useState(Boolean(meldungVorher));
  const [codeWeg, setCodeWeg] = useState(false);
  const [spiegeln, setSpiegeln] = useState(false);

  useEffect(() => {
    if (!open || !video || weg === null || kurz) return undefined;
    if (istVorbereitet(video)) {
      setBereit(true);
      return undefined;
    }
    let gilt = true;
    /*
     * Buch über die Karte führt `streamen.ts` selbst (Zeitpunkt, Ereignis am
     * Element) – der Knopf an der Blase erfährt es von dort, auch wenn dieses
     * Blatt schon zu ist, wenn die Karte ankommt. Hier geht es nur um den
     * Knopf „Fernseher wählen".
     */
    karteEinsetzen(video, anhang.id).then(
      () => {
        if (gilt) setBereit(istVorbereitet(video));
      },
      (fehler: unknown) => {
        if (gilt)
          setMeldung(
            errorMessage(fehler, tr('Die Karte für den Fernseher liess sich nicht holen.')),
          );
      },
    );
    return () => {
      gilt = false;
    };
  }, [open, video, weg, kurz, anhang.id]);

  /** Die Geräteliste – synchron im Klick, die Karte steht schon im Element. */
  const waehlen = () => {
    if (!video) return;
    setMeldung('');
    const beginn = performance.now();
    geraeteWaehlen(video).then(
      () => onClose(),
      (fehler: unknown) => {
        const auskunft = streamFehler(fehler, performance.now() - beginn);
        setMeldung(auskunft.text);
        if (auskunft.andereWege) setErklaerung(true);
      },
    );
  };

  const titel = anhang.fileName ?? tr('Dieses Video');

  return (
    <>
      <Sheet
        open={open && !codeWeg && !spiegeln}
        onClose={onClose}
        title={tr('Auf den Fernseher')}
        variant="modal"
      >
        <div className="stack fernseh-wahl">
          <section className="fw-weg">
            <h3 className="fw-titel">{tr('Mit einem Tipp')}</h3>
            {weg !== null && !kurz && (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={!bereit}
                  onClick={waehlen}
                >
                  {bereit ? tr('📺 Fernseher wählen') : tr('Wird vorbereitet …')}
                </button>
                <p className="tv-hinweis">
                  {geraet === 'ja'
                    ? tr('Ein Fernseher mit Google Cast bzw. AirPlay ist in Reichweite.')
                    : tr(
                        'Der Browser hat noch keinen Fernseher gemeldet – versuchen kannst du es trotzdem.',
                      )}
                </p>
              </>
            )}
            {kurz && (
              /*
               * Keine Schaltfläche, die still scheitert: Chrome bietet so kurze
               * Videos gar nicht erst an, und `prompt()` bräche wortlos ab.
               */
              <p className="tv-hinweis">
                {cast
                  ? tr(
                      'Chrome bietet Videos bis 15 Sekunden nicht zum Streamen an – auch sein eigenes Cast-Symbol fehlt dann. Mit Chromecast darunter geht es trotzdem. Sonst: Code am Fernseher oder das Telefon spiegeln.',
                    )
                  : tr(
                      'Chrome bietet Videos bis 15 Sekunden nicht zum Streamen an – auch sein eigenes Cast-Symbol fehlt dann. Sonst: Code am Fernseher oder das Telefon spiegeln.',
                    )}
              </p>
            )}
            {cast && <CastKnopf stuecke={[anhang.id]} was={titel} stil="leiste" />}
            {weg === null && !cast && (
              <p className="tv-hinweis">
                {tr(
                  'Dieser Browser kann nicht direkt auf einen Fernseher streamen – die Wege darunter gehen trotzdem.',
                )}
              </p>
            )}
            {meldung && (
              <p className="fw-meldung" role="status">
                {meldung}
              </p>
            )}
          </section>
          <section className="fw-weg">
            <h3 className="fw-titel">{tr('Code am Fernseher')}</h3>
            <p className="tv-hinweis">
              {tr(
                'Für jeden Fernseher mit Browser – Samsung, LG, Fire TV … Die Diashow läuft dort weiter, auch wenn das Telefon in der Tasche steckt.',
              )}
            </p>
            <button type="button" className="btn btn-block" onClick={() => setCodeWeg(true)}>
              {tr('Code am Fernseher')}
            </button>
          </section>
          <section className="fw-weg">
            <h3 className="fw-titel">{tr('Telefon spiegeln')}</h3>
            <p className="tv-hinweis">
              {tr(
                'Für Fernseher ohne Browser – Apple TV, Chromecast, Roku – über Smart View, „Übertragen" oder AirPlay. Das Video läuft mit Ton, in jedem Format, das das Telefon abspielt.',
              )}
            </p>
            <button type="button" className="btn btn-block" onClick={() => setSpiegeln(true)}>
              {tr('📱 Fernsehansicht zum Spiegeln')}
            </button>
          </section>
          <details
            className="fw-erklaerung"
            open={erklaerung}
            onToggle={(ereignis) => setErklaerung(ereignis.currentTarget.open)}
          >
            <summary>{tr('Kein Fernseher gefunden?')}</summary>
            <p>
              {trx(
                'Mit einem Tipp findet das Telefon nur Fernseher, die <b>Google Cast</b> (Chromecast, Google TV, einzelne Samsung und LG ab 2023/24) oder – auf dem iPhone – <b>AirPlay</b> verstehen, und nur im selben WLAN. Dass auf einem Fernseher YouTube läuft, heisst nicht, dass er eins von beiden kann.',
                { b: (x) => <strong>{x}</strong> },
              )}
            </p>
            <p>
              {trx(
                'Dann gehen die beiden anderen Wege: der <b>Code am Fernseher</b> auf jedem Gerät mit Browser, oder die <b>Spiegelung des Telefons</b> (Smart View, „Übertragen", AirPlay-Bildschirmsynchronisierung).',
                { b: (x) => <strong>{x}</strong> },
              )}
            </p>
            <LangText>
              {tr(
                'Findet der Fernseher das Video, spielt es aber nicht ab („Format nicht unterstützt"), liegt es am Format: Videos vom iPhone (HEVC) und Aufnahmen als WebM kann nicht jedes Gerät. Code-Weg und Spiegelung zeigen sie trotzdem.',
              )}
            </LangText>
          </details>
        </div>
      </Sheet>
      {codeWeg && (
        <FernsehSheet
          open
          onClose={() => setCodeWeg(false)}
          attachmentIds={[anhang.id]}
          ansicht={[anhang]}
          titel={tr('Auf den Fernseher')}
        />
      )}
      {spiegeln && <SpiegelSheet open onClose={() => setSpiegeln(false)} stuecke={[anhang]} />}
    </>
  );
}
