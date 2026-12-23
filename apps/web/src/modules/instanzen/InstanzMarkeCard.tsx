import { useState, type ChangeEvent } from 'react';
import { ApiError } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { instanzApi, instanzLaden, useInstanz } from './stand.js';

const STANDARD_AKZENT = '#6366f1';

/**
 * Verwaltung → Marke dieser Instanz: Akzentfarbe, Logo (auch App-Symbol) und
 * Hintergrundbild. Für die Admins der Instanz – der Name gehört den globalen
 * Admins (Instanzen verwalten).
 */
export function InstanzMarkeCard() {
  const stand = useInstanz((zustand) => zustand.stand);
  const [akzent, setAkzent] = useState<string>(stand?.akzent ?? STANDARD_AKZENT);
  const [busy, setBusy] = useState(false);

  if (!stand?.an) return null;

  async function tun(arbeit: () => Promise<unknown>, erfolg: string) {
    setBusy(true);
    try {
      await arbeit();
      await instanzLaden();
      toast(erfolg, 'success');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'Das hat nicht geklappt', 'error');
    } finally {
      setBusy(false);
    }
  }

  function bildWaehlen(art: 'logo' | 'hintergrund') {
    return (event: ChangeEvent<HTMLInputElement>) => {
      const datei = event.target.files?.[0];
      event.target.value = '';
      if (!datei) return;
      void tun(
        () => instanzApi.bildSetzen(art, datei),
        art === 'logo' ? 'Logo gespeichert' : 'Hintergrund gespeichert',
      );
    };
  }

  return (
    <section className="card stack" aria-labelledby="adm-marke-title" id="instanz-marke">
      <h2 className="prf-block-title" id="adm-marke-title">
        Marke von „{stand.name}“
      </h2>
      <p className="prf-hint">
        Farbe, Logo und Hintergrund gelten nur in dieser Instanz. Das Logo ist zugleich das
        App-Symbol, wenn jemand diese Instanz auf dem Startbildschirm ablegt.
      </p>

      <div className="row" style={{ gap: 10, alignItems: 'center' }}>
        <label htmlFor="instanz-akzent" style={{ flex: 1 }}>
          Akzentfarbe
        </label>
        <input
          id="instanz-akzent"
          type="color"
          value={akzent}
          onChange={(event) => setAkzent(event.target.value)}
        />
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void tun(() => instanzApi.markeSetzen(akzent), 'Farbe gespeichert')}
        >
          Speichern
        </button>
        {stand.akzent && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              setAkzent(STANDARD_AKZENT);
              void tun(() => instanzApi.markeSetzen(null), 'Farbe zurückgesetzt');
            }}
          >
            Zurücksetzen
          </button>
        )}
      </div>

      {(['logo', 'hintergrund'] as const).map((art) => {
        const bild = art === 'logo' ? stand.logo : stand.hintergrund;
        const titel = art === 'logo' ? 'Logo' : 'Hintergrundbild';
        return (
          <div key={art} className="row" style={{ gap: 10, alignItems: 'center' }}>
            <span style={{ flex: 1 }}>
              {titel}
              {bild ? '' : ' – keins'}
            </span>
            {bild && (
              <img
                src={art === 'logo' ? `${bild}&kante=64` : bild}
                alt={`${titel} der Instanz`}
                style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 8 }}
              />
            )}
            <label className="btn" htmlFor={`instanz-${art}`}>
              Hochladen
            </label>
            <input
              id={`instanz-${art}`}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              disabled={busy}
              onChange={bildWaehlen(art)}
            />
            {bild && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => void tun(() => instanzApi.bildLoeschen(art), `${titel} entfernt`)}
              >
                Entfernen
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
