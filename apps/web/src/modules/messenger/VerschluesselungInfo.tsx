import { useEffect, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import type { ChatMessage } from '../../state/chat.js';
import {
  aufKreisHoeren,
  kreisAenderungen,
  kreisImSpeicher,
  type KreisAenderung,
} from '../../lib/e2e/kreis.js';
import { Sheet } from '../../components/Sheet.js';
import type { ChatE2eDto, KontoDto } from '../../lib/e2e/api.js';
import {
  aufStandHoeren,
  ausschalten,
  einschalten,
  standImSpeicher,
  standLaden,
} from '../../lib/e2e/chats.js';
import {
  kontaktBestaetigen,
  kontaktPruefen,
  kontoschluessel,
  kontoStand,
  type KontaktStand,
} from '../../lib/e2e/konto.js';
import {
  fingerabdruck,
  oeffentlich,
  sicherheitsnummer,
  type Sicherheitsnummer,
} from '../../lib/e2e/krypto.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from '../profile/helpers.js';
import { memberName } from './helpers.js';
import '../../lib/e2e/e2e.css';

/** Der Stand der Verschlüsselung eines Chats, live (`null`: noch unbekannt). */
export function useChatE2e(conversationId: string | undefined): ChatE2eDto | null {
  const [stand, setStand] = useState<ChatE2eDto | null>(
    conversationId ? (standImSpeicher(conversationId) ?? null) : null,
  );
  useEffect(() => {
    if (!conversationId) return undefined;
    let aus = false;
    const holen = () => {
      const da = standImSpeicher(conversationId);
      if (da) setStand(da);
      else
        void standLaden(conversationId)
          .then((s) => !aus && setStand(s))
          .catch(() => undefined);
    };
    holen();
    const weg = aufStandHoeren((id) => {
      if (id === conversationId) holen();
    });
    return () => {
      aus = true;
      weg();
    };
  }, [conversationId]);
  return stand;
}

const KEINE_HINWEISE: ChatMessage[] = [];

function alsSystemzeilen(conversationId: string, liste: KreisAenderung[]): ChatMessage[] {
  const raus: ChatMessage[] = [];
  for (const a of liste) {
    for (const [art, ids] of [
      ['e2e_kreis_neu', a.neu],
      ['e2e_kreis_weg', a.weg],
    ] as const) {
      if (ids.length === 0) continue;
      raus.push({
        id: art === 'e2e_kreis_neu' ? a.id : `${a.id}-weg`,
        conversationId,
        senderId: null,
        type: 'system',
        body: null,
        attachments: [],
        replyToId: null,
        replyTo: null,
        metadata: { system: { kind: art, targetIds: ids } },
        reactions: [],
        clientId: null,
        createdAt: a.zeit,
        editedAt: null,
        deletedAt: null,
      } as ChatMessage);
    }
  }
  return raus;
}

/**
 * Die Hinweise „🔐 Neuer Chat-Schlüssel – X liest ab jetzt mit“, die dieses
 * Gerät selbst festgestellt hat (`lib/e2e/kreis.ts`) – als Systemzeilen für
 * den Verlauf. Sie liegen nur hier, nicht beim Server.
 */
export function useKreisHinweise(conversationId: string | undefined): ChatMessage[] {
  const [liste, setListe] = useState<ChatMessage[]>(() => {
    const da = conversationId ? kreisImSpeicher(conversationId) : undefined;
    return da && conversationId ? alsSystemzeilen(conversationId, da) : KEINE_HINWEISE;
  });
  useEffect(() => {
    if (!conversationId) return undefined;
    let aus = false;
    const holen = () =>
      void kreisAenderungen(conversationId)
        .then(
          (a) => !aus && setListe(a.length ? alsSystemzeilen(conversationId, a) : KEINE_HINWEISE),
        )
        .catch(() => undefined);
    holen();
    const weg = aufKreisHoeren((id) => {
      if (id === conversationId) holen();
    });
    return () => {
      aus = true;
      weg();
    };
  }, [conversationId]);
  return liste;
}

/**
 * Hinweiszeile oben im Chat: verschlüsselt, Bot liest mit, Schlüssel eines
 * Kontakts hat sich geändert.
 */
export function VerschluesselungBanner({ chat }: { chat: ConversationDto }) {
  const stand = useChatE2e(chat.id);
  const myId = useMyId();
  const [gewechselt, setGewechselt] = useState<string[]>([]);
  useEffect(() => {
    if (!stand?.an) return;
    let aus = false;
    void (async () => {
      const namen: string[] = [];
      for (const m of stand.mitglieder) {
        if (m.userId === myId) continue;
        const k = await kontaktPruefen(m);
        if (k.gewechselt) {
          const mitglied = chat.members.find((x) => x.userId === m.userId);
          namen.push(mitglied ? memberName(mitglied) : 'Jemand');
        }
      }
      if (!aus) setGewechselt(namen);
    })().catch(() => undefined);
    return () => {
      aus = true;
    };
  }, [stand, chat.members, myId]);
  if (!stand?.an) return null;
  return (
    <div className="e2e-hinweis" role="status" data-testid="e2e-banner">
      <span aria-hidden="true">🔒</span>
      <span>
        Ende-zu-Ende-verschlüsselt
        {stand.bots.length > 0 ? (
          <strong data-testid="e2e-bot">
            {' '}
            · 🤖 Bot liest mit ({stand.bots.map((b) => b.name).join(', ')})
          </strong>
        ) : null}
        {gewechselt.length > 0 ? (
          <strong>
            {' '}
            · ⚠️ Neuer Schlüssel bei {gewechselt.join(', ')} – in der Chat-Info prüfen
          </strong>
        ) : null}
      </span>
    </div>
  );
}

/** Chat-Info → Verschlüsselung. */
export function VerschluesselungInfo({ chat }: { chat: ConversationDto }) {
  const myId = useMyId();
  const stand = useChatE2e(chat.id);
  const [eigeneSchluessel, setEigeneSchluessel] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [ausFragen, setAusFragen] = useState(false);
  const [pruefen, setPruefen] = useState<KontoDto | null>(null);
  const ich = chat.members.find((m) => m.userId === myId);
  const darf = chat.type !== 'group' || (ich && ich.role !== 'member');

  useEffect(() => {
    void kontoStand()
      .then((s) => setEigeneSchluessel(s.lokal))
      .catch(() => setEigeneSchluessel(false));
  }, []);

  async function arbeiten(arbeit: () => Promise<unknown>) {
    setBusy(true);
    try {
      await arbeit();
    } catch (fehler) {
      toast(errorMessage(fehler, 'Hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!stand) return null;
  const name = (userId: string) => {
    const m = chat.members.find((x) => x.userId === userId);
    return m ? memberName(m) : 'Unbekannt';
  };
  const andere = stand.mitglieder.filter((m) => m.userId !== myId);

  return (
    <section className="stack" aria-label="Verschlüsselung" data-testid="e2e-info">
      <h3 className="prf-block-title">🔒 Verschlüsselung</h3>
      {stand.an ? (
        <>
          <p className="muted" data-testid="e2e-an">
            Ende-zu-Ende-verschlüsselt: Nachrichten, Bilder und Dateien können nur die Mitglieder
            lesen.
          </p>
          <p className="muted" style={{ fontSize: '0.82rem' }}>
            In verschlüsselten Chats sind Nachrichten, Medien, Dateien, Standorte (auch live),
            Kontaktkarten, Sticker und GIFs Ende-zu-Ende verschlüsselt – welches GIF es war, erfährt
            aber GIPHY, sobald es geladen wird. Umfragen, Termine, Ausgaben, Kasse, Aufgaben,
            Dienstpläne, Sitzungen und Spiele sieht der Server wie bisher; Link-Vorschauen gibt es
            nur auf Wunsch (die Adresse geht dann an den Server); gemeinsame Dokumente, geplantes
            Senden, Import und das Zeigen auf dem Fernseher gibt es hier (noch) nicht.
          </p>
          {stand.bots.length > 0 ? (
            <p className="e2e-warnung">
              🤖 Bot liest mit:{' '}
              {stand.bots
                .map((b) => `${b.name}${b.erstellerId ? ` (von ${name(b.erstellerId)})` : ''}`)
                .join(', ')}
              . Bots bekommen eigene Schlüssel, die der Server für sie verwahrt.
            </p>
          ) : null}
        </>
      ) : (
        <p className="muted">
          Nicht Ende-zu-Ende-verschlüsselt. Eingeschaltet kann auch der Betreiber des Servers
          Nachrichten, Bilder und Dateien nicht mehr lesen.
        </p>
      )}
      {eigeneSchluessel === false ? (
        <p className="e2e-warnung">
          Auf diesem Gerät fehlen deine Schlüssel – Einstellungen → Verschlüsselung.
        </p>
      ) : null}
      {stand.ohneSchluessel.length > 0 ? (
        <p className="muted" style={{ fontSize: '0.82rem' }}>
          Noch ohne Verschlüsselung eingerichtet: {stand.ohneSchluessel.map(name).join(', ')}.
          {stand.an ? ' Sie lesen mit, sobald sie sie einrichten.' : ''}
        </p>
      ) : null}
      {andere.length > 0 ? (
        <div className="stack">
          {andere.map((m) => (
            <button
              key={m.userId}
              type="button"
              className="btn btn-block btn-ghost"
              onClick={() => setPruefen(m)}
            >
              Sicherheitsnummer mit {name(m.userId)} prüfen
            </button>
          ))}
        </div>
      ) : null}
      {darf && eigeneSchluessel ? (
        stand.an ? (
          ausFragen ? (
            <div className="stack">
              <p>
                Wirklich abschalten? Neue Nachrichten liest der Server dann wieder mit; was bisher
                verschlüsselt ist, bleibt es.
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() =>
                    void arbeiten(async () => {
                      await ausschalten(chat.id);
                      setAusFragen(false);
                    })
                  }
                >
                  Abschalten
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setAusFragen(false)}>
                  Abbrechen
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-block btn-ghost"
              onClick={() => setAusFragen(true)}
            >
              Verschlüsselung abschalten …
            </button>
          )
        ) : (
          <button
            type="button"
            className="btn btn-block"
            disabled={busy}
            data-testid="e2e-einschalten"
            onClick={() => void arbeiten(() => einschalten(chat.id))}
          >
            🔒 Ende-zu-Ende-Verschlüsselung einschalten
          </button>
        )
      ) : null}
      {pruefen ? (
        <SicherheitsnummerSheet
          konto={pruefen}
          name={name(pruefen.userId)}
          onClose={() => setPruefen(null)}
        />
      ) : null}
    </section>
  );
}

function SicherheitsnummerSheet({
  konto,
  name,
  onClose,
}: {
  konto: KontoDto;
  name: string;
  onClose: () => void;
}) {
  const [nummer, setNummer] = useState<Sicherheitsnummer | null>(null);
  const [kontakt, setKontakt] = useState<KontaktStand | null>(null);
  useEffect(() => {
    let aus = false;
    void (async () => {
      // Die eigene Hälfte aus dem Schlüssel DIESES Geräts, nicht aus der
      // Liste des Servers – sonst verglichen beide Seiten nur, was der
      // Server ihnen zeigt.
      const eigen = await kontoschluessel();
      if (!eigen) return;
      const n = await sicherheitsnummer(
        await fingerabdruck(await oeffentlich(eigen)),
        konto.fingerabdruck,
      );
      if (!aus) setNummer(n);
    })().catch(() => undefined);
    void kontaktPruefen(konto).then((k) => !aus && setKontakt(k));
    return () => {
      aus = true;
    };
  }, [konto]);
  return (
    <Sheet open onClose={onClose} title={`Sicherheitsnummer mit ${name}`}>
      <div className="stack">
        {nummer ? (
          <>
            <p className="e2e-emojis" aria-label="Bilder zum Vergleichen">
              {nummer.emojis.join(' ')}
            </p>
            <div className="e2e-nummer" data-testid="e2e-sicherheitsnummer">
              {nummer.ziffern.map((z, i) => (
                <span key={i}>{z}</span>
              ))}
            </div>
            <p className="muted">
              Vergleicht Bilder oder Ziffern nebeneinander oder am Telefon. Stimmen sie überein,
              liest niemand dazwischen mit.
            </p>
          </>
        ) : (
          <p className="muted">Richte zuerst auf diesem Gerät die Verschlüsselung ein.</p>
        )}
        {kontakt?.gewechselt ? (
          <p className="e2e-warnung">
            {name} hat seit deinem letzten Besuch einen neuen Schlüssel (neues Gerät ohne
            Wiederherstellung?). Vergleicht die Nummer, bevor ihr Vertrauliches schreibt.
          </p>
        ) : null}
        {nummer ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() =>
              void kontaktBestaetigen(konto, true).then(() => {
                toast(`${name} als geprüft markiert`);
                onClose();
              })
            }
          >
            {kontakt?.verifiziert ? 'Geprüft ✓' : 'Stimmt überein – als geprüft markieren'}
          </button>
        ) : null}
      </div>
    </Sheet>
  );
}

/**
 * „Auf den Fernseher“: Der Fernseher bekäme die Nachrichten vom Server – in
 * einem verschlüsselten Chat hätte er keine Schlüssel. Darum dort nur ein
 * Hinweis (Koppeln als eigenes Gerät steht noch aus).
 */
export function FernseherKnopf({ chatId, onClick }: { chatId: string; onClick: () => void }) {
  const stand = useChatE2e(chatId);
  if (stand?.an) {
    return (
      <p className="muted" data-testid="e2e-fernseher" style={{ margin: 0 }}>
        📺 Auf den Fernseher ist in verschlüsselten Chats nicht verfügbar.
      </p>
    );
  }
  return (
    <button type="button" className="btn btn-block" onClick={onClick}>
      📺 Diesen Chat auf den Fernseher
    </button>
  );
}
