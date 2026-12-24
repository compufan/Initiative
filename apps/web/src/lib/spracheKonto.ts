/**
 * Gleicht die Sprachwahl dieses Geräts mit dem Konto ab.
 *
 * Das Konto führt: Wer auf dem Handy Englisch wählt, bekommt es auch am
 * Rechner. Ausnahmen: eine Wahl auf der Anmeldeseite (die übernimmt das
 * Konto) und ein Konto, das noch nie gewählt hat – dort gilt die Wahl
 * desselben Menschen aus einer anderen Instanz, sonst die Gerätesprache.
 *
 * Neu geladen wird höchstens beim ersten Abgleich nach Start oder Anmeldung.
 * Eine Änderung, die später von einem anderen Gerät kommt, gilt ab dem
 * nächsten Öffnen: Niemand soll mitten im Tippen aus dem Chat fliegen.
 */
import type { SelfUserDto } from '@initiative/shared';
import { profilSichern, useSession } from '../state/session.js';
import { api } from './api.js';
import {
  geraeteSprache,
  sprachWahl,
  VOR_ANMELDUNG,
  wahlHerkunft,
  wahlMerken,
  type Sprache,
  type SprachWahl,
} from './sprache.js';

export interface Abgleich {
  /** So steht die Wahl danach auf dem Gerät. */
  wahl: SprachWahl;
  /** Was das Konto noch nicht weiß. */
  patch: { sprache?: SprachWahl; spracheGeraet?: Sprache };
}

/** Reine Entscheidung, damit sie sich prüfen lässt. */
export function abgleichen(
  konto: Pick<SelfUserDto, 'id' | 'sprache' | 'spracheGeraet'>,
  geraet: { wahl: SprachWahl; von: string | null; sprache: Sprache },
): Abgleich {
  const patch: Abgleich['patch'] = {};
  let wahl: SprachWahl;
  if (geraet.von === VOR_ANMELDUNG) {
    wahl = geraet.wahl;
    if (konto.sprache !== wahl) patch.sprache = wahl;
  } else if (konto.sprache) {
    wahl = konto.sprache;
  } else if (geraet.von === konto.id && geraet.wahl !== 'auto') {
    wahl = geraet.wahl;
    patch.sprache = wahl;
  } else {
    wahl = 'auto';
  }
  // Für Push und Mail bei „automatisch“: die Sprache des zuletzt benutzten Geräts.
  if (konto.spracheGeraet !== geraet.sprache) patch.spracheGeraet = geraet.sprache;
  return { wahl, patch };
}

export function sprachwahlAbgleichen(): void {
  let fertigFuer: string | null = null;
  const pruefen = (user: SelfUserDto | null): void => {
    if (!user) {
      fertigFuer = null;
      return;
    }
    // Ein Server ohne diese Felder (oder ein altes gemerktes Profil) weiß nichts dazu.
    if (user.sprache === undefined) return;
    const erster = fertigFuer !== user.id;
    fertigFuer = user.id;
    const { wahl, patch } = abgleichen(user, {
      wahl: sprachWahl(),
      von: wahlHerkunft(),
      sprache: geraeteSprache(),
    });
    const neuLaden = wahlMerken(wahl, user.id) && erster;
    const gemeldet =
      erster && Object.keys(patch).length > 0
        ? api.users.updateMe(patch).then(
            (neu) => useSession.getState().setUser(neu),
            // Ohne Netz eben beim nächsten Start.
            () => undefined,
          )
        : Promise.resolve();
    if (neuLaden) void gemeldet.then(profilSichern).then(() => window.location.reload());
  };
  pruefen(useSession.getState().user);
  useSession.subscribe((state, vorher) => {
    if (state.user !== vorher.user) pruefen(state.user);
  });
}
