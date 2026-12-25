import { request } from '@playwright/test';

/**
 * Spiele sind je Instanz ausdrücklich einzuschalten (Verwaltung → „Spiele
 * dieser Instanz“, Standard: alles aus). Tests, die spielen wollen, schalten
 * sie vorher über die Schnittstelle ein – mit einem Wegwerf-Admin
 * (`ADMIN_PASSWORD` der API = `E2E_ADMIN_PASSWORT`, wie in den anderen
 * Verwaltungstests).
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

/** Ein frisch registrierter Admin; gibt seinen Zugangsschlüssel zurück. */
export async function wegwerfAdmin(): Promise<string> {
  const http = await request.newContext();
  try {
    const suffix = Math.random().toString(36).slice(2, 8);
    const antwort = await http.post(`${API}/auth/register`, {
      data: {
        username: `spa${suffix}`,
        password: 'passwort123',
        displayName: `Spieladmin ${suffix}`,
      },
    });
    if (!antwort.ok()) throw new Error(`Registrierung: ${antwort.status()}`);
    const token = (await antwort.json()).accessToken as string;
    const auf = await http.post(`${API}/admin/unlock`, {
      headers: { authorization: `Bearer ${token}` },
      data: { password: PASSWORT },
    });
    if (!auf.ok()) throw new Error(`Admin-Passwort der API passt nicht (${auf.status()})`);
    return token;
  } finally {
    await http.dispose();
  }
}

/** Setzt die Liste der eingeschalteten Spiele (vollständig). */
export async function spieleSetzen(spiele: string[]): Promise<void> {
  const token = await wegwerfAdmin();
  const http = await request.newContext();
  try {
    const antwort = await http.put(`${API}/games/freigabe`, {
      headers: { authorization: `Bearer ${token}` },
      data: { spiele },
    });
    if (!antwort.ok()) throw new Error(`Freigabe: ${antwort.status()}`);
  } finally {
    await http.dispose();
  }
}

/** Alle Spiele an – für Tests, die das Spielen selbst prüfen. */
export function alleSpieleAn(): Promise<void> {
  return spieleSetzen(['tic-tac-toe', 'connect-four', 'pressen', 'schach']);
}
