import { useEffect } from 'react';
import { formatBytes } from '@initiative/shared';
import { LangText } from '../../components/LangText.js';
import { Sheet } from '../../components/Sheet.js';
import { paketLadenAbbrechen, useSpracheZuText } from '../../lib/spracheZuText.js';
import { wlanHinweis, type Verbindung } from '../../lib/spracheZuText/wahl.js';
import { sprachenLaden, useUebersetzen } from '../../lib/uebersetzen.js';
import { tr } from '../../lib/sprache.js';
import { useUeberAnruf } from '../gruppenanruf/ueberAnruf.js';
import { SttSprachWahl, sttSprachName } from '../media/SttSprachWahl.js';
import {
  bittbare,
  blattZeigen,
  kleineresModell,
  kleineresMoeglich,
  kurzMoeglich,
  meineSprache,
  mitServer,
  modellBereitstellen,
  modellHolen,
  protokollBeenden,
  protokollStarten,
  protokollZurueckziehen,
  serverPruefen,
  spracheWaehlen,
  trotzdemWeiter,
  umUntertitelBitten,
  untertitelAusschalten,
  untertitelEinschalten,
  untertitelZeigen,
  fensterBeiseite,
  useMitschrift,
} from './mitschrift.js';
import { istLive, type AnrufPaket } from './modell.js';
import { leseSprachen, useUntertitelSprache, zielWaehlen } from './uebersetzung.js';

const namen = (liste: { name: string }[]) => liste.map((p) => p.name).join(', ');

/** Der rechtliche Hintergrund, eingeklappt – das Nötige steht darüber offen. */
export function RechtText({ server = false }: { server?: boolean }) {
  return (
    <LangText className="prf-hint" testId="protokoll-recht">
      {tr(
        'Warum alle gefragt werden: Ein vertrauliches Gespräch heimlich aufzunehmen ist in Deutschland strafbar (§ 201 StGB), und was jemand sagt, gehört zu den personenbezogenen Daten (DSGVO). Hier wird kein Ton gespeichert, nur Text mitgeschrieben – trotzdem geschieht das nur mit der Einwilligung aller (Art. 6 Abs. 1 lit. a DSGVO). Sie ist freiwillig, wer Nein sagt, bleibt ganz normal im Anruf. Jede Person kann sie im laufenden Anruf jederzeit zurückziehen und die eigenen Zeilen aus dem Entwurf löschen lassen. Der Entwurf liegt nur im Arbeitsspeicher des Geräts, das das Protokoll begonnen hat; wird er nicht in den Chat gestellt, ist er weg.',
      )}
      {server &&
        ` ${tr(
          'Mit dem Server: Jedes Gerät schickt nur die eigene Stimme, nur während das Protokoll läuft und nur, solange alle, die im Anruf sind, auch dem zugestimmt haben. Unser Server wandelt den Satz um, schickt den Text an dasselbe Gerät zurück und speichert weder Ton noch Text. In verschlüsselten Anrufen gibt es das nicht. „Nur auf den Geräten“ hat keinen Nachteil für dich, das Protokoll wird nur etwas ungenauer.',
        )}`}
    </LangText>
  );
}

/** Wie die Erkennung heisst: Whisper mit Namen, TinyASR nach der Sprache. */
function modellName(paket: AnrufPaket, sprache: string): string {
  return istLive(paket)
    ? tr('Live-Erkennung {sprache}', { sprache: sttSprachName(sprache) })
    : paket.name;
}

function ModellTeil() {
  const modell = useMitschrift((s) => s.modell);
  const sprache = useMitschrift((s) => s.sprache);
  const laden = useSpracheZuText((s) =>
    modell.art === 'laedt' ? s.laden[modell.paket.id] : undefined,
  );
  if (modell.art === 'geht-nicht') {
    return (
      <p className="mts-warnung" role="alert">
        {tr('Mitschreiben geht auf diesem Gerät nicht: {grund}', { grund: modell.grund })}
      </p>
    );
  }
  if (modell.art === 'fehlt') {
    const verbindung = (navigator as Navigator & { connection?: Verbindung }).connection;
    const wlan = wlanHinweis(modell.paket.groesse, verbindung);
    return (
      <div className="stack" data-testid="mitschrift-modell-fehlt">
        <p className="prf-hint">
          {tr(
            'Dafür braucht dieses Gerät einmal die Spracherkennung „{name}“ ({groesse}). Sie bleibt danach auf dem Gerät.',
            {
              name: modellName(modell.paket, meineSprache(sprache)),
              groesse: formatBytes(modell.paket.groesse),
            },
          )}
          {wlan ? ` ${wlan}` : ''}
        </p>
        {modell.fehler && (
          <p className="mts-warnung" role="alert">
            {modell.fehler}
          </p>
        )}
        <button type="button" className="btn btn-primary" onClick={() => void modellHolen()}>
          {tr('Herunterladen ({groesse})', { groesse: formatBytes(modell.paket.groesse) })}
        </button>
      </div>
    );
  }
  if (modell.art === 'laedt') {
    return (
      <div className="row mts-reihe">
        <p className="prf-hint" role="status">
          {laden
            ? tr('Lädt … {geladen} von {gesamt}', {
                geladen: formatBytes(laden.geladen),
                gesamt: formatBytes(laden.gesamt),
              })
            : tr('Lädt …')}
        </p>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => paketLadenAbbrechen(modell.paket.id)}
        >
          {tr('Abbrechen')}
        </button>
      </div>
    );
  }
  if (modell.art === 'startet') {
    return (
      <p className="prf-hint" role="status">
        {tr('Die Spracherkennung startet …')}
      </p>
    );
  }
  return null;
}

function EigeneStimme() {
  const s = useMitschrift();
  return (
    <section className="stack">
      <label className="mts-schalter">
        <input
          type="checkbox"
          checked={s.an}
          onChange={(e) => (e.target.checked ? untertitelEinschalten() : untertitelAusschalten())}
        />
        <span>
          <strong>{tr('Untertitel für meine Stimme')}</strong>
          <small>
            {tr(
              'Dein Gerät schreibt mit, was du sagst, und schickt nur den Text an alle im Anruf. Ist das Mikrofon stumm, wird nichts mitgeschrieben.',
            )}
          </small>
        </span>
      </label>
      {(s.an || s.protokoll?.meineAntwort === 'ja') && <ModellTeil />}
      {s.an && s.modell.art === 'bereit' && (
        <p className="prf-hint" role="status" data-testid="untertitel-laeuft">
          {istLive(s.modell.paket)
            ? tr('Läuft. Die Wörter erscheinen schon, während du sprichst.')
            : tr('Läuft. Ein Satz erscheint, sobald du eine kleine Pause machst.')}
        </p>
      )}
      {s.fehler && (
        <p className="mts-warnung" role="alert">
          {s.fehler}
        </p>
      )}
      {s.zuLangsam !== null && (
        <div className="mts-warnung stack" role="alert" data-testid="mitschrift-langsam">
          <p>
            {tr(
              'Dieses Gerät ist zu langsam, um live mitzuschreiben: Für eine Sekunde Sprache rechnet es etwa {zeit} Sekunden. Manche Sätze fehlen deshalb (dann steht dort „[…]“).',
              { zeit: s.zuLangsam.toLocaleString(undefined, { maximumFractionDigits: 1 }) },
            )}
          </p>
          <div className="row mts-reihe">
            {s.an && (
              <button type="button" className="btn btn-primary" onClick={untertitelAusschalten}>
                {tr('Untertitel ausschalten')}
              </button>
            )}
            {kleineresMoeglich() && (
              <button type="button" className="btn" onClick={() => void kleineresModell()}>
                {tr('Kleineres Modell nehmen')}
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={trotzdemWeiter}>
              {tr('Trotzdem weiter')}
            </button>
          </div>
        </div>
      )}
      {s.modell.art === 'bereit' && s.modell.paket.id === 'whisper-tiny' && s.sprache !== 'en' && (
        <p className="prf-hint">
          {tr(
            'Dieses kleine Modell versteht Deutsch und viele andere Sprachen nur grob. Genauer ist „Whisper Base“ in den Einstellungen.',
          )}
        </p>
      )}
      <SttSprachWahl
        id="mitschrift-sprache"
        label={tr('Ich spreche')}
        wert={s.sprache}
        onWahl={spracheWaehlen}
      />
      {s.sprache === 'auto' && s.modell.art === 'bereit' && istLive(s.modell.paket) && (
        <p className="prf-hint">
          {tr('Live geht es nur in einer festen Sprache, gerade: {sprache}.', {
            sprache: sttSprachName(meineSprache(s.sprache)),
          })}
        </p>
      )}
    </section>
  );
}

function Lesen() {
  const s = useMitschrift();
  const { ziel } = useUntertitelSprache();
  // Neu zeichnen, sobald der Katalog der Sprachpakete da ist.
  useUebersetzen((u) => u.katalog);
  const personen = s.lage?.personen ?? [];
  const mit = personen.filter((p) => s.kennt[p.userId]?.an);
  const alt = personen.filter((p) => !s.kennt[p.userId]);
  const gefragt = personen.filter((p) => s.gebeten[p.userId] === 'offen');
  const nein = personen.filter((p) => s.gebeten[p.userId] === 'nein');
  const fragen = bittbare(s);
  const sprachen = leseSprachen();
  return (
    <section className="stack">
      <h3>{tr('Untertitel der anderen')}</h3>
      <p className="prf-hint">
        {mit.length > 0
          ? tr('Eingeschaltet: {namen}', { namen: namen(mit) })
          : tr('Noch niemand hat Untertitel für die eigene Stimme eingeschaltet.')}
        {gefragt.length > 0 && ` ${tr('Gefragt: {namen}.', { namen: namen(gefragt) })}`}
        {nein.length > 0 && ` ${tr('Möchte nicht: {namen}.', { namen: namen(nein) })}`}
        {alt.length > 0 &&
          ` ${tr('Noch keine Antwort, vielleicht eine ältere Fassung der App: {namen}.', { namen: namen(alt) })}`}
      </p>
      {fragen.length > 0 && (
        <button type="button" className="btn" onClick={umUntertitelBitten}>
          {tr('Um Untertitel bitten')}
        </button>
      )}
      <label className="mts-schalter">
        <input
          type="checkbox"
          checked={s.zeigen}
          onChange={(e) => untertitelZeigen(e.target.checked)}
        />
        <span>
          <strong>{tr('Untertitel anzeigen')}</strong>
        </span>
      </label>
      {sprachen.length > 0 && (
        <div className="field">
          <label htmlFor="mitschrift-ziel">{tr('Lesen auf')}</label>
          <select
            id="mitschrift-ziel"
            className="select"
            value={ziel ?? ''}
            onChange={(e) =>
              zielWaehlen(e.target.value || null, s.zeilen.filter((z) => !z.eigen).slice(-3))
            }
          >
            <option value="">{tr('wie gesprochen')}</option>
            {sprachen.map((x) => (
              <option key={x.code} value={x.code}>
                {x.name}
              </option>
            ))}
          </select>
          <p className="prf-hint">
            {tr('Übersetzt wird nur auf deinem Gerät, nie auf dem Server.')}
          </p>
        </div>
      )}
    </section>
  );
}

function ProtokollTeil() {
  const s = useMitschrift();
  const { lage, protokoll: p, fuehrung } = s;
  if (!lage) return null;
  const gesperrt = !lage.conversationId || lage.gast || lage.personen.length === 0;
  const kannServer = s.serverSprachen.length > 0;
  const fuehreIch = fuehrung !== null;
  const fehlen = p ? lage.personen.filter((x) => !p.einverstanden.includes(x.userId)) : [];
  return (
    <section className="stack" data-testid="protokoll-teil">
      <h3>{tr('Protokoll des Anrufs')}</h3>
      {!p && !fuehreIch && (
        <>
          <p className="prf-hint">
            {tr(
              'Schreibt mit, wer was sagt – erst wenn alle im Anruf zugestimmt haben. Du bekommst am Ende einen Entwurf, den du ändern, in den Chat stellen oder verwerfen kannst.',
            )}
          </p>
          {kannServer && (
            <p className="prf-hint" data-testid="protokoll-server-wahl">
              {tr(
                'Genauer wird es mit unserem Server: Die Geräte schicken dann auch den Ton der eigenen Sätze dorthin; er wird sofort umgewandelt und verworfen. Das geht nur, wenn alle – auch du – genau dem zustimmen.',
              )}
            </p>
          )}
          {kurzMoeglich(s) && (
            <p className="prf-hint">
              {tr(
                'Den fertigen Entwurf kannst du von einem Sprachmodell auf unserem Server zusammenfassen lassen. Darauf weist die Frage nach der Zustimmung alle hin.',
              )}
            </p>
          )}
          <div className="row mts-reihe">
            {kannServer && (
              <button
                type="button"
                className="btn"
                onClick={() => protokollStarten(true)}
                disabled={gesperrt}
              >
                {tr('Mit dem Server: alle fragen')}
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => protokollStarten()}
              disabled={gesperrt}
            >
              {kannServer
                ? tr('Nur auf den Geräten: alle fragen')
                : tr('Alle um Zustimmung bitten')}
            </button>
          </div>
          {(lage.gast || !lage.conversationId) && (
            <p className="prf-hint">
              {tr(
                'Du bist nicht im Chat dieses Anrufs – ein Protokoll kann nur jemand daraus beginnen.',
              )}
            </p>
          )}
        </>
      )}
      {p && p.status !== 'beendet' && (
        <>
          <p role="status">
            {p.status === 'laeuft'
              ? tr('Läuft, alle haben zugestimmt. Es führt: {name}', { name: p.starterName })
              : tr('Es wird nichts mitgeschrieben. Es fehlt die Zustimmung von: {namen}', {
                  namen: namen(fehlen) || tr('dir'),
                })}
          </p>
          {p.status === 'laeuft' && p.server && (
            <p className="prf-hint" data-testid="protokoll-server-stand">
              {mitServer(s)
                ? tr(
                    'Unser Server schreibt mit: Er bekommt den Ton jedes Satzes und verwirft ihn sofort.',
                  )
                : tr('Nur auf den Geräten: Nicht alle möchten, dass der Server mithört.')}
            </p>
          )}
          {fuehreIch ? (
            <button type="button" className="btn btn-primary" onClick={protokollBeenden}>
              {p.lief ? tr('Protokoll beenden') : tr('Doch kein Protokoll')}
            </button>
          ) : p.meineAntwort === 'ja' ? (
            <div className="row mts-reihe">
              <button type="button" className="btn" onClick={() => protokollZurueckziehen(false)}>
                {tr('Zustimmung zurückziehen')}
              </button>
              <button type="button" className="btn" onClick={() => protokollZurueckziehen(true)}>
                {tr('Zurückziehen und meine Zeilen löschen')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                blattZeigen(false);
                fensterBeiseite(false);
              }}
            >
              {tr('Antworten')}
            </button>
          )}
        </>
      )}
      {p && p.status === 'beendet' && !fuehreIch && (
        <>
          <p role="status">
            {p.meineAntwort === 'nein'
              ? tr('Deine Zeilen werden gelöscht …')
              : tr('Beendet. {name} hat den Entwurf und kann ihn in den Chat stellen.', {
                  name: p.starterName,
                })}
          </p>
          {p.meineAntwort === 'ja' && (
            <button type="button" className="btn" onClick={() => protokollZurueckziehen(true)}>
              {tr('Meine Zeilen löschen')}
            </button>
          )}
        </>
      )}
      {fuehreIch && fuehrung.status === 'beendet' && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            blattZeigen(false);
            fensterBeiseite(false);
          }}
        >
          {tr('Entwurf öffnen')}
        </button>
      )}
      <RechtText server={kannServer || p?.server != null} />
    </section>
  );
}

/** „Untertitel“: alles an einem Ort – eigene Stimme, Lesen, Protokoll. */
export function MitschriftBlatt() {
  const offen = useMitschrift((s) => s.blattOffen && s.lage !== null);
  useUeberAnruf(offen);
  useEffect(() => {
    if (!offen) return;
    void sprachenLaden();
    if (!useMitschrift.getState().protokoll) void serverPruefen();
    const { an, protokoll, modell } = useMitschrift.getState();
    if ((an || protokoll?.meineAntwort === 'ja') && modell.art !== 'bereit')
      void modellBereitstellen();
  }, [offen]);
  return (
    <Sheet open={offen} onClose={() => blattZeigen(false)} title={tr('Untertitel und Protokoll')}>
      <div className="stack mts-blatt" data-testid="mitschrift-blatt">
        <EigeneStimme />
        <Lesen />
        <ProtokollTeil />
      </div>
    </Sheet>
  );
}
