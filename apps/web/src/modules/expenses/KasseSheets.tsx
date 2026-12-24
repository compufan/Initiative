import { useEffect, useMemo, useRef, useState } from 'react';
import { formatCents, parseAmount, WAEHRUNGEN, type ExpenseDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { uploadBlob } from '../../lib/upload.js';
import { toast } from '../../state/ui.js';
import { kindForFile, mimeForFile, withinUploadLimit } from '../media/helpers.js';
import {
  KATEGORIE_TEXT,
  METHODE_TEXT,
  PERIODE_TEXT,
  kasseApi,
  nummer,
  vorschlag,
  zeitraum,
  bezeichnung,
  type Ausnahme,
  type Kategorie,
  type KasseUebersicht,
  type Methode,
  type Periode,
  type Regel,
} from './kasse.js';
import { komma, tr } from '../../lib/sprache.js';

function fehler(error: unknown, rueckfall: string) {
  toast(error instanceof Error ? error.message : rueckfall);
}

/** Cent als Eingabetext: 1250 → „12,50“. */
function alsText(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', komma());
}

/* ---------- Beitragsregel ------------------------------------------------- */

export function RegelSheet({
  chatId,
  regel,
  heute,
  onClose,
}: {
  chatId: string;
  /** `null`: neue Regel. */
  regel: Regel | null;
  heute: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(regel?.name ?? tr('Mitgliedsbeitrag'));
  const [betrag, setBetrag] = useState(regel ? alsText(regel.betragCents) : '');
  const [waehrung, setWaehrung] = useState(regel?.currency ?? 'EUR');
  const [periode, setPeriode] = useState<Periode>(regel?.periode ?? 'monat');
  const [beginn, setBeginn] = useState(regel?.beginn ?? `${heute.slice(0, 7)}-01`);
  const [ende, setEnde] = useState(regel?.ende ?? '');
  const [tag, setTag] = useState(String(regel?.faelligTag ?? 1));
  const [busy, setBusy] = useState(false);
  const cents = parseAmount(betrag);

  async function speichern() {
    if (cents == null || cents <= 0) {
      toast(tr('Trag einen Betrag ein, zum Beispiel 5,00.'));
      return;
    }
    setBusy(true);
    const body = {
      name: name.trim(),
      betragCents: cents,
      currency: waehrung,
      periode,
      beginn,
      ende: ende || null,
      faelligTag: Math.min(31, Math.max(1, Number(tag) || 1)),
    };
    try {
      if (regel) await kasseApi.regelAendern(chatId, regel.id, body);
      else await kasseApi.regelAnlegen(chatId, body);
      onClose();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={regel ? tr('Beitrag ändern') : tr('Beitrag festlegen')}
      actions={
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void speichern()}
        >
          {busy ? tr('Speichert …') : tr('Speichern')}
        </button>
      }
    >
      <div className="stack">
        <div className="field">
          <label htmlFor="kasse-regel-name">{tr('Bezeichnung')}</label>
          <input
            id="kasse-regel-name"
            className="input"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-regel-betrag">{tr('Betrag je Zeitraum')}</label>
            <input
              id="kasse-regel-betrag"
              className="input"
              inputMode="decimal"
              placeholder="5,00"
              value={betrag}
              onChange={(event) => setBetrag(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="kasse-regel-waehrung">{tr('Währung')}</label>
            <select
              id="kasse-regel-waehrung"
              className="select"
              value={waehrung}
              onChange={(event) => setWaehrung(event.target.value)}
            >
              {WAEHRUNGEN.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="kasse-regel-periode">{tr('Zeitraum')}</label>
          <select
            id="kasse-regel-periode"
            className="select"
            value={periode}
            onChange={(event) => setPeriode(event.target.value as Periode)}
          >
            {(Object.keys(PERIODE_TEXT) as Periode[]).map((p) => (
              <option key={p} value={p}>
                {PERIODE_TEXT[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-regel-beginn">{tr('Ab')}</label>
            <input
              id="kasse-regel-beginn"
              className="input"
              type="date"
              value={beginn}
              onChange={(event) => setBeginn(event.target.value)}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-regel-ende">{tr('Bis (optional)')}</label>
            <input
              id="kasse-regel-ende"
              className="input"
              type="date"
              value={ende}
              onChange={(event) => setEnde(event.target.value)}
            />
          </div>
        </div>
        {periode !== 'einmalig' && (
          <div className="field">
            <label htmlFor="kasse-regel-tag">{tr('Fällig am … Tag des Zeitraums')}</label>
            <input
              id="kasse-regel-tag"
              className="input"
              type="number"
              min={1}
              max={31}
              value={tag}
              onChange={(event) => setTag(event.target.value)}
            />
            <span className="exp-hint">
              {tr(
                'Gibt es den Tag im Monat nicht (31. im Februar), gilt der letzte. Quartal und Jahr zählen ab dem Monat von „Ab“ – ein Vereinsjahr ab April geht also bis März.',
              )}
            </span>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/* ---------- Ausnahme je Mitglied ------------------------------------------ */

export function AusnahmeSheet({
  chatId,
  regel,
  userId,
  name,
  ausnahme,
  onClose,
}: {
  chatId: string;
  regel: Regel;
  userId: string;
  name: string;
  ausnahme: Ausnahme | null;
  onClose: () => void;
}) {
  const [art, setArt] = useState<Ausnahme['art']>(ausnahme?.art ?? 'ermaessigt');
  const [betrag, setBetrag] = useState(ausnahme?.betragCents ? alsText(ausnahme.betragCents) : '');
  const [ab, setAb] = useState(ausnahme?.ab ?? '');
  const [bis, setBis] = useState(ausnahme?.bis ?? '');
  const [notiz, setNotiz] = useState(ausnahme?.notiz ?? '');
  const [busy, setBusy] = useState(false);

  async function speichern(entfernen = false) {
    setBusy(true);
    try {
      await kasseApi.ausnahme(
        chatId,
        regel.id,
        userId,
        entfernen
          ? null
          : {
              art,
              betragCents: art === 'ermaessigt' ? parseAmount(betrag) : null,
              ab: ab || null,
              bis: bis || null,
              notiz: notiz.trim() || null,
            },
      );
      onClose();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`${regel.name}: ${name}`}
      actions={
        <>
          {ausnahme && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void speichern(true)}
            >
              {tr('Wie alle')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void speichern()}
          >
            {tr('Speichern')}
          </button>
        </>
      }
    >
      <div className="stack">
        <fieldset className="field kasse-wahl">
          <legend>{tr('Beitrag für {name}', { name })}</legend>
          {(
            [
              [
                'normal',
                tr('Normal ({formatCents})', {
                  formatCents: formatCents(regel.betragCents, regel.currency),
                }),
              ],
              ['ermaessigt', tr('Ermäßigt')],
              ['befreit', tr('Befreit')],
            ] as const
          ).map(([wert, text]) => (
            <label key={wert} className="row">
              <input
                type="radio"
                name="kasse-art"
                checked={art === wert}
                onChange={() => setArt(wert)}
              />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
        {art === 'ermaessigt' && (
          <div className="field">
            <label htmlFor="kasse-aus-betrag">{tr('Betrag je Zeitraum')}</label>
            <input
              id="kasse-aus-betrag"
              className="input"
              inputMode="decimal"
              value={betrag}
              onChange={(event) => setBetrag(event.target.value)}
            />
          </div>
        )}
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-aus-ab">{tr('Zahlt ab (optional)')}</label>
            <input
              id="kasse-aus-ab"
              className="input"
              type="date"
              value={ab}
              onChange={(event) => setAb(event.target.value)}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-aus-bis">{tr('bis (optional)')}</label>
            <input
              id="kasse-aus-bis"
              className="input"
              type="date"
              value={bis}
              onChange={(event) => setBis(event.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="kasse-aus-notiz">{tr('Notiz (nur für die Kasse)')}</label>
          <input
            id="kasse-aus-notiz"
            className="input"
            value={notiz}
            maxLength={1000}
            placeholder={tr('z. B. Schüler, Ehrenmitglied')}
            onChange={(event) => setNotiz(event.target.value)}
          />
        </div>
      </div>
    </Sheet>
  );
}

/* ---------- Zahlung erfassen / melden ------------------------------------- */

export function ZahlungSheet({
  chatId,
  daten,
  fuer,
  personen,
  name,
  onClose,
}: {
  chatId: string;
  daten: KasseUebersicht;
  /** Für wen; vorbelegt. */
  fuer: string;
  /** Wen Verwaltende auswählen können; leer: nur `fuer`. */
  personen: string[];
  name: (id: string) => string;
  onClose: () => void;
}) {
  const verwalten = daten.rechte.verwalten;
  const [person, setPerson] = useState(fuer);
  const [regelId, setRegelId] = useState(daten.regeln[0]?.id ?? '');
  const regel = daten.regeln.find((r) => r.id === regelId) ?? null;
  const konto = daten.konten
    .find((k) => k.userId === person)
    ?.regeln.find((r) => r.regelId === regelId);
  const betragJe = konto?.betragCents ?? regel?.betragCents ?? 0;

  // Die Zeiträume zur Wahl: ab dem ersten offenen (oder dem heutigen), zwölf
  // Stück – das reicht für ein Jahr im Voraus.
  const auswahl = useMemo(() => {
    if (!regel) return [];
    const erster =
      konto?.zeitraeume.find((z) => z.istCents < z.sollCents)?.beginn ??
      (konto?.bezahltBis ? konto.bezahltBis : daten.heute);
    const start = Math.max(0, nummer(regel, erster) - 1);
    const liste = [];
    for (let k = start; k < start + 14; k += 1) {
      const z = zeitraum(regel, k);
      if (!z) break;
      liste.push({ beginn: z.beginn, text: bezeichnung(regel, z) });
    }
    return liste;
  }, [regel, konto, daten.heute]);
  const vorschlagAb =
    konto?.zeitraeume.find((z) => z.istCents < z.sollCents)?.beginn ??
    auswahl.find((z) => !konto?.bezahltBis || z.beginn > konto.bezahltBis)?.beginn ??
    auswahl[0]?.beginn ??
    '';

  const [ab, setAb] = useState<string>('');
  const [anzahl, setAnzahl] = useState(regel?.periode === 'jahr' ? 1 : 3);
  const [betrag, setBetrag] = useState('');
  const [betragGeaendert, setBetragGeaendert] = useState(false);
  const [datum, setDatum] = useState(daten.heute);
  const [methode, setMethode] = useState<Methode>('ueberweisung');
  const [notiz, setNotiz] = useState('');
  const [busy, setBusy] = useState(false);

  // Zeitraum vorbelegen, sobald Person oder Regel feststehen.
  useEffect(() => {
    setAb(vorschlagAb);
    setBetragGeaendert(false);
  }, [person, regelId, vorschlagAb]);

  const plan = regel && ab ? vorschlag(regel, ab, anzahl, betragJe) : null;
  useEffect(() => {
    if (!betragGeaendert) setBetrag(plan ? alsText(plan.betragCents) : '');
  }, [plan?.betragCents, betragGeaendert]);

  const cents = parseAmount(betrag);

  async function speichern() {
    if (!regel) return;
    if (cents == null || cents <= 0) {
      toast(tr('Trag einen Betrag ein, zum Beispiel 30,00.'));
      return;
    }
    setBusy(true);
    try {
      await kasseApi.zahlungAnlegen(chatId, {
        regelId: regel.id,
        userId: person,
        betragCents: cents,
        bezahltAm: datum,
        methode,
        notiz: notiz.trim() || undefined,
        vonPeriode: plan?.von,
        bisPeriode: plan?.bis,
      });
      toast(verwalten ? tr('Zahlung eingetragen') : tr('Gemeldet – der Kassenwart bestätigt es'));
      onClose();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={verwalten ? tr('Zahlung erfassen') : tr('Ich habe bezahlt')}
      actions={
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !regel}
          onClick={() => void speichern()}
        >
          {busy ? tr('Speichert …') : verwalten ? tr('Eintragen') : tr('Melden')}
        </button>
      }
    >
      <div className="stack">
        {!verwalten && (
          <p className="exp-hint">
            {tr('Deine Meldung zählt, sobald der Kassenwart den Eingang bestätigt hat.')}
          </p>
        )}
        {verwalten && personen.length > 1 && (
          <div className="field">
            <label htmlFor="kasse-z-person">{tr('Wer hat bezahlt?')}</label>
            <select
              id="kasse-z-person"
              className="select"
              value={person}
              onChange={(event) => setPerson(event.target.value)}
            >
              {personen.map((id) => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ))}
            </select>
          </div>
        )}
        {daten.regeln.length > 1 && (
          <div className="field">
            <label htmlFor="kasse-z-regel">{tr('Wofür?')}</label>
            <select
              id="kasse-z-regel"
              className="select"
              value={regelId}
              onChange={(event) => setRegelId(event.target.value)}
            >
              {daten.regeln.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {regel && regel.periode !== 'einmalig' && (
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label htmlFor="kasse-z-ab">{tr('Für Zeitraum ab')}</label>
              <select
                id="kasse-z-ab"
                className="select"
                value={ab}
                onChange={(event) => setAb(event.target.value)}
              >
                <option value="">{tr('automatisch (älteste offene zuerst)')}</option>
                {auswahl.map((z) => (
                  <option key={z.beginn} value={z.beginn}>
                    {z.text}
                  </option>
                ))}
              </select>
            </div>
            {ab && (
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="kasse-z-anzahl">{tr('Anzahl')}</label>
                <input
                  id="kasse-z-anzahl"
                  className="input"
                  type="number"
                  min={1}
                  max={36}
                  value={anzahl}
                  onChange={(event) =>
                    setAnzahl(Math.min(36, Math.max(1, Number(event.target.value) || 1)))
                  }
                />
              </div>
            )}
          </div>
        )}
        {plan && regel?.periode !== 'einmalig' && (
          <p className="exp-hint" data-testid="kasse-zeitraum">
            {tr('Für {text}', { text: plan.text })}
          </p>
        )}
        <div className="field">
          <label htmlFor="kasse-z-betrag">{tr('Betrag')}</label>
          <input
            id="kasse-z-betrag"
            className="input"
            inputMode="decimal"
            value={betrag}
            onChange={(event) => {
              setBetrag(event.target.value);
              setBetragGeaendert(true);
            }}
          />
          <span className="exp-hint">
            {tr(
              'Teilzahlung oder mehr als genannt? Geht beides – der Rest füllt die ältesten offenen Zeiträume, ein Überschuss die nächsten.',
            )}
          </span>
        </div>
        <div className="row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-z-datum">{tr('Bezahlt am')}</label>
            <input
              id="kasse-z-datum"
              className="input"
              type="date"
              value={datum}
              max={daten.heute}
              onChange={(event) => setDatum(event.target.value)}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="kasse-z-methode">{tr('Wie?')}</label>
            <select
              id="kasse-z-methode"
              className="select"
              value={methode}
              onChange={(event) => setMethode(event.target.value as Methode)}
            >
              {(Object.keys(METHODE_TEXT) as Methode[]).map((m) => (
                <option key={m} value={m}>
                  {METHODE_TEXT[m]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="kasse-z-notiz">{tr('Notiz (optional)')}</label>
          <input
            id="kasse-z-notiz"
            className="input"
            maxLength={1000}
            value={notiz}
            onChange={(event) => setNotiz(event.target.value)}
          />
        </div>
      </div>
    </Sheet>
  );
}

/* ---------- Kassenbuch-Eintrag -------------------------------------------- */

export function BuchungSheet({
  chatId,
  heute,
  onClose,
}: {
  chatId: string;
  heute: string;
  onClose: () => void;
}) {
  const [kategorie, setKategorie] = useState<Exclude<Kategorie, 'beitrag'>>('ausgabe');
  const [titel, setTitel] = useState('');
  const [betrag, setBetrag] = useState('');
  const [waehrung, setWaehrung] = useState('EUR');
  const [datum, setDatum] = useState(heute);
  const [notiz, setNotiz] = useState('');
  const [ausgabeId, setAusgabeId] = useState('');
  const [ausgaben, setAusgaben] = useState<ExpenseDto[]>([]);
  const [beleg, setBeleg] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const dateiFeld = useRef<HTMLInputElement | null>(null);

  // Ausgaben dieses Chats, die „aus der Kasse bezahlt“ wurden – zur Übernahme.
  useEffect(() => {
    let ab = false;
    void api.expenses
      .list({ conversationId: chatId, includeSettled: true })
      .then(({ items }) => {
        if (!ab) setAusgaben(items);
      })
      .catch(() => {});
    return () => {
      ab = true;
    };
  }, [chatId]);

  async function hochladen(datei: File) {
    const kind = kindForFile(datei);
    if (!withinUploadLimit(kind, datei.size, datei.name)) return;
    setBusy(true);
    try {
      const anhang = await uploadBlob({
        kind,
        mime: mimeForFile(datei),
        fileName: datei.name,
        blob: datei,
      });
      setBeleg({ id: anhang.id, name: datei.name });
    } catch (error) {
      fehler(error, tr('Hochladen fehlgeschlagen'));
    } finally {
      setBusy(false);
      if (dateiFeld.current) dateiFeld.current.value = '';
    }
  }

  async function speichern() {
    const cents = parseAmount(betrag);
    if (!ausgabeId && (cents == null || cents <= 0)) {
      toast(tr('Trag einen Betrag ein, zum Beispiel 12,50.'));
      return;
    }
    if (!ausgabeId && !titel.trim()) {
      toast(tr('Wofür war das?'));
      return;
    }
    setBusy(true);
    try {
      await kasseApi.buchungAnlegen(
        chatId,
        ausgabeId
          ? {
              expenseId: ausgabeId,
              titel: titel.trim() || undefined,
              notiz: notiz.trim() || undefined,
              belegId: beleg?.id,
            }
          : {
              kategorie,
              betragCents: cents ?? 0,
              currency: waehrung,
              datum,
              titel: titel.trim(),
              notiz: notiz.trim() || undefined,
              belegId: beleg?.id,
            },
      );
      onClose();
    } catch (error) {
      fehler(error, tr('Speichern fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={tr('Kassenbuch: Eintrag')}
      actions={
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void speichern()}
        >
          {busy ? tr('Speichert …') : tr('Eintragen')}
        </button>
      }
    >
      <div className="stack">
        <div className="field">
          <label htmlFor="kasse-b-kategorie">{tr('Art')}</label>
          <select
            id="kasse-b-kategorie"
            className="select"
            value={kategorie}
            onChange={(event) => {
              setKategorie(event.target.value as Exclude<Kategorie, 'beitrag'>);
              if (event.target.value !== 'ausgabe') setAusgabeId('');
            }}
          >
            {(['ausgabe', 'spende', 'einnahme'] as const).map((k) => (
              <option key={k} value={k}>
                {KATEGORIE_TEXT[k]}
              </option>
            ))}
          </select>
          <span className="exp-hint">
            {tr('Beiträge kommen von selbst ins Kassenbuch, sobald eine Zahlung bestätigt ist.')}
          </span>
        </div>
        {kategorie === 'ausgabe' && ausgaben.length > 0 && (
          <div className="field">
            <label htmlFor="kasse-b-ausgabe">{tr('Aus der Kasse bezahlt (optional)')}</label>
            <select
              id="kasse-b-ausgabe"
              className="select"
              value={ausgabeId}
              onChange={(event) => setAusgabeId(event.target.value)}
            >
              <option value="">{tr('– eigene Angaben –')}</option>
              {ausgaben.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title} · {formatCents(a.amountCents, a.currency)}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="kasse-b-titel">{tr('Wofür?')}</label>
          <input
            id="kasse-b-titel"
            className="input"
            maxLength={120}
            value={titel}
            placeholder={ausgabeId ? tr('wie die Ausgabe') : tr('z. B. Spende Sommerfest')}
            onChange={(event) => setTitel(event.target.value)}
          />
        </div>
        {!ausgabeId && (
          <>
            <div className="row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="kasse-b-betrag">{tr('Betrag')}</label>
                <input
                  id="kasse-b-betrag"
                  className="input"
                  inputMode="decimal"
                  value={betrag}
                  onChange={(event) => setBetrag(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="kasse-b-waehrung">{tr('Währung')}</label>
                <select
                  id="kasse-b-waehrung"
                  className="select"
                  value={waehrung}
                  onChange={(event) => setWaehrung(event.target.value)}
                >
                  {WAEHRUNGEN.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="kasse-b-datum">{tr('Datum')}</label>
              <input
                id="kasse-b-datum"
                className="input"
                type="date"
                value={datum}
                onChange={(event) => setDatum(event.target.value)}
              />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="kasse-b-notiz">{tr('Notiz (optional)')}</label>
          <input
            id="kasse-b-notiz"
            className="input"
            maxLength={1000}
            value={notiz}
            onChange={(event) => setNotiz(event.target.value)}
          />
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => dateiFeld.current?.click()}
          >
            {beleg ? tr('Anderen Beleg wählen') : tr('Beleg anhängen')}
          </button>
          {beleg && <span className="truncate exp-hint">{beleg.name}</span>}
        </div>
        <span className="exp-hint">
          {tr('Den Beleg sehen alle im Chat, die das Kassenbuch sehen dürfen.')}
        </span>
        <input
          ref={dateiFeld}
          type="file"
          hidden
          aria-hidden="true"
          accept="image/*,application/pdf"
          onChange={(event) => {
            const datei = event.target.files?.[0];
            if (datei) void hochladen(datei);
          }}
        />
      </div>
    </Sheet>
  );
}
