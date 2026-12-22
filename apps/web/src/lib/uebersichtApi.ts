/**
 * Verwaltung → Übersicht (`GET /admin/uebersicht`), nur für Admins.
 *
 * Eigene Datei neben `api.ts` (wie `verwaltungApi.ts`): Der Vertrag gehört
 * genau zu dieser Seite und benutzt denselben `request`.
 */
import { request } from './api.js';

export type DienstZustand = 'ok' | 'gestoert' | 'aus' | 'unbekannt';
export type SicherungZustand = 'ok' | 'fehlt' | 'gestoert' | 'nichtEingerichtet';

export interface Menge {
  anzahl: number;
  bytes: number;
}

export interface UebersichtDienst {
  name: 'auslagern' | 'rueckholen' | 'bots' | 'mail' | 'push' | 'uebersetzer' | 'turn';
  zustand: DienstZustand;
  detail: string;
  zuletzt: string | null;
}

export interface UebersichtEreignis {
  at: string;
  stufe: 'WARN' | 'ERROR';
  ziel: string;
  ort: string | null;
  text: string;
}

export interface UebersichtDto {
  erstelltAt: string;
  version: string;
  laeuftSeit: string;
  nutzer: {
    gesamt: number;
    aktiv24h: number;
    aktiv7d: number;
    aktiv30d: number;
    neu7d: number;
    neu30d: number;
    alarmEmpfaenger: number;
  };
  speicher: {
    treiber: string;
    platte: { belegtBytes: number; freiBytes: number; prozent: number; warnungAb: number } | null;
    warm: Menge;
    fern: Menge;
    wandert: Menge;
    offen: Menge;
    storageBox: {
      eingerichtet: boolean;
      erreichbar: boolean;
      freiBytes: number | null;
      gesamtBytes: number | null;
    };
    auslagernBedarfBytes: number;
    rueckholenKandidaten: number;
    datenbankBytes: number;
  };
  dienste: UebersichtDienst[];
  mail: {
    aktiv: boolean;
    offen: number;
    faellig: number;
    fehlgeschlagen24h: number;
    gesendet24h: number;
    aeltesteOffenAt: string | null;
    drossel: { schluessel: string; zuletztAt: string }[];
  };
  push: { aktiv: boolean; abos: number; mitFehlern: number };
  sicherung: {
    zustand: SicherungZustand;
    geheimnisGesetzt: boolean;
    letzteAt: string | null;
    arten: {
      art: string;
      letzterErfolgAt: string | null;
      letzterFehlschlagAt: string | null;
      hinweis: string | null;
    }[];
  };
  fehler: {
    warn: number;
    error: number;
    error15min: number;
    schwelle: number;
    letzte: UebersichtEreignis[];
  };
}

export const uebersichtApi = {
  laden: () => request<UebersichtDto>('GET', '/admin/uebersicht'),
};
