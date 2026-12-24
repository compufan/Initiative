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

const WOFUER: Record<ModellId, { name: string; wozu: string }> = {
  text: { name: 'Texte nach Bedeutung', wozu: '„Kostenvoranschlag“ findet auch „Angebot“' },
  bild: { name: 'Bilder und Videos nach Bedeutung', wozu: '„grüner Hut“ findet das Foto dazu' },
};

const lauf = () => import('../../lib/geheimIndex/lauf.js');

function melden(fehler: unknown) {
  if (fehler instanceof DOMException && fehler.name === 'AbortError') return;
  toast(fehler instanceof Error ? fehler.message : 'Das hat nicht geklappt', 'error');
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
    <section
      className="card stack"
      id="geheim-index"
      aria-labelledby="prf-geheim-title"
      data-testid="geheim-index"
    >
      <h2 className="prf-block-title" id="prf-geheim-title">
        Verschlüsselte Dateien erfassen
      </h2>
      <p className="prf-hint">
        Der Server kann verschlüsselte Dateien nicht lesen, also auch nicht nach ihrem Inhalt
        durchsuchen. Das kann dieses Gerät übernehmen: Es liest deine verschlüsselten Dateien
        (Dokumente, Scans, Fotos, mit Modell auch Bilder, Videos und Gesprochenes) und legt das
        Ergebnis verschlüsselt ab. Der Server sieht nur Zufallswerte je Wort und verschlüsselte
        Stücke – nie Text, Mitschrift oder Vektoren.
      </p>
      {hindernis ? (
        <p className="prf-hint" role="note">
          {hindernis}
        </p>
      ) : (
        <>
          <Toggle
            label="Verschlüsselte Dateien auf diesem Gerät erfassen"
            description="Läuft nur, solange die App offen ist, und macht danach weiter. Lädt beim ersten Mal rund 6 MB zum Lesen von PDFs und Scans. Tresor und ausgenommene Dateien bleiben aussen vor."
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
                    ? 'Keine verschlüsselten Dateien zu erfassen.'
                    : `Verschlüsselte Dateien erfassen: ${stand.fertig} von ${stand.gesamt}`
                  : 'Stand wird geholt …'}
                {stand && stand.gesamt > stand.fertig && (
                  <span className="prf-hint" style={{ display: 'block' }}>
                    {s.pause
                      ? 'Pause.'
                      : s.laeuft
                        ? 'Läuft gerade.'
                        : stand.hier === 0
                          ? 'Den Rest erfasst das Gerät, das ihn hochgeladen hat. Bleibt es 7 Tage still oder wird es abgemeldet, übernimmt dieses.'
                          : 'Geht gleich weiter.'}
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
                {s.pause ? 'Weiter' : 'Pause'}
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
              <h3 className="prf-block-title">Suchmodelle auf diesem Gerät</h3>
              <p className="prf-hint">
                {knapp
                  ? 'Dieses Gerät hat zu wenig Arbeitsspeicher für die Suchmodelle. Gesucht wird im Wortlaut.'
                  : 'Ohne Modell wird im Wortlaut gesucht. Lade sie vor dem Erfassen – schon Erfasstes bekommt die Bedeutung erst mit „Noch einmal erfassen“.'}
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
                            {formatBytes(m.groesse)} · {WOFUER[m.id].wozu}
                            {da ? ' · auf dem Gerät' : ''}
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
                              Abbrechen
                            </button>
                          </>
                        ) : da ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void modellEntfernen(m.id).catch(melden)}
                          >
                            Entfernen
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void modellHolen(m.id).then(los).catch(melden)}
                          >
                            Modell laden ({formatBytes(m.groesse)})
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="prf-hint">
                {sprachmodell
                  ? `Gesprochenes in Aufnahmen und Videos (bis 30 Minuten) schreibt „${sprachmodell.name}“ auf.`
                  : 'Für Gesprochenes lade oben unter „Sprachnachrichten als Text“ ein Sprachmodell.'}
              </p>
              {s.an && stand && stand.fertig > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void netz.neu(['text', 'bild', 'ton']).then(los).catch(melden)}
                >
                  Noch einmal erfassen
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
