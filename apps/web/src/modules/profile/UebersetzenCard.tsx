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
      toast(fehler instanceof Error ? fehler.message : 'Laden hat nicht geklappt', 'error');
    }
  }

  return (
    <section className="card stack" id="uebersetzen" aria-labelledby="prf-uebersetzen-title">
      <h2 className="prf-block-title" id="prf-uebersetzen-title">
        Übersetzen
      </h2>
      <p className="prf-hint">
        „Übersetzen“ im Menü einer Nachricht zeigt die Übersetzung unter dem Original. Mit einem
        Sprachpaket übersetzt dieses Gerät selbst – der Text verlässt es nicht.
        {state.an
          ? ' Sprachen ohne Paket übersetzt der eigene Server, nie ein fremder Dienst.'
          : ''}{' '}
        Gilt nur für dieses Gerät.
      </p>
      <div className="field">
        <label htmlFor="uebersetzen-ziel">Übersetzen in</label>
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
          <option value="">Automatisch ({sprachName(automatisch, state.sprachen ?? [])})</option>
          {ziele.map((sprache) => (
            <option key={sprache.code} value={sprache.code}>
              {sprache.name}
            </option>
          ))}
        </select>
      </div>

      {state.geraet && !geraet && (
        <p className="prf-hint" role="note">
          Auf diesem Gerät geht Übersetzen nur über den Server:{' '}
          {geraetFaehigkeit().grund ?? 'Die Sprachpakete sind nicht verfügbar.'}
        </p>
      )}

      {geraet && (
        <div className="stack" aria-label="Sprachpakete">
          <h3 className="prf-block-title">Sprachpakete auf diesem Gerät</h3>
          <p className="prf-hint">
            Übersetzt wird über Englisch: Für Irisch → Deutsch braucht es die Pakete beider
            Sprachen; Englisch ist immer dabei.
            {stand &&
              ` Belegt: ${formatBytes(stand.belegt)}${
                stand.frei !== null ? ` · frei im Browser: ${formatBytes(stand.frei)}` : ''
              }.`}
          </p>
          <input
            className="input"
            type="search"
            placeholder="Sprache suchen"
            aria-label="Sprache suchen"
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
                    ? ' (nur aus dem Englischen)'
                    : ' (nur ins Englische)'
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
                      · {formatBytes(paket.groesse)}
                      {richtung}
                      {fertig ? ' · auf dem Gerät' : teilweise ? ' · unvollständig' : ''}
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
                      aria-label={`${paket.name} entfernen`}
                      onClick={() => void sprachpaketEntfernen(paket.code)}
                    >
                      Entfernen
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={`${paket.name} herunterladen`}
                      onClick={() => void laden(paket.code)}
                    >
                      Herunterladen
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
          Nur über den eigenen Server: {nurServer.join(', ')}. Dafür geht der Text an den Server
          dieser Gemeinschaft, nicht an Dritte.
        </p>
      )}
    </section>
  );
}
