import { useEffect, useMemo, useState } from 'react';
import { formatBytes } from '@initiative/shared';
import {
  browserSprachen,
  geraetMoeglich,
  leseZielEinstellung,
  schreibeZielEinstellung,
  sprachName,
  sprachenLaden,
  sprachpaketEntfernen,
  sprachpaketLaden,
  uebersetzenMoeglich,
  useUebersetzen,
  zielSprache,
  zielSprachen,
} from '../../lib/uebersetzen.js';
import { geraetFaehigkeit } from '../../lib/uebersetzen/geraet.js';
import { paarSchluessel, speicherStand, sprachpakete } from '../../lib/uebersetzen/pakete.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

/**
 * Übersetzen: Zielsprache und Sprachpakete für dieses Gerät.
 *
 * Die Sprachpakete sind der Weg, bei dem der Text das Gerät nicht verlässt.
 * Der Server übersetzt nur Sprachen, die es hier nicht gibt – die Liste
 * darunter sagt, welche das sind.
 */
export function UebersetzenCard() {
  const an = useUebersetzen(uebersetzenMoeglich);
  const state = useUebersetzen();
  const [gewaehlt, setGewaehlt] = useState<string | null>(() => leseZielEinstellung());
  const [stand, setStand] = useState<{ belegt: number; frei: number | null } | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    void sprachenLaden();
  }, []);

  const katalog = useMemo(() => state.katalog ?? [], [state.katalog]);
  useEffect(() => {
    void speicherStand(katalog, state.installiert).then(setStand);
  }, [katalog, state.installiert]);

  const geraet = geraetMoeglich(state);
  const pakete = useMemo(
    () =>
      sprachpakete(katalog)
        .map((paket) => ({ ...paket, name: sprachName(paket.code) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'de')),
    [katalog],
  );

  if (!an) return null;
  const ziele = zielSprachen(state);
  const automatisch = zielSprache(null, browserSprachen(), ziele);
  const geraetCodes = new Set(['en', ...pakete.map((p) => p.code)]);
  const nurServer = state.an
    ? (state.sprachen ?? [])
        .filter((s) => !geraetCodes.has(s.code) && !geraetCodes.has(s.code.split('-')[0]))
        .map((s) => sprachName(s.code, state.sprachen ?? []))
        .sort((a, b) => a.localeCompare(b, 'de'))
    : [];
  const sichtbarePakete = pakete.filter((p) =>
    `${p.name} ${p.code}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  async function laden(code: string) {
    try {
      await sprachpaketLaden(code);
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Laden hat nicht geklappt'), 'error');
    }
  }

  return (
    <section className="card stack" id="uebersetzen" aria-labelledby="prf-uebersetzen-title">
      <h2 className="prf-block-title" id="prf-uebersetzen-title">
        {tr('Übersetzen')}
      </h2>
      <p className="prf-hint">
        {state.an
          ? tr(
              '„Übersetzen“ im Menü einer Nachricht zeigt die Übersetzung unter dem Original. Mit einem Sprachpaket übersetzt dieses Gerät selbst – der Text verlässt es nicht. Sprachen ohne Paket übersetzt der eigene Server, nie ein fremder Dienst. Gilt nur für dieses Gerät.',
            )
          : tr(
              '„Übersetzen“ im Menü einer Nachricht zeigt die Übersetzung unter dem Original. Mit einem Sprachpaket übersetzt dieses Gerät selbst – der Text verlässt es nicht. Gilt nur für dieses Gerät.',
            )}
      </p>
      <div className="field">
        <label htmlFor="uebersetzen-ziel">{tr('Übersetzen in')}</label>
        <select
          id="uebersetzen-ziel"
          className="select"
          value={gewaehlt ?? ''}
          onChange={(event) => {
            const code = event.target.value || null;
            schreibeZielEinstellung(code);
            setGewaehlt(code);
          }}
        >
          <option value="">
            {tr('Automatisch ({sprachName})', {
              sprachName: sprachName(automatisch, state.sprachen ?? []),
            })}
          </option>
          {ziele.map((sprache) => (
            <option key={sprache.code} value={sprache.code}>
              {sprache.name}
            </option>
          ))}
        </select>
      </div>
      {state.geraet && !geraet && (
        <p className="prf-hint" role="note">
          {tr('Auf diesem Gerät geht Übersetzen nur über den Server: {grund}', {
            grund: geraetFaehigkeit().grund ?? tr('Die Sprachpakete sind nicht verfügbar.'),
          })}
        </p>
      )}
      {geraet && (
        <div className="stack" aria-label={tr('Sprachpakete')}>
          <h3 className="prf-block-title">{tr('Sprachpakete auf diesem Gerät')}</h3>
          <p className="prf-hint">
            {tr(
              'Übersetzt wird über Englisch: Für Irisch → Deutsch braucht es die Pakete beider Sprachen; Englisch ist immer dabei.{stand}',
              {
                stand:
                  stand &&
                  (stand.frei !== null
                    ? tr(' Belegt: {formatBytes} · frei im Browser: {formatBytes2}.', {
                        formatBytes: formatBytes(stand.belegt),
                        formatBytes2: formatBytes(stand.frei),
                      })
                    : tr(' Belegt: {formatBytes}.', { formatBytes: formatBytes(stand.belegt) })),
              },
            )}
          </p>
          <input
            className="input"
            type="search"
            placeholder={tr('Sprache suchen')}
            aria-label={tr('Sprache suchen')}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {sichtbarePakete.map((paket) => {
              const fertig = paket.paare.every((p) => state.installiert.has(paarSchluessel(p)));
              const teilweise =
                !fertig && paket.paare.some((p) => state.installiert.has(paarSchluessel(p)));
              const laeuft = state.laden[paket.code];
              const richtung =
                paket.paare.length === 1
                  ? paket.paare[0].von === 'en'
                    ? tr(' (nur aus dem Englischen)')
                    : tr(' (nur ins Englische)')
                  : '';
              return (
                <li
                  key={paket.code}
                  className="list-row"
                  data-sprachpaket={paket.code}
                  style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                >
                  <span style={{ flex: 1 }}>
                    {paket.name}
                    <span className="prf-hint">
                      {' '}
                      {fertig
                        ? tr('· {formatBytes}{richtung} · auf dem Gerät', {
                            formatBytes: formatBytes(paket.groesse),
                            richtung,
                          })
                        : teilweise
                          ? tr('· {formatBytes}{richtung} · unvollständig', {
                              formatBytes: formatBytes(paket.groesse),
                              richtung,
                            })
                          : `· ${formatBytes(paket.groesse)}${richtung}`}
                    </span>
                  </span>
                  {laeuft ? (
                    <span className="prf-hint" aria-live="polite">
                      {laeuft.gesamt ? Math.round((laeuft.geladen / laeuft.gesamt) * 100) : 0} %
                    </span>
                  ) : fertig || teilweise ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={tr('{name} entfernen', { name: paket.name })}
                      onClick={() => void sprachpaketEntfernen(paket.code)}
                    >
                      {tr('Entfernen')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={tr('{name} herunterladen', { name: paket.name })}
                      onClick={() => void laden(paket.code)}
                    >
                      {tr('Herunterladen')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {nurServer.length > 0 && (
        <p className="prf-hint">
          {tr(
            'Nur über den eigenen Server: {nurServer}. Dafür geht der Text an den Server dieser Gemeinschaft, nicht an Dritte.',
            { nurServer: nurServer.join(', ') },
          )}
        </p>
      )}
    </section>
  );
}
