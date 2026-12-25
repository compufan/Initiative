import { LangText } from '../../components/LangText.js';
import { useEffect } from 'react';
import { formatBytes } from '@initiative/shared';
import {
  einstellen,
  kannErfassen,
  modellAbbrechen,
  modelleLaden,
  modellEntfernen,
  modellHolen,
  useGeheimIndex,
  wenigSpeicher,
  type ModellId,
} from '../../lib/geheimIndex/zustand.js';
import { netz } from '../../lib/geheimIndex/netz.js';
import { aktivesPaket, katalogLaden, useSpracheZuText } from '../../lib/spracheZuText.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';
import { tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';

const WOFUER: Record<ModellId, { name: string; wozu: string }> = {
  text: { name: tr('Texte nach Bedeutung'), wozu: tr('„Kostenvoranschlag“ findet auch „Angebot“') },
  bild: {
    name: tr('Bilder und Videos nach Bedeutung'),
    wozu: tr('„grüner Hut“ findet das Foto dazu'),
  },
};

const lauf = () => import('../../lib/geheimIndex/lauf.js');

function melden(fehler: unknown) {
  if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
  toast(fehler instanceof Error ? fehler.message : tr('Das hat nicht geklappt'), 'error');
}

/**
 * Verschlüsselte Dateien auf diesem Gerät erfassen: einschalten, Pause,
 * Fortschritt und die Suchmodelle (nur nach Tipp, mit Grösse).
 */
export default function GeheimIndexCard() {
  const s = useGeheimIndex();
  const sprache = useSpracheZuText();
  useEffect(() => {
    void modelleLaden();
    void katalogLaden();
  }, []);
  const hindernis = kannErfassen();
  const knapp = wenigSpeicher();
  const sprachmodell = aktivesPaket(sprache);
  const stand = s.stand;

  const los = () => void lauf().then((m) => (m.starten(), m.anstossen()));

  return (
    <KlappKarte
      titelId="prf-geheim-title"
      id="geheim-index"

      data-testid="geheim-index"
      titel={tr('Verschlüsselte Dateien erfassen')}
    >
      <LangText className="prf-hint">
        {tr(
          'Der Server kann verschlüsselte Dateien nicht lesen, also auch nicht nach ihrem Inhalt durchsuchen. Das kann dieses Gerät übernehmen: Es liest deine verschlüsselten Dateien (Dokumente, Scans, Fotos, mit Modell auch Bilder, Videos und Gesprochenes) und legt das Ergebnis verschlüsselt ab. Der Server sieht nur Zufallswerte je Wort und verschlüsselte Stücke – nie Text, Mitschrift oder Vektoren.',
        )}
      </LangText>
      {hindernis ? (
        <p className="prf-hint" role="note">
          {hindernis}
        </p>
      ) : (
        <>
          <Toggle
            label={tr('Verschlüsselte Dateien auf diesem Gerät erfassen')}
            description={tr(
              'Läuft nur, solange die App offen ist, und macht danach weiter. Lädt beim ersten Mal rund 6 MB zum Lesen von PDFs und Scans. Tresor und ausgenommene Dateien bleiben aussen vor.',
            )}
            checked={s.an}
            onChange={(an) => {
              einstellen({ an, pause: false, grund: null });
              if (an) los();
            }}
          />
          {s.an && (
            <div className="list-row" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ flex: 1 }} aria-live="polite" data-testid="geheim-stand">
                {stand
                  ? stand.gesamt === 0
                    ? tr('Keine verschlüsselten Dateien zu erfassen.')
                    : tr('Verschlüsselte Dateien erfassen: {fertig} von {gesamt}', {
                        fertig: stand.fertig,
                        gesamt: stand.gesamt,
                      })
                  : tr('Stand wird geholt …')}
                {stand && stand.gesamt > stand.fertig && (
                  <span className="prf-hint" style={{ display: 'block' }}>
                    {s.pause
                      ? tr('Pause.')
                      : s.laeuft
                        ? tr('Läuft gerade.')
                        : stand.hier === 0
                          ? tr(
                              'Den Rest erfasst das Gerät, das ihn hochgeladen hat. Bleibt es 7 Tage still oder wird es abgemeldet, übernimmt dieses.',
                            )
                          : tr('Geht gleich weiter.')}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="geheim-pause"
                onClick={() => {
                  einstellen({ pause: !s.pause, grund: null });
                  if (s.pause) los();
                }}
              >
                {s.pause ? tr('Weiter') : tr('Pause')}
              </button>
            </div>
          )}
          {s.an && s.grund && (
            <p className="prf-hint" role="alert">
              {s.grund}
            </p>
          )}
          {s.modelle && s.modelle.length > 0 && (
            <div className="stack">
              <h3 className="prf-block-title">{tr('Suchmodelle auf diesem Gerät')}</h3>
              <p className="prf-hint">
                {knapp
                  ? tr(
                      'Dieses Gerät hat zu wenig Arbeitsspeicher für die Suchmodelle. Gesucht wird im Wortlaut.',
                    )
                  : tr(
                      'Ohne Modell wird im Wortlaut gesucht. Lade sie vor dem Erfassen – schon Erfasstes bekommt die Bedeutung erst mit „Noch einmal erfassen“.',
                    )}
              </p>
              {!knapp && (
                <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {s.modelle.map((m) => {
                    const da = s.installiert.has(m.id);
                    const laedt = s.laden[m.id];
                    return (
                      <li
                        key={m.id}
                        className="list-row"
                        data-suchmodell={m.id}
                        style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                      >
                        <span style={{ flex: 1 }}>
                          {WOFUER[m.id].name}
                          <span className="prf-hint" style={{ display: 'block' }}>
                            {da
                              ? tr('{formatBytes} · {wozu} · auf dem Gerät', {
                                  formatBytes: formatBytes(m.groesse),
                                  wozu: WOFUER[m.id].wozu,
                                })
                              : `${formatBytes(m.groesse)} · ${WOFUER[m.id].wozu}`}
                          </span>
                        </span>
                        {laedt ? (
                          <>
                            <span className="prf-hint" aria-live="polite">
                              {Math.round((laedt.geladen / laedt.gesamt) * 100)} %
                            </span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => modellAbbrechen(m.id)}
                            >
                              {tr('Abbrechen')}
                            </button>
                          </>
                        ) : da ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void modellEntfernen(m.id).catch(melden)}
                          >
                            {tr('Entfernen')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void modellHolen(m.id).then(los).catch(melden)}
                          >
                            {tr('Modell laden ({formatBytes})', {
                              formatBytes: formatBytes(m.groesse),
                            })}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="prf-hint">
                {sprachmodell
                  ? tr(
                      'Gesprochenes in Aufnahmen und Videos (bis 30 Minuten) schreibt „{name}“ auf.',
                      { name: sprachmodell.name },
                    )
                  : tr(
                      'Für Gesprochenes lade oben unter „Sprachnachrichten als Text“ ein Sprachmodell.',
                    )}
              </p>
              {s.an && stand && stand.fertig > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void netz.neu(['text', 'bild', 'ton']).then(los).catch(melden)}
                >
                  {tr('Noch einmal erfassen')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </KlappKarte>
  );
}
