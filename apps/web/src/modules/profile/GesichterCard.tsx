import { LangText } from '../../components/LangText.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { AusSammlungSheet } from '../files/AusSammlungSheet.js';
import { GesichterWahl } from '../files/GesichterWahl.js';
import {
  personenApi,
  type GesichtWahl,
  type IchAufFotos,
  type MeineMarkierung,
  type MeinFund,
} from '../files/personen.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { AndereEinwilligung, GesichtEinwilligung } from './GesichtEinwilligung.js';
import { Toggle } from './Toggle.js';
import { errorMessage } from './helpers.js';
import { tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';
import { FundListe } from './FundListe.js';
import { useGesichtFragen } from './gesichtFragen.js';

/**
 * Einstellungen → „Ich auf Fotos“: Einwilligung in die Gesichtserkennung für
 * das eigene Konto (Vorgabe aus, Art. 9 DSGVO), das eigene Gesicht zeigen,
 * Vermutungen bestätigen – und Markierungen von Hand austragen.
 *
 * Der Einwilligungstext steht in `GesichtEinwilligung.tsx`.
 */
export function GesichterCard() {
  const [ich, setIch] = useState<IchAufFotos | null>(null);
  const [funde, setFunde] = useState<MeinFund[]>([]);
  const [markierungen, setMarkierungen] = useState<MeineMarkierung[]>([]);
  const [busy, setBusy] = useState(false);
  const [frage, setFrage] = useState<'an' | 'aus' | 'andere' | null>(null);
  /** Woraus gerade ein Gesicht gewählt wird: ein neues Foto, eines aus einer Sammlung oder das Profilbild. */
  const [foto, setFoto] = useState<File | Pick<AttachmentDto, 'id'> | null>(null);
  const [sammlungOffen, setSammlungOffen] = useState(false);
  const [gesichter, setGesichter] = useState<GesichtWahl[] | null>(null);
  const wahl = useRef<HTMLInputElement>(null);
  const profilbild = useSession((state) => anhangAus(state.user?.avatarUrl));

  const laden = useCallback(async () => {
    const stand = await personenApi.ich();
    const [f, m] = await Promise.all([
      stand.zugestimmtAt ? personenApi.meineFunde() : Promise.resolve({ items: [] }),
      personenApi.meineMarkierungen(),
    ]);
    setIch(stand);
    setFunde(f.items);
    useGesichtFragen.getState().setzen(f.items);
    setMarkierungen(m.items);
  }, []);

  useEffect(() => {
    void laden().catch(() => undefined);
  }, [laden]);

  // Die Karte erscheint erst nach dem Laden – der Sprung aus „Erste Schritte“
  // (`#ich-auf-fotos`) fände sie sonst noch nicht.
  const da = ich !== null;
  useEffect(() => {
    if (da && window.location.hash === '#ich-auf-fotos') {
      document.getElementById('ich-auf-fotos')?.scrollIntoView({ block: 'start' });
    }
  }, [da]);

  async function tun(was: () => Promise<unknown>, fertig?: string) {
    setBusy(true);
    try {
      await was();
      if (fertig) toast(fertig, 'success');
      await laden();
    } catch (e) {
      toast(errorMessage(e, tr('Das hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function fotoGewaehlt(datei: File | Pick<AttachmentDto, 'id'>) {
    setBusy(true);
    setGesichter(null);
    setFoto(datei);
    try {
      const antwort =
        datei instanceof File
          ? await personenApi.fotoZeigen(datei)
          : await personenApi.gesichter(datei.id);
      setGesichter(antwort.gesichter ?? []);
    } catch (e) {
      setFoto(null);
      toast(errorMessage(e, tr('Das Foto liess sich nicht lesen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  // Ohne Dienst und ohne Markierung gibt es hier nichts zu regeln.
  if (!ich || (!ich.dienst && !ich.zugestimmtAt && markierungen.length === 0)) return null;
  const an = ich.zugestimmtAt != null;
  const vermutet = funde.filter((f) => f.zustand === 'vorschlag');

  return (
    <KlappKarte
      titelId="ges-titel"
      id="ich-auf-fotos"

      data-testid="ich-auf-fotos"
      titel={tr('Ich auf Fotos')}
    >
      {(ich.dienst || an) && (
        <Toggle
          label={tr('Mein Konto darf mit Gesichtsdaten verknüpft werden')}
          description={tr(
            'Aus: Von deinem Gesicht wird nichts gespeichert. An: Der Server erkennt dich auf Fotos und in Videos dieser Instanz wieder, und die Suche findet dich mit deinem Namen.',
          )}
          checked={an}
          busy={busy}
          onChange={(neu) => setFrage(neu ? 'an' : 'aus')}
        />
      )}
      {an && (
        <>
          {ich.vorlagen === 0 && (
            <p className="prf-hint" role="status">
              {tr(
                'Noch weiss der Server nicht, wie du aussiehst: Zeig ihm ein Foto, auf dem du gut zu erkennen bist.',
              )}
            </p>
          )}
          <input
            ref={wahl}
            type="file"
            accept="image/*"
            hidden
            data-testid="gesicht-foto"
            onChange={(e) => {
              const datei = e.target.files?.[0];
              e.target.value = '';
              if (datei) void fotoGewaehlt(datei);
            }}
          />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={ich.vorlagen === 0 ? 'btn btn-primary' : 'btn'}
              disabled={busy || !ich.dienst}
              onClick={() => wahl.current?.click()}
            >
              {ich.vorlagen === 0 ? tr('Foto von mir zeigen') : tr('Weiteres Foto zeigen')}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !ich.dienst}
              onClick={() => setSammlungOffen(true)}
            >
              {tr('Aus einer Sammlung')}
            </button>
            {profilbild && (
              <button
                type="button"
                className="btn"
                disabled={busy || !ich.dienst}
                onClick={() => void fotoGewaehlt({ id: profilbild })}
              >
                {tr('Mein Profilbild')}
              </button>
            )}
          </div>
          <LangText className="prf-hint">
            {tr(
              'Ein neues Foto wird nicht gespeichert, nur die Beschreibung deines Gesichts. Mit zwei, drei Fotos (mit und ohne Brille, von der Seite) klappt es besser. Oder tippe bei einem Foto in einer Sammlung auf 👤 und dann auf dein Gesicht.',
            )}
          </LangText>
          {foto && gesichter && (
            <>
              <strong>{tr('Welches Gesicht bist du?')}</strong>
              <GesichterWahl
                gesichter={gesichter}
                busy={busy}
                onWahl={(g) =>
                  void tun(async () => {
                    if (foto instanceof File) await personenApi.fotoZeigen(foto, g.kasten);
                    else await personenApi.benennen(foto.id, g.kasten);
                    setFoto(null);
                    setGesichter(null);
                  }, tr('Gemerkt. Ältere Fotos durchsucht der Server in der Nacht.'))
                }
              />
            </>
          )}
          <Toggle
            label={tr('Andere dürfen mich auf Fotos zuordnen')}
            description={tr(
              'Aus: Nur du sagst, welches Gesicht deins ist. An: Andere Mitglieder können dich vorschlagen, und du bestätigst oder lehnst ab.',
            )}
            checked={ich.durchAndere}
            busy={busy}
            onChange={(neu) =>
              neu
                ? setFrage('andere')
                : void tun(
                    () => personenApi.durchAndere(false),
                    tr('Aus. Unbestätigte Zuordnungen sind gelöscht.'),
                  )
            }
          />
          {vermutet.length > 0 && (
            <>
              <h3 className="msg-info-label">{tr('Bist du das?')}</h3>
              <FundListe
                funde={vermutet}
                busy={busy}
                onEntscheiden={(fund, ja) => void tun(() => personenApi.entscheiden(fund, ja))}
              />
            </>
          )}
          <p className="prf-hint">
            {ich.vorlagen === 1
              ? ich.bestaetigt === 1
                ? tr(
                    '{vorlagen} Beschreibung deines Gesichts gespeichert · auf {bestaetigt} Datei bestätigt.',
                    { vorlagen: ich.vorlagen, bestaetigt: ich.bestaetigt },
                  )
                : tr(
                    '{vorlagen} Beschreibung deines Gesichts gespeichert · auf {bestaetigt} Dateien bestätigt.',
                    { vorlagen: ich.vorlagen, bestaetigt: ich.bestaetigt },
                  )
              : ich.bestaetigt === 1
                ? tr(
                    '{vorlagen} Beschreibungen deines Gesichts gespeichert · auf {bestaetigt} Datei bestätigt.',
                    { vorlagen: ich.vorlagen, bestaetigt: ich.bestaetigt },
                  )
                : tr(
                    '{vorlagen} Beschreibungen deines Gesichts gespeichert · auf {bestaetigt} Dateien bestätigt.',
                    { vorlagen: ich.vorlagen, bestaetigt: ich.bestaetigt },
                  )}
          </p>
        </>
      )}
      {ich.privat.length > 0 && (
        <>
          <h3 className="msg-info-label">{tr('Private Gesichtergruppen (nur für dich)')}</h3>
          <ul className="per-liste">
            {ich.privat.map((p) => (
              <li key={p.id}>
                <span className="per-name">
                  {p.name}
                  <span className="fil-meta">
                    {p.anzahl === 1
                      ? tr('{anzahl} Datei', { anzahl: p.anzahl })
                      : tr('{anzahl} Dateien', { anzahl: p.anzahl })}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  aria-label={tr('Gruppe {name} löschen', { name: p.name })}
                  onClick={() =>
                    void tun(() => personenApi.privatLoeschen(p.id), tr('Gruppe gelöscht'))
                  }
                >
                  {tr('Löschen')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {markierungen.length > 0 && (
        <>
          <h3 className="msg-info-label">{tr('Von Hand markiert')}</h3>
          <ul className="per-liste">
            {markierungen.map((m) => (
              <li key={m.id} data-testid="meine-markierung">
                <span className="per-name">
                  {m.fileName ?? tr('Eine Datei, die du nicht öffnen darfst')}
                  {m.von && <span className="fil-meta">{tr('von {von}', { von: m.von })}</span>}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void tun(() => personenApi.markierungLoeschen(m.id))}
                >
                  {tr('Mich entfernen')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <GesichtEinwilligung
        open={frage === 'an'}
        busy={busy}
        onNein={() => setFrage(null)}
        onJa={() => {
          setFrage(null);
          void tun(() => personenApi.einwilligen(true));
        }}
      />
      <AndereEinwilligung
        open={frage === 'andere'}
        busy={busy}
        onNein={() => setFrage(null)}
        onJa={() => {
          setFrage(null);
          void tun(() => personenApi.durchAndere(true));
        }}
      />
      {sammlungOffen && (
        <AusSammlungSheet
          onClose={() => setSammlungOffen(false)}
          hinweis={tr(
            'Wähle ein Foto, auf dem du gut zu erkennen bist. Danach tippst du dein Gesicht an.',
          )}
          onWaehlen={(anhang) => {
            setSammlungOffen(false);
            void fotoGewaehlt(anhang);
          }}
        />
      )}
      <ConfirmDialog
        open={frage === 'aus'}
        title={tr('Einwilligung widerrufen?')}
        description={tr(
          'Alle Beschreibungen deines Gesichts und alle Zuordnungen zu Fotos und Videos werden sofort gelöscht. Markierungen von Hand bleiben, bis du sie entfernst.',
        )}
        confirmLabel={tr('Widerrufen und löschen')}
        danger
        onCancel={() => setFrage(null)}
        onConfirm={() => {
          setFrage(null);
          setFoto(null);
          setGesichter(null);
          void tun(() => personenApi.einwilligen(false), tr('Alles gelöscht'));
        }}
      />
    </KlappKarte>
  );
}

/** `/api/v1/media/<id>…` → die Kennung des Anhangs. */
function anhangAus(url: string | null | undefined): string | null {
  return /\/media\/([0-9a-f-]{36})/.exec(url ?? '')?.[1] ?? null;
}
