import { useEffect, useMemo, useState } from 'react';
import { Screen } from '../../components/Screen.js';
import { Klappbar } from '../../components/Klappbar.js';
import { tr } from '../../lib/sprache.js';
import { REPO_URL } from './helpers.js';

/**
 * „Verwendete Software“ – die Nennung fremder Arbeit.
 *
 * # Warum es diese Seite gibt
 *
 * Weil fast jede der hier benutzten Lizenzen sie verlangt. MIT sagt es am
 * knappsten: „The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.“ Wer eine
 * Web-App ausliefert, verteilt Kopien – an jeden Besucher. Ohne diese Seite
 * war die App also formal im Unrecht, und zwar bei jedem einzelnen der hier
 * genannten Pakete.
 *
 * # Warum sie nachgeladen wird
 *
 * Die Liste ist 350 KB gross. Sie gehört nicht ins Bundle, das jeder beim
 * Start lädt, sondern hierher – abgeholt, wenn jemand sie sehen will.
 *
 * # Warum eher zu viel als zu wenig darin steht
 *
 * Die Liste entsteht aus dem Abhängigkeitsbaum, nicht aus einer Messung des
 * fertigen Bundles. Manches darin wird beim Bauen wegoptimiert und kommt nie
 * beim Nutzer an. Das ist Absicht: Jemanden zu nennen, dessen Code am Ende
 * nicht mitgeliefert wird, schadet niemandem – jemanden zu vergessen,
 * dessen Code mitgeliefert wird, ist ein Lizenzverstoss.
 */

interface Eintrag {
  name: string;
  version?: string;
  lizenz: string;
  urheber?: string;
  quelle?: string;
  hinweis?: string;
  beleg?: string;
  textId?: string;
}

interface Gruppe {
  teil: string;
  titel: string;
  eintraege: Eintrag[];
  fehlt?: string;
}

interface Liste {
  gruppen: Gruppe[];
  texte: Record<string, string>;
}

/** Die Liste entsteht beim Bauen und ist deutsch beschriftet. */
const TITEL: Record<string, string> = {
  web: tr('Im Browser'),
  wasm: tr('Fest in den Rechenwerken'),
  schrift: tr('Schriften'),
  daten: tr('Daten'),
  modell: tr('Modelle'),
  api: tr('Auf dem Server'),
};

const ERKLAERUNG: Record<string, string> = {
  web: tr('Läuft in deinem Browser und wird mit der App an dich ausgeliefert.'),
  wasm: tr(
    'Steckt fest einkompiliert in den Rechenwerken für die Bilderkennung – nicht als eigenes Paket, sondern als Teil zweier grosser WASM-Dateien.',
  ),
  modell: tr(
    'Die Modelle für Freistellen und Tiefenschärfe. Sie werden nur geladen, wenn du ein Verfahren zum ersten Mal benutzt, und rechnen danach in deinem Gerät.',
  ),
  api: tr(
    'Läuft auf dem Server. Dieses Programm wird an niemanden weitergegeben – die Nennung steht hier trotzdem, weil die Arbeit dieselbe ist.',
  ),
};

export function LizenzenScreen() {
  const [liste, setListe] = useState<Liste | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [suche, setSuche] = useState('');
  const [offen, setOffen] = useState<string | null>(null);

  useEffect(() => {
    let abgebrochen = false;
    void fetch('/lizenzen.json')
      .then((antwort) => {
        if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
        return antwort.json() as Promise<Liste>;
      })
      .then((daten) => {
        if (!abgebrochen) setListe(daten);
      })
      .catch(() => {
        if (!abgebrochen) setFehler(tr('Die Liste konnte gerade nicht geladen werden.'));
      });
    return () => {
      abgebrochen = true;
    };
  }, []);

  const gefiltert = useMemo(() => {
    if (!liste) return [];
    const wort = suche.trim().toLowerCase();
    if (!wort) return liste.gruppen;
    return liste.gruppen
      .map((gruppe) => ({
        ...gruppe,
        eintraege: gruppe.eintraege.filter(
          (eintrag) =>
            eintrag.name.toLowerCase().includes(wort) ||
            eintrag.lizenz.toLowerCase().includes(wort) ||
            (eintrag.urheber ?? '').toLowerCase().includes(wort),
        ),
      }))
      .filter((gruppe) => gruppe.eintraege.length > 0);
  }, [liste, suche]);

  const gesamt = liste?.gruppen.reduce((summe, gruppe) => summe + gruppe.eintraege.length, 0) ?? 0;

  return (
    <Screen title={tr('Verwendete Software')} back="/profil/einstellungen">
      <section className="card stack">
        <p className="prf-hint" style={{ margin: 0 }}>
          {tr(
            'Diese App steht auf fremder Arbeit. Was hier steht, ist die Nennung, die deren Lizenzen verlangen – mit Rechteinhaber, Lizenz und Herkunft. Tippe einen Eintrag an, um seinen Lizenztext zu lesen.',
          )}
        </p>
        <p className="prf-hint" style={{ margin: 0 }}>
          {tr(
            'Der eigene Quelltext von Initiative steht unter der MIT-Lizenz. Weil die Live-Untertitel TinyASR enthalten, wird die App als Ganzes unter der GNU General Public License 3.0 weitergegeben – ohne jede Gewährleistung. Du darfst sie benutzen, ansehen, ändern und unter denselben Bedingungen weitergeben.',
          )}{' '}
          {/* Muss bleiben: Die GPL verlangt den Weg zum Quelltext (docs/LIZENZEN.md). */}
          <a href={REPO_URL} target="_blank" rel="noreferrer noopener">
            {tr('Quelltext der App')}
          </a>
        </p>
        {liste && (
          <input
            className="input"
            type="search"
            placeholder={tr('Unter {gesamt} Einträgen suchen …', { gesamt })}
            value={suche}
            onChange={(änderung) => setSuche(änderung.target.value)}
            aria-label={tr('Verwendete Software durchsuchen')}
          />
        )}
      </section>
      {fehler && (
        <section className="card">
          <p className="prf-hint" style={{ margin: 0 }}>
            {fehler}
          </p>
        </section>
      )}
      {!liste && !fehler && (
        <section className="card">
          <p className="prf-hint" style={{ margin: 0 }}>
            {tr('Wird geladen …')}
          </p>
        </section>
      )}
      {gefiltert.map((gruppe) => (
        <section className="card stack" key={gruppe.teil}>
          <h2 className="prf-block-title">
            {TITEL[gruppe.teil] ?? gruppe.titel}
            <span className="badge">{gruppe.eintraege.length}</span>
          </h2>
          <p className="prf-hint" style={{ margin: 0 }}>
            {ERKLAERUNG[gruppe.teil]}
          </p>
          {gruppe.fehlt && (
            <p className="prf-hint" style={{ margin: 0 }}>
              {gruppe.fehlt}
            </p>
          )}
          <ul className="lzn-liste">
            {gruppe.eintraege.map((eintrag) => {
              const schluessel = `${gruppe.teil}/${eintrag.name}@${eintrag.version ?? ''}`;
              const auf = offen === schluessel;
              const text = eintrag.textId ? liste?.texte[eintrag.textId] : undefined;
              return (
                <li key={schluessel} className="lzn-zeile">
                  <button
                    type="button"
                    className="lzn-kopf"
                    aria-expanded={auf}
                    onClick={() => setOffen(auf ? null : schluessel)}
                  >
                    <span className="lzn-name">
                      {eintrag.name}
                      {eintrag.version && <span className="prf-hint">{eintrag.version}</span>}
                    </span>
                    <span className="badge">{eintrag.lizenz}</span>
                  </button>
                  <Klappbar auf={auf} onTreffer={() => setOffen(schluessel)}>
                    <div className="lzn-inhalt stack">
                      {eintrag.urheber && <p className="lzn-urheber">{eintrag.urheber}</p>}
                      {eintrag.hinweis && <p className="prf-hint">{eintrag.hinweis}</p>}
                      {eintrag.beleg && (
                        <p className="prf-hint">
                          {tr('Nachweis: {beleg}', { beleg: eintrag.beleg })}
                        </p>
                      )}
                      {eintrag.quelle && (
                        <a
                          className="prf-hint"
                          href={eintrag.quelle}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          {eintrag.quelle}
                        </a>
                      )}
                      {text ? (
                        <pre className="lzn-text">{text}</pre>
                      ) : (
                        <p className="prf-hint">
                          {tr(
                            'Kein Lizenztext beigelegt – die Lizenz {lizenz} gilt in ihrer veröffentlichten Fassung.',
                            { lizenz: eintrag.lizenz },
                          )}
                        </p>
                      )}
                    </div>
                  </Klappbar>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </Screen>
  );
}
