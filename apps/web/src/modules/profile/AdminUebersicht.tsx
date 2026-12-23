import { useCallback, useEffect, useState } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { uebersichtApi, type UebersichtDto } from '../../lib/uebersichtApi.js';
import { errorMessage } from './helpers.js';
import { DIENST_NAME, SICHERUNG_ART, ZUSTAND_TEXT, groesse, vorZeit } from './uebersichtFormat.js';
import './uebersicht.css';

/** So oft wird nachgeladen, solange die Seite offen und sichtbar ist. */
const TAKT_MS = 30_000;

/** Zustandszeichen: nie Farbe allein – immer Symbol und Wort dazu. */
const ZEICHEN: Record<string, string> = {
  ok: '✓',
  gestoert: '✗',
  fehlt: '✗',
  aus: '–',
  nichtEingerichtet: '–',
  unbekannt: '…',
};

function Zahl({ wert, label }: { wert: string | number; label: string }) {
  return (
    <div className="ueb-zahl">
      <strong>{typeof wert === 'number' ? wert.toLocaleString('de-DE') : wert}</strong>
      <span>{label}</span>
    </div>
  );
}

function Zustand({ zustand }: { zustand: string }) {
  return (
    <span className={`ueb-zustand is-${zustand}`}>
      <span aria-hidden="true">{ZEICHEN[zustand] ?? '•'}</span> {ZUSTAND_TEXT[zustand] ?? zustand}
    </span>
  );
}

/** Was jetzt Aufmerksamkeit braucht – oben, in Worten. */
function probleme(d: UebersichtDto): string[] {
  const liste: string[] = [];
  if (d.sicherung.zustand === 'fehlt')
    liste.push(`Letzte Sicherung ${vorZeit(d.sicherung.letzteAt)} – überfällig.`);
  if (d.sicherung.zustand === 'gestoert') liste.push('Die letzte Sicherung ist gescheitert.');
  const p = d.speicher.platte;
  if (p && p.prozent >= p.warnungAb) liste.push(`Platte zu ${p.prozent} % belegt.`);
  if (d.speicher.storageBox.eingerichtet && !d.speicher.storageBox.erreichbar)
    liste.push('Die Storage Box antwortet nicht.');
  for (const dienst of d.dienste) {
    if (dienst.zustand === 'gestoert')
      liste.push(`${DIENST_NAME[dienst.name] ?? dienst.name}: ${dienst.detail}.`);
  }
  if (d.fehler.error15min >= d.fehler.schwelle)
    liste.push(`${d.fehler.error15min} Fehler in den letzten 15 Minuten.`);
  return liste;
}

/**
 * Verwaltung → Übersicht: Nutzer, Speicher, Dienste, Sicherung, Fehler.
 *
 * Lädt alle 30 Sekunden nach, aber nur, solange der Tab sichtbar ist.
 * Fehlendes (keine Storage Box, alte Host-Skripte) steht als „nicht
 * eingerichtet“ da, nie als Fehler.
 */
export function AdminUebersicht() {
  const [daten, setDaten] = useState<UebersichtDto | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [laedt, setLaedt] = useState(false);

  const laden = useCallback(async () => {
    setLaedt(true);
    try {
      setDaten(await uebersichtApi.laden());
      setFehler(null);
    } catch (error) {
      setFehler(errorMessage(error, 'Übersicht konnte nicht geladen werden'));
    } finally {
      setLaedt(false);
    }
  }, []);

  useEffect(() => {
    void laden();
    const takt = window.setInterval(() => {
      if (document.visibilityState === 'visible') void laden();
    }, TAKT_MS);
    const sichtbar = () => {
      if (document.visibilityState === 'visible') void laden();
    };
    document.addEventListener('visibilitychange', sichtbar);
    return () => {
      window.clearInterval(takt);
      document.removeEventListener('visibilitychange', sichtbar);
    };
  }, [laden]);

  // Mit Instanzen sieht ein Instanz-Admin nur die Zahlen seiner Instanz –
  // Speicher, Dienste, Mail und Sicherung sind Sache der globalen Admins.
  const nurInstanz = (daten as { nurInstanz?: boolean } | null)?.nurInstanz === true;
  const offen = daten && !nurInstanz ? probleme(daten) : [];

  return (
    <section className="card stack" aria-labelledby="adm-ueb-title" data-testid="admin-uebersicht">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h2 className="prf-block-title" id="adm-ueb-title">
          Übersicht
        </h2>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={laedt}
          onClick={() => void laden()}
        >
          {laedt ? 'Lädt …' : 'Aktualisieren'}
        </button>
      </div>
      {fehler && <p className="prf-error">{fehler}</p>}
      {!daten ? (
        !fehler && <Spinner label="Übersicht wird geladen …" />
      ) : nurInstanz ? (
        <div className="ueb-zahlen">
          <Zahl wert={daten.nutzer.aktiv24h} label="aktiv (24 h)" />
          <Zahl wert={daten.nutzer.aktiv7d} label="aktiv (7 Tage)" />
          <Zahl wert={daten.nutzer.aktiv30d} label="aktiv (30 Tage)" />
          <Zahl wert={daten.nutzer.gesamt} label="Konten" />
          <Zahl wert={daten.nutzer.neu7d} label="neu (7 Tage)" />
          <Zahl wert={daten.nutzer.neu30d} label="neu (30 Tage)" />
        </div>
      ) : (
        <>
          <p className="prf-hint" aria-live="polite">
            Stand {new Date(daten.erstelltAt).toLocaleTimeString('de-DE')} · aktualisiert sich alle
            30 Sekunden
          </p>

          {offen.length > 0 ? (
            <div className="prf-note is-warn" role="status">
              <strong>Braucht Aufmerksamkeit</strong>
              <ul className="ueb-liste">
                {offen.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="prf-note is-ok">
              <strong>Alles im grünen Bereich</strong>
            </div>
          )}
          {daten.nutzer.alarmEmpfaenger === 0 && (
            <p className="prf-hint">
              Alarm-Mails erreichen gerade niemanden: Dafür braucht ein Admin eine bestätigte
              E-Mail-Adresse und den Schalter „Verwaltung“ unter Einstellungen → E-Mails.
            </p>
          )}

          <h3 className="ueb-titel">Nutzer</h3>
          <div className="ueb-zahlen">
            <Zahl wert={daten.nutzer.aktiv24h} label="aktiv (24 h)" />
            <Zahl wert={daten.nutzer.aktiv7d} label="aktiv (7 Tage)" />
            <Zahl wert={daten.nutzer.aktiv30d} label="aktiv (30 Tage)" />
            <Zahl wert={daten.nutzer.gesamt} label="Konten" />
            <Zahl wert={daten.nutzer.neu7d} label="neu (7 Tage)" />
            <Zahl wert={daten.nutzer.neu30d} label="neu (30 Tage)" />
          </div>

          <h3 className="ueb-titel">Speicher</h3>
          {daten.speicher.platte ? (
            <div className="stack" style={{ gap: 4 }}>
              <label className="prf-hint" htmlFor="ueb-platte">
                Platte des Servers: {groesse(daten.speicher.platte.belegtBytes)} belegt,{' '}
                {groesse(daten.speicher.platte.freiBytes)} frei ({daten.speicher.platte.prozent} %,
                Warnung ab {daten.speicher.platte.warnungAb} %)
              </label>
              <meter
                id="ueb-platte"
                className="ueb-meter"
                min={0}
                max={100}
                high={daten.speicher.platte.warnungAb}
                optimum={0}
                value={daten.speicher.platte.prozent}
              >
                {daten.speicher.platte.prozent} %
              </meter>
            </div>
          ) : (
            <p className="prf-hint">Plattenbelegung nicht lesbar.</p>
          )}
          <div className="ueb-zahlen">
            <Zahl
              wert={groesse(daten.speicher.warm.bytes)}
              label={`Server (warm) · ${daten.speicher.warm.anzahl.toLocaleString('de-DE')} Dateien`}
            />
            <Zahl
              wert={groesse(daten.speicher.fern.bytes)}
              label={`Storage Box (fern) · ${daten.speicher.fern.anzahl.toLocaleString('de-DE')} Dateien`}
            />
            <Zahl wert={groesse(daten.speicher.datenbankBytes)} label="Datenbank" />
          </div>
          <ul className="ueb-liste prf-hint">
            <li>
              Storage Box:{' '}
              {!daten.speicher.storageBox.eingerichtet
                ? 'nicht eingerichtet'
                : `${daten.speicher.storageBox.erreichbar ? 'erreichbar' : 'antwortet nicht'}${
                    daten.speicher.storageBox.freiBytes != null
                      ? ` · ${groesse(daten.speicher.storageBox.freiBytes)} frei von ${groesse(daten.speicher.storageBox.gesamtBytes)}`
                      : ''
                  }`}
            </li>
            {daten.speicher.storageBox.eingerichtet && (
              <li>
                Warteschlangen: {daten.speicher.wandert.anzahl} unterwegs zur Box
                {daten.speicher.auslagernBedarfBytes > 0 &&
                  ` · ${groesse(daten.speicher.auslagernBedarfBytes)} müssen ausgelagert werden`}
                {' · '}
                {daten.speicher.rueckholenKandidaten} zum Zurückholen vorgemerkt
              </li>
            )}
            <li>
              Angefangene Uploads: {daten.speicher.offen.anzahl} (
              {groesse(daten.speicher.offen.bytes)})
            </li>
          </ul>

          <h3 className="ueb-titel">Sicherung</h3>
          <p style={{ margin: 0 }}>
            <Zustand zustand={daten.sicherung.zustand} />
            {daten.sicherung.letzteAt && (
              <span className="prf-hint"> · letzte {vorZeit(daten.sicherung.letzteAt)}</span>
            )}
          </p>
          {daten.sicherung.zustand === 'nichtEingerichtet' && (
            <p className="prf-hint">
              {daten.sicherung.geheimnisGesetzt
                ? 'Noch keine erfolgreiche Sicherung gemeldet. Das neue backup.sh meldet auch Erfolge – bis es auf dem Server liegt, steht hier nichts.'
                : 'BETRIEB_GEHEIMNIS ist in der .env nicht gesetzt – ohne es kann backup.sh nichts melden.'}
            </p>
          )}
          {daten.sicherung.arten.length > 0 && (
            <ul className="ueb-liste prf-hint">
              {daten.sicherung.arten.map((art) => (
                <li key={art.art}>
                  {SICHERUNG_ART[art.art] ?? art.art}: zuletzt gelungen{' '}
                  {vorZeit(art.letzterErfolgAt)}
                  {art.letzterFehlschlagAt &&
                    ` · zuletzt gescheitert ${vorZeit(art.letzterFehlschlagAt)}${art.hinweis ? ` (${art.hinweis})` : ''}`}
                </li>
              ))}
            </ul>
          )}

          <h3 className="ueb-titel">Dienste</h3>
          <ul className="ueb-dienste">
            {daten.dienste.map((dienst) => (
              <li key={dienst.name}>
                <span>{DIENST_NAME[dienst.name] ?? dienst.name}</span>
                <Zustand zustand={dienst.zustand} />
                <span className="prf-hint">
                  {dienst.detail}
                  {dienst.zuletzt && ` · ${vorZeit(dienst.zuletzt)}`}
                </span>
              </li>
            ))}
          </ul>
          <p className="prf-hint">
            Mail-Warteschlange:{' '}
            {daten.mail.aktiv
              ? `${daten.mail.offen} offen (${daten.mail.faellig} fällig) · ${daten.mail.gesendet24h} gesendet, ${daten.mail.fehlgeschlagen24h} gescheitert in 24 h`
              : 'Mailversand nicht eingerichtet'}
            {daten.mail.drossel.length > 0 &&
              ` · gedrosselt: ${daten.mail.drossel.map((d) => d.schluessel).join(', ')}`}
          </p>

          <h3 className="ueb-titel">Fehler</h3>
          <p className="prf-hint">
            Letzte 24 h (höchstens seit dem Start): {daten.fehler.error} Fehler, {daten.fehler.warn}{' '}
            Warnungen. Alarm-Mail ab {daten.fehler.schwelle} Fehlern in 15 Minuten.
          </p>
          {daten.fehler.letzte.length > 0 && (
            <details>
              <summary>Letzte {daten.fehler.letzte.length} Meldungen</summary>
              <ul className="ueb-fehler">
                {daten.fehler.letzte.map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span className={`ueb-zustand ${e.stufe === 'ERROR' ? 'is-gestoert' : ''}`}>
                      {e.stufe}
                    </span>{' '}
                    <time dateTime={e.at}>{new Date(e.at).toLocaleString('de-DE')}</time>{' '}
                    <code>{e.ziel.replace(/^initiative_api::/, '')}</code> {e.text}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <p className="prf-hint">
            Version <code>{daten.version.slice(0, 12) || 'unbekannt'}</code> · läuft seit{' '}
            {new Date(daten.laeuftSeit).toLocaleString('de-DE')}
          </p>
        </>
      )}
    </section>
  );
}
