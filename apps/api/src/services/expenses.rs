//! Ausgaben: wer hat ausgelegt, wer schuldet wem wie viel.
//!
//! Alle Beträge in Cent. Fließkomma wäre hier die falsche Zahlenart – 0.1 +
//! 0.2 ergibt darin nicht 0.3, und bei Geld summiert sich das zu Beträgen,
//! die niemand nachrechnen kann.

use std::collections::HashMap;

use sqlx::PgPool;
use uuid::Uuid;

use crate::db::{ExpenseRow, ExpenseShareRow};
use crate::dto::{BalanceDto, ExpenseDto, ExpenseShareDto};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub const VISIBILITIES: &[&str] = &["participants", "conversation", "listed"];

/// Teilt einen Betrag so auf, dass die Summe **genau** stimmt.
///
/// 10 Euro auf drei Personen sind 3,34 + 3,33 + 3,33 – nicht dreimal 3,33.
/// Der Rest von einem Cent muss irgendwohin, sonst fehlt er im Saldo und
/// niemand findet den Fehler wieder.
pub fn split_evenly(amount_cents: i64, anzahl: usize) -> Vec<i64> {
    if anzahl == 0 {
        return Vec::new();
    }
    let anzahl_i = anzahl as i64;
    let grundbetrag = amount_cents / anzahl_i;
    let rest = amount_cents % anzahl_i;
    (0..anzahl_i)
        .map(|index| grundbetrag + i64::from(index < rest))
        .collect()
}

/// Was über eine Person und eine Ausgabe bekannt sein muss, um zu
/// entscheiden, ob sie sie sehen darf – siehe [`sichtbar`].
#[derive(Debug, Clone, Copy, Default)]
pub struct SichtFakten {
    /// Ausdrücklich ausgenommen (das Geschenk).
    pub ausgenommen: bool,
    /// Trägt einen Anteil.
    pub hat_anteil: bool,
    /// Ist Mitglied im zugehörigen Chat.
    pub im_chat: bool,
    /// Steht bei `listed` auf der Liste.
    pub benannt: bool,
}

/// Die Regel selbst, ohne Datenbank – damit Einzelabfrage ([`may_see`]) und
/// Liste ([`sichtbare_dtos`]) garantiert dasselbe entscheiden.
///
/// Zwei Fragen nacheinander: Ist sie überhaupt im Kreis der Sehenden – und
/// wurde sie ausdrücklich ausgenommen? Das Ausnehmen gewinnt immer, sonst
/// wäre das Geschenk vor dem Beschenkten nicht zu verbergen.
pub fn sichtbar(expense: &ExpenseRow, user_id: Uuid, fakten: SichtFakten) -> bool {
    if fakten.ausgenommen {
        return false;
    }
    // Wer sie angelegt oder ausgelegt hat, sieht sie immer.
    if expense.created_by == Some(user_id) || expense.paid_by == Some(user_id) {
        return true;
    }
    if fakten.hat_anteil {
        return true;
    }
    match expense.visibility.as_str() {
        "conversation" => expense.conversation_id.is_some() && fakten.im_chat,
        "listed" => fakten.benannt,
        // "participants" – und alles Unbekannte, das waere ein Datenfehler und
        // darf nicht versehentlich Einblick geben.
        _ => false,
    }
}

/// Darf diese Person die Ausgabe sehen? Eine Abfrage für alle vier Fakten.
pub async fn may_see(pool: &PgPool, expense: &ExpenseRow, user_id: Uuid) -> AppResult<bool> {
    let (ausgenommen, hat_anteil, im_chat, benannt): (bool, bool, bool, bool) = sqlx::query_as(
        "select
           exists (select 1 from expense_hidden_from where expense_id = $1 and user_id = $2),
           exists (select 1 from expense_shares where expense_id = $1 and user_id = $2),
           exists (select 1 from conversation_members
                    where conversation_id = $3 and user_id = $2),
           exists (select 1 from expense_viewers where expense_id = $1 and user_id = $2)",
    )
    .bind(expense.id)
    .bind(user_id)
    .bind(expense.conversation_id)
    .fetch_one(pool)
    .await?;
    Ok(sichtbar(
        expense,
        user_id,
        SichtFakten {
            ausgenommen,
            hat_anteil,
            im_chat,
            benannt,
        },
    ))
}

/// Wie viele Personen eine Ausgabe höchstens nennt – je Liste (Anteile,
/// Zuschauer, Ausgenommene). Jede Kennung kostet eine Zeile und bei jeder
/// Änderung eine Meldung; ohne Grenze stand das offen.
pub const PERSONEN_MAX: usize = 100;

/// Welche der genannten Personen eine Ausgabe NICHT nennen darf.
///
/// Wer eine Ausgabe anlegt, schreibt anderen Schulden zu und schickt ihnen
/// Ereignisse. Vorher nahm das jede Konto-Kennung an – man konnte einem
/// Fremden eine Schuld anhängen oder ihn als Zuschauer eintragen. Erlaubt
/// ist jetzt nur, wer zum Zusammenhang der Ausgabe gehört:
///
/// - mit Chat: wer darin Mitglied ist,
/// - mit Termin: wer dazu eingeladen ist (oder ihn angelegt hat),
/// - mit beidem: wer zu einem von beiden gehört – die Oberfläche wählt aus
///   dem Chat, und ein Termin bringt seine Gäste mit,
/// - ohne beides: wer mit dem Anleger einen Chat teilt.
///
/// Der Anleger selbst ist immer erlaubt.
pub async fn unpassende_personen(
    pool: &PgPool,
    anleger: Uuid,
    conversation_id: Option<Uuid>,
    event_id: Option<Uuid>,
    personen: &[Uuid],
) -> AppResult<Vec<Uuid>> {
    if personen.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_scalar(
        "select p from unnest($1::uuid[]) as p
          where p <> $2
            and not (
              ($3::uuid is not null and exists (
                 select 1 from conversation_members
                  where conversation_id = $3 and user_id = p))
              or ($4::uuid is not null and (
                 exists (select 1 from event_attendees where event_id = $4 and user_id = p)
                 or exists (select 1 from calendar_events where id = $4 and created_by = p)))
              or ($3::uuid is null and $4::uuid is null and exists (
                 select 1 from conversation_members a
                   join conversation_members b on b.conversation_id = a.conversation_id
                  where a.user_id = $2 and b.user_id = p))
            )",
    )
    .bind(personen)
    .bind(anleger)
    .bind(conversation_id)
    .bind(event_id)
    .fetch_all(pool)
    .await?)
}

pub async fn require_expense(pool: &PgPool, id: Uuid) -> AppResult<ExpenseRow> {
    sqlx::query_as::<_, ExpenseRow>("select * from expenses where id = $1 and deleted_at is null")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Ausgabe nicht gefunden"))
}

/// Wie [`require_expense`], aber wirft, wenn die Person sie nicht sehen darf.
///
/// 404 statt 403: Eine Ausgabe, die vor jemandem verborgen ist, darf sich
/// nicht durch einen anderen Fehlercode verraten. „Verboten“ hiesse: es gibt
/// sie – und genau das soll das Geschenk ja nicht.
pub async fn readable_expense(pool: &PgPool, id: Uuid, user_id: Uuid) -> AppResult<ExpenseRow> {
    let expense = require_expense(pool, id).await?;
    if !may_see(pool, &expense, user_id).await? {
        return Err(AppError::not_found("Ausgabe nicht gefunden"));
    }
    Ok(expense)
}

/// Ändern darf, wer sie angelegt hat.
pub fn may_edit(expense: &ExpenseRow, user_id: Uuid) -> bool {
    expense.created_by == Some(user_id)
}

/// Hat der Schuldner selbst gemeldet, dass er gezahlt hat?
fn gemeldet(share: &ExpenseShareRow) -> bool {
    share.settled_by == Some(share.user_id) || share.confirmed_by == Some(share.user_id)
}

/// Hat der Auslegende den Eingang bestätigt?
fn bestaetigt(share: &ExpenseShareRow, paid_by: Option<Uuid>) -> bool {
    paid_by.is_some() && (share.settled_by == paid_by || share.confirmed_by == paid_by)
}

/// Der Zustand eines Anteils in einem Wort – als **Tatsache**, unabhängig
/// davon, wer hinsieht.
///
/// Vier Stufen, und der Unterschied zwischen den mittleren beiden ist der
/// Punkt: „gemeldet“ heißt, der Schuldner sagt, er habe gezahlt. „bestätigt“
/// heißt, der Auslegende sagt, es sei angekommen. Beides ist eine einseitige
/// Aussage; erst zusammen ist der Vorgang abgeschlossen.
///
/// Wer selbst ausgelegt hat, schuldet sich nichts – sein eigener Anteil ist
/// von vornherein erledigt. Ohne diese Zeile stand der Auslegende in seiner
/// eigenen Ausgabe als offener Posten.
pub fn share_status(share: &ExpenseShareRow, paid_by: Option<Uuid>) -> &'static str {
    if paid_by == Some(share.user_id) {
        return "closed";
    }
    match (gemeldet(share), bestaetigt(share, paid_by)) {
        (true, true) => "closed",
        (true, false) => "reported",
        (false, true) => "confirmed",
        (false, false) => "open",
    }
}

/// Was diese Ausgabe **für mich** bedeutet – und das ist für jeden anders.
///
/// Der Anwender hat die Regel klar benannt: Legt A für B aus, wandert die
/// Ausgabe bei B in die erledigten, sobald B „bezahlt“ gedrückt hat – und bei
/// A erst, wenn A den Eingang bestätigt hat. Legt A für mehrere aus, bleibt
/// sie bei A so lange offen, bis er bei jedem bestätigt hat, während sie bei
/// jedem Einzelnen sofort weiterrückt.
///
/// Ein gemeinsamer Zustand für alle kann das nicht abbilden. Deshalb hängt er
/// hier am Betrachter:
///
/// - Ich schulde: mein eigener Anteil, sonst nichts. Was die anderen tun,
///   geht mich nichts an.
/// - Ich habe ausgelegt: der schwächste aller fremden Anteile – und „schwach“
///   heißt aus meiner Sicht: solange ich nicht bestätigt habe, ist er offen.
///   Dass jemand gemeldet hat, ist für mich eine Aufforderung, kein Abschluss.
/// - Ich bin weder noch (sehe die Ausgabe nur): die Tatsachenlage.
pub fn expense_status_for(
    shares: &[ExpenseShareRow],
    paid_by: Option<Uuid>,
    viewer: Uuid,
) -> &'static str {
    let ich_lege_aus = paid_by == Some(viewer);

    let betroffen: Vec<&ExpenseShareRow> = if ich_lege_aus {
        shares.iter().filter(|s| s.user_id != viewer).collect()
    } else if let Some(meiner) = shares.iter().find(|s| s.user_id == viewer) {
        vec![meiner]
    } else {
        shares
            .iter()
            .filter(|s| Some(s.user_id) != paid_by)
            .collect()
    };

    if betroffen.is_empty() {
        return "closed";
    }

    let mut schwaechster = 3;
    for share in betroffen {
        let tatsache = share_status(share, paid_by);
        let rang = if ich_lege_aus {
            // Aus Sicht des Auslegenden zählt nur die eigene Bestätigung.
            // „gemeldet“ ist für ihn noch nichts Erledigtes.
            match tatsache {
                "closed" => 3,
                "confirmed" => 2,
                _ => 0,
            }
        } else {
            match tatsache {
                "open" => 0,
                "reported" => 1,
                "confirmed" => 2,
                _ => 3,
            }
        };
        schwaechster = schwaechster.min(rang);
    }

    match schwaechster {
        0 => "open",
        1 => "reported",
        2 => "confirmed",
        _ => "closed",
    }
}

/// Was zu einer Ausgabe neben ihrer eigenen Zeile gehört.
#[derive(Debug, Clone, Default)]
pub struct Zusatz {
    pub shares: Vec<ExpenseShareRow>,
    pub viewer_ids: Vec<Uuid>,
    pub hidden_from_ids: Vec<Uuid>,
}

/// Anteile, Zuschauer und Ausgenommene für viele Ausgaben auf einmal.
///
/// Drei Abfragen, egal wie viele Ausgaben – vorher waren es drei JE Ausgabe
/// (plus bis zu vier für die Sichtbarkeit), und eine Liste mit 200 Posten
/// kostete gut tausend Rundreisen zur Datenbank.
pub async fn lade_zusatz(pool: &PgPool, ids: &[Uuid]) -> AppResult<HashMap<Uuid, Zusatz>> {
    let mut zusatz: HashMap<Uuid, Zusatz> = ids.iter().map(|id| (*id, Zusatz::default())).collect();
    if ids.is_empty() {
        return Ok(zusatz);
    }
    let shares = sqlx::query_as::<_, ExpenseShareRow>(
        "select * from expense_shares where expense_id = any($1) order by expense_id, user_id",
    )
    .bind(ids)
    .fetch_all(pool)
    .await?;
    for share in shares {
        if let Some(z) = zusatz.get_mut(&share.expense_id) {
            z.shares.push(share);
        }
    }
    let viewers: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select expense_id, user_id from expense_viewers where expense_id = any($1)",
    )
    .bind(ids)
    .fetch_all(pool)
    .await?;
    for (expense_id, user_id) in viewers {
        if let Some(z) = zusatz.get_mut(&expense_id) {
            z.viewer_ids.push(user_id);
        }
    }
    let verborgen: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select expense_id, user_id from expense_hidden_from where expense_id = any($1)",
    )
    .bind(ids)
    .fetch_all(pool)
    .await?;
    for (expense_id, user_id) in verborgen {
        if let Some(z) = zusatz.get_mut(&expense_id) {
            z.hidden_from_ids.push(user_id);
        }
    }
    Ok(zusatz)
}

/// Die Fassung einer Ausgabe für einen Betrachter – ohne Datenbank.
pub fn baue_dto(expense: ExpenseRow, zusatz: &Zusatz, viewer: Uuid) -> ExpenseDto {
    ExpenseDto {
        can_edit: may_edit(&expense, viewer),
        id: expense.id,
        conversation_id: expense.conversation_id,
        event_id: expense.event_id,
        created_by: expense.created_by,
        title: expense.title,
        note: expense.note,
        amount_cents: expense.amount_cents,
        currency: expense.currency,
        paid_by: expense.paid_by,
        spent_at: expense.spent_at,
        visibility: expense.visibility,
        viewer_ids: zusatz.viewer_ids.clone(),
        hidden_from_ids: zusatz.hidden_from_ids.clone(),
        status: expense_status_for(&zusatz.shares, expense.paid_by, viewer),
        shares: zusatz
            .shares
            .iter()
            .map(|share| ExpenseShareDto {
                user_id: share.user_id,
                amount_cents: share.amount_cents,
                settled_at: share.settled_at,
                settled_by: share.settled_by,
                confirmed_at: share.confirmed_at,
                confirmed_by: share.confirmed_by,
                status: share_status(share, expense.paid_by),
            })
            .collect(),
        settled_at: expense.settled_at,
        created_at: expense.created_at,
        updated_at: expense.updated_at,
    }
}

pub async fn to_expense_dto(
    pool: &PgPool,
    expense: ExpenseRow,
    viewer: Uuid,
) -> AppResult<ExpenseDto> {
    let zusatz = lade_zusatz(pool, &[expense.id]).await?;
    let z = zusatz.get(&expense.id).cloned().unwrap_or_default();
    Ok(baue_dto(expense, &z, viewer))
}

/// Aus einer Obermenge von Ausgaben die, die `viewer` sehen darf – als DTOs,
/// in der Reihenfolge der Eingabe.
///
/// Die Sichtbarkeit entscheidet weiter [`sichtbar`], an einer Stelle; nur
/// die Fakten dafür kommen gebündelt: Anteile, Zuschauer und Ausgenommene
/// aus [`lade_zusatz`] (die braucht das DTO ohnehin), dazu EINE Abfrage für
/// die Chat-Mitgliedschaften.
pub async fn sichtbare_dtos(
    pool: &PgPool,
    rows: Vec<ExpenseRow>,
    viewer: Uuid,
) -> AppResult<Vec<ExpenseDto>> {
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let zusatz = lade_zusatz(pool, &ids).await?;
    let mut chats: Vec<Uuid> = rows.iter().filter_map(|row| row.conversation_id).collect();
    chats.sort();
    chats.dedup();
    let meine_chats: Vec<Uuid> = if chats.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(
            "select conversation_id from conversation_members
              where user_id = $1 and conversation_id = any($2)",
        )
        .bind(viewer)
        .bind(&chats)
        .fetch_all(pool)
        .await?
    };
    let leer = Zusatz::default();
    let mut aus = Vec::with_capacity(rows.len());
    for row in rows {
        let z = zusatz.get(&row.id).unwrap_or(&leer);
        let fakten = SichtFakten {
            ausgenommen: z.hidden_from_ids.contains(&viewer),
            hat_anteil: z.shares.iter().any(|s| s.user_id == viewer),
            im_chat: row
                .conversation_id
                .is_some_and(|chat| meine_chats.contains(&chat)),
            benannt: z.viewer_ids.contains(&viewer),
        };
        if sichtbar(&row, viewer, fakten) {
            aus.push(baue_dto(row, z, viewer));
        }
    }
    Ok(aus)
}

/// Was mir die anderen schulden und was ich ihnen schulde.
///
/// Gerechnet wird ausschliesslich über Ausgaben, die **ich** sehen darf. Das
/// ist keine Nachlässigkeit, sondern der Preis der Geschenk-Regel: Was vor mir
/// verborgen ist, darf auch in meinem Saldo nicht auftauchen. Weil sich
/// verbergen nur lässt, was mich gar nicht betrifft, bleibt mein Saldo dabei
/// trotzdem richtig – er ist nur nicht die ganze Geschichte des Chats.
pub async fn balances(
    pool: &PgPool,
    user_id: Uuid,
    conversation_id: Option<Uuid>,
) -> AppResult<Vec<BalanceDto>> {
    /*
     * Eine Abfrage statt „alle offenen Ausgaben des Systems laden und je
     * Ausgabe `may_see` fragen“.
     *
     * Vorher kamen ohne Chat-Filter ALLE offenen Ausgaben aller Konten in den
     * Speicher, und für jede liefen bis zu vier Abfragen – eine Übersicht,
     * die mit jeder fremden Ausgabe langsamer wurde und sich von außen
     * beliebig aufblähen ließ.
     *
     * Die Sichtbarkeit bleibt dabei dieselbe, nur in SQL gelesen: Zum Saldo
     * trägt eine Zeile nur bei, wenn ich ausgelegt habe oder den Anteil trage.
     * Genau in beiden Fällen sagt `may_see` „ja“ – außer ich bin
     * ausgenommen, und das prüft das `not exists`. Alle übrigen Wege in
     * `may_see` (Chat, Liste) machen eine Ausgabe sichtbar, ändern aber an
     * meinem Saldo nichts.
     */
    let zeilen = sqlx::query_as::<_, (Uuid, Uuid, i64, String)>(
        "select e.paid_by, s.user_id, s.amount_cents, e.currency
           from expenses e
           join expense_shares s on s.expense_id = e.id
          where e.deleted_at is null
            and e.settled_at is null
            and s.settled_at is null
            and ($2::uuid is null or e.conversation_id = $2)
            and e.paid_by is not null
            -- Der eigene Anteil dessen, der ausgelegt hat, ist kein Posten.
            and s.user_id <> e.paid_by
            and (e.paid_by = $1 or s.user_id = $1)
            and not exists (
              select 1 from expense_hidden_from h
               where h.expense_id = e.id and h.user_id = $1
            )
          order by e.spent_at, e.id",
    )
    .bind(user_id)
    .bind(conversation_id)
    .fetch_all(pool)
    .await?;

    Ok(netto_salden(user_id, zeilen))
}

/// Aus offenen Posten (Zahler, Schuldner, Cent, Währung) die Salden je
/// Gegenüber – gemeinsam für die Übersicht und die Monatsabrechnung per Mail,
/// damit beide dieselbe Rechnung zeigen.
/// Ein offener Posten: (Zahler, Schuldner, Cent, Währung).
pub type Posten = (Uuid, Uuid, i64, String);

pub fn netto_salden(user_id: Uuid, zeilen: Vec<Posten>) -> Vec<BalanceDto> {
    // Je Gegenüber UND Währung. Vorher wurde alles zu einer Zahl addiert und
    // mit der zuletzt gesehenen Währung beschriftet – 20 € und 30 $ wurden
    // „50 $“. Umgerechnet wird bewusst nicht: Es gibt keinen Kurs, auf den
    // sich beide Seiten verlassen könnten.
    let mut netto: HashMap<(Uuid, String), i64> = HashMap::new();
    for (payer, schuldner, cents, currency) in zeilen {
        if payer == user_id {
            *netto.entry((schuldner, currency)).or_insert(0) += cents;
        } else {
            *netto.entry((payer, currency)).or_insert(0) -= cents;
        }
    }

    let mut liste: Vec<BalanceDto> = netto
        .into_iter()
        .filter(|(_, cents)| *cents != 0)
        .map(|((user_id, currency), net_cents)| BalanceDto {
            user_id,
            net_cents,
            currency,
        })
        .collect();
    // Grösste Schuld zuerst – das ist die, die man zuerst begleichen will.
    // Danach fest nach Währung und Person, damit die Reihenfolge nicht vom
    // Zufall der Hash-Tabelle abhängt.
    liste.sort_by(|a, b| {
        b.net_cents
            .abs()
            .cmp(&a.net_cents.abs())
            .then_with(|| a.currency.cmp(&b.currency))
            .then_with(|| a.user_id.cmp(&b.user_id))
    });
    liste
}

/// Summen je Währung – für Meldungen, die sonst Euro und Dollar addierten.
/// Reihenfolge: nach Währungscode, damit Texte stabil bleiben.
pub fn summen_je_waehrung<'a>(
    posten: impl IntoIterator<Item = (&'a str, i64)>,
) -> Vec<(String, i64)> {
    let mut summen: Vec<(String, i64)> = Vec::new();
    for (code, cents) in posten {
        match summen.iter_mut().find(|(c, _)| c == code) {
            Some((_, summe)) => *summe += cents,
            None => summen.push((code.to_string(), cents)),
        }
    }
    summen.sort_by(|a, b| a.0.cmp(&b.0));
    summen
}

/// „12,30 € und 5,00 USD“ – mehrere Währungen nebeneinander, nie addiert.
pub fn format_summen(summen: &[(String, i64)]) -> String {
    let teile: Vec<String> = summen
        .iter()
        .map(|(code, cents)| format_betrag(*cents, code))
        .collect();
    match teile.len() {
        0 => format_betrag(0, "EUR"),
        1 => teile[0].clone(),
        n => format!("{} und {}", teile[..n - 1].join(", "), teile[n - 1]),
    }
}

/// Die Salden je Chat (bzw. ohne Chat) – für die Monatsabrechnung per Mail.
/// Dieselbe Auswahl wie [`balances`], nur nach `conversation_id` getrennt.
pub async fn salden_je_chat(
    conn: &mut sqlx::PgConnection,
    user_id: Uuid,
) -> AppResult<Vec<(Option<Uuid>, Vec<BalanceDto>)>> {
    let zeilen = sqlx::query_as::<_, (Option<Uuid>, Uuid, Uuid, i64, String)>(
        "select e.conversation_id, e.paid_by, s.user_id, s.amount_cents, e.currency
           from expenses e
           join expense_shares s on s.expense_id = e.id
          where e.deleted_at is null
            and e.settled_at is null
            and s.settled_at is null
            and e.paid_by is not null
            and s.user_id <> e.paid_by
            and (e.paid_by = $1 or s.user_id = $1)
            and not exists (
              select 1 from expense_hidden_from h
               where h.expense_id = e.id and h.user_id = $1
            )
          order by e.conversation_id nulls last, e.spent_at, e.id",
    )
    .bind(user_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut je_chat: Vec<(Option<Uuid>, Vec<Posten>)> = Vec::new();
    for (chat, payer, schuldner, cents, currency) in zeilen {
        match je_chat.last_mut() {
            Some((letzter, posten)) if *letzter == chat => {
                posten.push((payer, schuldner, cents, currency))
            }
            _ => je_chat.push((chat, vec![(payer, schuldner, cents, currency)])),
        }
    }
    Ok(je_chat
        .into_iter()
        .map(|(chat, posten)| (chat, netto_salden(user_id, posten)))
        .filter(|(_, salden)| !salden.is_empty())
        .collect())
}

/// Der PayPal.Me-Link für einen Betrag.
///
/// Ausdrücklich ohne Geschäftskonto: Das ist der persönliche Link, den jeder
/// kostenlos anlegen kann. Es läuft kein Geld über uns, es fallen keine
/// Gebühren an, und es gibt nichts einzurichten.
pub fn paypal_me_url(name: &str, amount_cents: i64, currency: &str) -> Option<String> {
    let sauber = name.trim().trim_start_matches('@');
    // Auch eine ganze Adresse annehmen – viele kopieren den Link, nicht den Namen.
    let sauber = sauber
        .rsplit_once("paypal.me/")
        .map(|(_, rest)| rest)
        .unwrap_or(sauber)
        .trim_matches('/');
    if sauber.is_empty()
        || !sauber
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return None;
    }
    let betrag = format!("{}.{:02}", amount_cents / 100, (amount_cents % 100).abs());
    Some(format!("https://paypal.me/{sauber}/{betrag}{currency}"))
}

/// Sagt beiden Seiten Bescheid, dass abgerechnet wurde.
///
/// Ohne das erfährt der Empfänger nur dann von einer Zahlung, wenn er von sich
/// aus die Ausgabenseite öffnet – und wartet derweil womöglich auf Geld, das
/// längst da ist.
///
/// Bewusst leise im Fehlerfall: Eine misslungene Benachrichtigung darf das
/// Abrechnen nicht rückgängig machen. Das Geld ist geflossen, der Haken sitzt;
/// dass die Meldung nicht ankam, ist ärgerlich, aber kein Grund, den Vorgang
/// scheitern zu lassen.
pub async fn melde_abrechnung(
    state: &AppState,
    wer: Uuid,
    mit: Uuid,
    summen: &[(String, i64)],
    beglichen: bool,
) {
    // `amountCents`/`currency` nur, wenn es genau eine Währung war – eine
    // Summe über Währungen hinweg gäbe es nicht. `amounts` trägt immer alle.
    let (cents, currency) = match summen {
        [(code, cents)] => (Some(*cents), Some(code.clone())),
        _ => (None, None),
    };
    let amounts: Vec<serde_json::Value> = summen
        .iter()
        .map(|(code, cents)| serde_json::json!({ "currency": code, "amountCents": cents }))
        .collect();
    let payload = serde_json::json!({
        "byUserId": wer,
        "withUserId": mit,
        "amountCents": cents.unwrap_or(0),
        "currency": currency,
        "amounts": amounts,
        "settled": beglichen,
    });
    state
        .hub
        .publish(
            vec![wer, mit],
            crate::realtime::Event::new("expense.settled", payload),
        )
        .await;

    if !beglichen {
        return;
    }
    let name = anzeigename(state, wer).await;
    let betrag = format_summen(summen);
    push_ausgabe(
        state,
        &[mit],
        &format!("{name} hat {betrag} als bezahlt markiert."),
        "settled",
    )
    .await;
}

async fn anzeigename(state: &AppState, person: Uuid) -> String {
    sqlx::query_scalar::<_, String>("select display_name from users where id = $1")
        .bind(person)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "Jemand".to_string())
}

/// Eine Mitteilung zu Ausgaben. Wer Mitteilungen abgeschaltet hat, bekommt
/// keine. `marke` hält verschiedene Ausgaben auseinander: Eine neue Mitteilung
/// ersetzt nur die zum selben Gegenstand.
async fn push_ausgabe(state: &AppState, an: &[Uuid], text: &str, marke: &str) {
    if an.is_empty() || !state.push.enabled() {
        return;
    }
    let empfaenger: Vec<Uuid> = match sqlx::query_scalar(
        "select id from users
          where id = any($1)
            and coalesce(settings #>> '{notifications,push}', 'true') <> 'false'",
    )
    .bind(an)
    .fetch_all(&state.pool)
    .await
    {
        Ok(ids) => ids,
        Err(fehler) => {
            tracing::warn!(%fehler, "Empfänger der Ausgabenmitteilung nicht geladen");
            return;
        }
    };
    super::notify::notify_users(
        state,
        &empfaenger,
        &crate::dto::PushPayload {
            title: "Ausgaben".to_string(),
            body: text.to_string(),
            tag: Some(format!("expense:{marke}")),
            url: "/ausgaben".to_string(),
            conversation_id: None,
            message_id: None,
            kind: "expense".to_string(),
        },
    )
    .await;
}

/// Was mit einer Ausgabe geschah – für die Mitteilung.
pub enum Anlass {
    Neu,
    Geloescht,
    /// Der Anteil dieser Person wurde als bezahlt markiert.
    Bezahlt(Uuid),
    /// Die Gegenseite hat den Eingang bzw. die Zahlung bestätigt.
    Bestaetigt(Uuid),
}

/// Sagt per Push Bescheid, wen es Geld angeht: wer einen Anteil trägt und wer
/// ausgelegt hat, außer dem, der es gerade selbst getan hat. Bloße Zuschauer
/// bekommen nichts, und wem die Ausgabe verborgen ist, erst recht nicht – die
/// Auswahl läuft durch [`empfaenger`].
pub async fn push_zu_ausgabe(state: &AppState, expense: &ExpenseRow, wer: Uuid, anlass: Anlass) {
    if !state.push.enabled() {
        return;
    }
    let anteile: Vec<(Uuid, i64)> =
        sqlx::query_as("select user_id, amount_cents from expense_shares where expense_id = $1")
            .bind(expense.id)
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default();
    let Ok(erlaubt) = empfaenger(&state.pool, expense).await else {
        return;
    };
    let mut ziele: Vec<Uuid> = match &anlass {
        // Nur die beiden Seiten dieses Anteils.
        Anlass::Bezahlt(ziel) | Anlass::Bestaetigt(ziel) => {
            std::iter::once(*ziel).chain(expense.paid_by).collect()
        }
        _ => anteile
            .iter()
            .map(|(id, _)| *id)
            .chain(expense.paid_by)
            .collect(),
    };
    ziele.sort();
    ziele.dedup();
    ziele.retain(|id| *id != wer && erlaubt.contains(id));
    if ziele.is_empty() {
        return;
    }
    let name = anzeigename(state, wer).await;
    let titel = &expense.title;
    let marke = expense.id.to_string();
    let anteil_von = |id: Uuid| {
        anteile
            .iter()
            .find(|(person, _)| *person == id)
            .map(|(_, cents)| format_betrag(*cents, &expense.currency))
    };
    match anlass {
        Anlass::Neu => {
            let summe = format_betrag(expense.amount_cents, &expense.currency);
            for ziel in ziele {
                let text = match anteil_von(ziel).filter(|_| expense.paid_by != Some(ziel)) {
                    Some(anteil) => {
                        format!("{name}: „{titel}“ für {summe}, dein Anteil {anteil}")
                    }
                    None => format!("{name}: „{titel}“ für {summe}, von dir ausgelegt"),
                };
                push_ausgabe(state, &[ziel], &text, &marke).await;
            }
        }
        Anlass::Geloescht => {
            let text = format!("{name} hat die Ausgabe „{titel}“ gelöscht.");
            push_ausgabe(state, &ziele, &text, &marke).await;
        }
        Anlass::Bezahlt(ziel) => {
            let betrag = anteil_von(ziel).unwrap_or_default();
            let text = format!("{name} hat {betrag} für „{titel}“ als bezahlt markiert.");
            push_ausgabe(state, &ziele, &text, &marke).await;
        }
        Anlass::Bestaetigt(ziel) => {
            let betrag = anteil_von(ziel).unwrap_or_default();
            let text = format!("{name} hat die Zahlung von {betrag} für „{titel}“ bestätigt.");
            push_ausgabe(state, &ziele, &text, &marke).await;
        }
    }
}

/// Cent als Text – „12,50 €“. Nur für Meldungen; gerechnet wird in Cent.
pub fn format_cents(cents: i64) -> String {
    let betrag = cents.abs();
    format!("{},{:02} €", betrag / 100, betrag % 100)
}

/// Wie [`format_cents`], aber mit der Währung der Ausgabe: Euro als „€“,
/// alles andere mit seinem Code („5,00 USD“).
pub fn format_betrag(cents: i64, code: &str) -> String {
    let betrag = format_cents(cents);
    if code == "EUR" {
        betrag
    } else {
        betrag.replace('€', code)
    }
}

/// Wer diese Ausgabe sehen darf – als Liste, für Benachrichtigungen.
///
/// `may_see` beantwortet die Frage für eine Person; hier wird sie umgedreht.
/// Bewusst dieselben Regeln, nur einmal in die andere Richtung gelesen –
/// zwei getrennte Fassungen derselben Regel wären zwei Gelegenheiten, sie
/// unterschiedlich falsch zu beantworten.
///
/// Die Ausgenommenen fallen zuletzt heraus. Das Geschenk darf auch in einer
/// Echtzeitmeldung nicht beim Beschenkten auftauchen – sonst hätte die ganze
/// Verbergen-Regel ein Loch, das niemand vermutet.
pub async fn empfaenger(pool: &PgPool, expense: &ExpenseRow) -> AppResult<Vec<Uuid>> {
    let mut ids: Vec<Uuid> = Vec::new();
    if let Some(id) = expense.created_by {
        ids.push(id);
    }
    if let Some(id) = expense.paid_by {
        ids.push(id);
    }

    let anteile: Vec<Uuid> =
        sqlx::query_scalar("select user_id from expense_shares where expense_id = $1")
            .bind(expense.id)
            .fetch_all(pool)
            .await?;
    ids.extend(anteile);

    match expense.visibility.as_str() {
        "conversation" => {
            if let Some(conversation_id) = expense.conversation_id {
                let mitglieder: Vec<Uuid> = sqlx::query_scalar(
                    "select user_id from conversation_members where conversation_id = $1",
                )
                .bind(conversation_id)
                .fetch_all(pool)
                .await?;
                ids.extend(mitglieder);
            }
        }
        "listed" => {
            let benannte: Vec<Uuid> =
                sqlx::query_scalar("select user_id from expense_viewers where expense_id = $1")
                    .bind(expense.id)
                    .fetch_all(pool)
                    .await?;
            ids.extend(benannte);
        }
        _ => {}
    }

    let verborgen: Vec<Uuid> =
        sqlx::query_scalar("select user_id from expense_hidden_from where expense_id = $1")
            .bind(expense.id)
            .fetch_all(pool)
            .await?;

    ids.sort();
    ids.dedup();
    ids.retain(|id| !verborgen.contains(id));
    Ok(ids)
}

/// Sagt allen Beteiligten, dass sich an einer Ausgabe etwas getan hat.
///
/// Jeder bekommt seine EIGENE Fassung: Der Zustand einer Ausgabe hängt am
/// Betrachter (siehe `expense_status_for`), und wer sie verbergen soll,
/// bekommt gar nichts. Eine gemeinsame Nachricht an alle wäre hier schlicht
/// falsch.
pub async fn melde_ausgabe(state: &AppState, expense: &ExpenseRow) {
    let Ok(ids) = empfaenger(&state.pool, expense).await else {
        return;
    };
    // Anteile & Co. EINMAL laden und je Empfänger nur zusammensetzen –
    // vorher drei Abfragen je Mitglied, in großen Gruppen also hunderte.
    let Ok(zusatz) = lade_zusatz(&state.pool, &[expense.id]).await else {
        return;
    };
    let z = zusatz.get(&expense.id).cloned().unwrap_or_default();
    for id in ids {
        let dto = baue_dto(expense.clone(), &z, id);
        state
            .hub
            .publish(
                vec![id],
                crate::realtime::Event::new(
                    "expense.updated",
                    serde_json::json!({ "expense": dto }),
                ),
            )
            .await;
    }
}

/// Und dass eine fort ist.
pub async fn melde_ausgabe_geloescht(state: &AppState, expense: &ExpenseRow) {
    let Ok(ids) = empfaenger(&state.pool, expense).await else {
        return;
    };
    state
        .hub
        .publish(
            ids,
            crate::realtime::Event::new(
                "expense.deleted",
                serde_json::json!({ "expenseId": expense.id }),
            ),
        )
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn teilt_ohne_rest_zu_verlieren() {
        // 10 Euro auf drei: 3,34 + 3,33 + 3,33. Dreimal 3,33 waeren 9,99 -
        // ein Cent, den niemand mehr wiederfindet.
        let anteile = split_evenly(1000, 3);
        assert_eq!(anteile, vec![334, 333, 333]);
        assert_eq!(anteile.iter().sum::<i64>(), 1000);
    }

    #[test]
    fn teilt_glatt_wenn_es_aufgeht() {
        assert_eq!(split_evenly(900, 3), vec![300, 300, 300]);
        assert_eq!(split_evenly(1, 1), vec![1]);
    }

    #[test]
    fn teilt_auch_kleinstbetraege() {
        // Ein Cent auf drei: einer bekommt ihn, die anderen nichts.
        let anteile = split_evenly(1, 3);
        assert_eq!(anteile.iter().sum::<i64>(), 1);
        assert_eq!(anteile, vec![1, 0, 0]);
    }

    #[test]
    fn salden_je_waehrung_getrennt() {
        // Ich lege 40 EUR aus (Bert traegt 20), Bert legt 60 USD aus (ich
        // trage 30). Vorher kam „-10 USD“ heraus – eine Zahl, die es nicht gibt.
        let ich = Uuid::now_v7();
        let bert = Uuid::now_v7();
        let salden = netto_salden(
            ich,
            vec![
                (ich, bert, 2000, "EUR".into()),
                (bert, ich, 3000, "USD".into()),
                (ich, bert, 500, "EUR".into()),
            ],
        );
        assert_eq!(salden.len(), 2);
        // Groesste Schuld zuerst.
        assert_eq!(
            (
                salden[0].user_id,
                salden[0].net_cents,
                salden[0].currency.as_str()
            ),
            (bert, -3000, "USD")
        );
        assert_eq!(
            (
                salden[1].user_id,
                salden[1].net_cents,
                salden[1].currency.as_str()
            ),
            (bert, 2500, "EUR")
        );
    }

    #[test]
    fn eine_waehrung_wie_bisher() {
        let ich = Uuid::now_v7();
        let bert = Uuid::now_v7();
        let salden = netto_salden(
            ich,
            vec![
                (ich, bert, 2000, "EUR".into()),
                (bert, ich, 2000, "EUR".into()),
            ],
        );
        assert!(salden.is_empty(), "ausgeglichen: {salden:?}");
    }

    #[test]
    fn summen_nie_ueber_waehrungen() {
        let summen = summen_je_waehrung([("USD", 500), ("EUR", 1230), ("USD", 100)]);
        assert_eq!(summen, vec![("EUR".into(), 1230), ("USD".into(), 600)]);
        assert_eq!(format_summen(&summen), "12,30 € und 6,00 USD");
        assert_eq!(format_summen(&summen[..1]), "12,30 €");
    }

    #[test]
    fn ohne_teilnehmer_kein_anteil() {
        assert!(split_evenly(500, 0).is_empty());
    }

    #[test]
    fn baut_den_paypal_link() {
        assert_eq!(
            paypal_me_url("maxmuster", 1234, "EUR").as_deref(),
            Some("https://paypal.me/maxmuster/12.34EUR")
        );
        // Runde Betraege bekommen trotzdem zwei Nachkommastellen.
        assert_eq!(
            paypal_me_url("maxmuster", 500, "EUR").as_deref(),
            Some("https://paypal.me/maxmuster/5.00EUR")
        );
    }

    #[test]
    fn nimmt_auch_die_ganze_adresse() {
        // Die meisten kopieren den Link statt den Namen abzuschreiben.
        for eingabe in [
            "@maxmuster",
            "paypal.me/maxmuster",
            "https://paypal.me/maxmuster",
            "https://www.paypal.me/maxmuster/",
        ] {
            assert_eq!(
                paypal_me_url(eingabe, 100, "EUR").as_deref(),
                Some("https://paypal.me/maxmuster/1.00EUR"),
                "fehlgeschlagen bei {eingabe}"
            );
        }
    }

    #[test]
    fn weist_unbrauchbare_namen_ab() {
        // Ohne diese Pruefung liesse sich ueber das Namensfeld eine beliebige
        // Adresse in die App schmuggeln.
        assert!(paypal_me_url("", 100, "EUR").is_none());
        assert!(paypal_me_url("max muster", 100, "EUR").is_none());
        assert!(paypal_me_url("evil.example/../x", 100, "EUR").is_none());
        assert!(paypal_me_url("max?a=b", 100, "EUR").is_none());
    }
}
