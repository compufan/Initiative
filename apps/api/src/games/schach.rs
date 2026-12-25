//! Schach nach den üblichen Regeln.
//!
//! Die Züge stehen in UCI-Schreibweise im Stand („e2e4“, „e7e8q“), die Stellung
//! folgt aus ihnen. Zusätzlich vereinbaren die beiden, welche Hilfe erlaubt ist:
//! `wachsam` (Hinweis VOR einem heiklen Zug) gilt nur, wenn beide zustimmen,
//! `hinweise` (Hinweis NACH dem eigenen Fehler) schaltet jeder für sich – der
//! andere sieht beides. Gerechnet wird die Hilfe auf dem Gerät.

use cozy_chess::{util, BitBoard, Board, Color, GameStatus, Piece, Square};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::{GameDefinition, GameSeat, MoveContext, Outcome};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub fen: String,
    pub zuege: Vec<String>,
    /// Der Sitz mit den weissen Steinen.
    pub weiss: i32,
    pub turn: i32,
    pub winner: Option<i32>,
    pub draw: bool,
    /// Warum es zu Ende ist: matt, patt, stellung, fuenfzig, material, vereinbart.
    pub grund: Option<String>,
    /// Der Sitz, dessen Remisangebot auf dem Tisch liegt.
    pub remis: Option<i32>,
    pub wachsam: [bool; 2],
    pub hinweise: [bool; 2],
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Move {
    Zug(String),
    /// `true`: anbieten oder annehmen, `false`: ablehnen oder zurückziehen.
    Remis(bool),
    Wachsam(bool),
    Hinweise(bool),
}

pub struct Schach;

fn lesen(state: &Value) -> Result<State, String> {
    serde_json::from_value(state.clone()).map_err(|_| "Ungültiger Spielstand".to_string())
}

/// Niemand kann mehr matt setzen: König gegen König, auch mit einer
/// Leichtfigur, oder nur gleichfarbige Läufer.
fn zu_wenig_material(brett: &Board) -> bool {
    let schwere =
        brett.pieces(Piece::Pawn) | brett.pieces(Piece::Rook) | brett.pieces(Piece::Queen);
    if !schwere.is_empty() {
        return false;
    }
    let springer = brett.pieces(Piece::Knight);
    let laeufer = brett.pieces(Piece::Bishop);
    if springer.len() + laeufer.len() <= 1 {
        return true;
    }
    let helle: BitBoard = Square::ALL
        .into_iter()
        .filter(|f| (f.file() as usize + f.rank() as usize) % 2 == 1)
        .collect();
    springer.is_empty() && ((laeufer & helle).is_empty() || (laeufer - helle).is_empty())
}

/// Spielt die Züge nach: die Stellung und wie oft sie schon da war.
fn nachspielen(zuege: &[String]) -> Result<(Board, usize), String> {
    let ungueltig = || "Dieser Zug ist nicht erlaubt.".to_string();
    let mut brett = Board::default();
    let mut gesehen = vec![brett.hash()];
    for zug in zuege {
        let zug = util::parse_uci_move(&brett, zug).map_err(|_| ungueltig())?;
        brett.try_play(zug).map_err(|_| ungueltig())?;
        gesehen.push(brett.hash());
    }
    let mal = gesehen.iter().filter(|h| **h == brett.hash()).count();
    Ok((brett, mal))
}

impl GameDefinition for Schach {
    fn key(&self) -> &'static str {
        "schach"
    }
    fn name(&self) -> &'static str {
        "Schach"
    }
    fn description(&self) -> &'static str {
        "Das königliche Spiel – mit Hinweisen auf Wunsch und Analyse danach."
    }
    fn emoji(&self) -> &'static str {
        "♟️"
    }
    fn min_players(&self) -> usize {
        2
    }
    fn max_players(&self) -> usize {
        2
    }

    fn initial_state(&self, _players: &[GameSeat]) -> Value {
        // Wer Weiss hat, entscheidet das Los.
        let weiss = i32::from(Uuid::new_v4().as_bytes()[0] & 1);
        serde_json::to_value(State {
            fen: Board::default().to_string(),
            zuege: Vec::new(),
            weiss,
            turn: weiss,
            winner: None,
            draw: false,
            grund: None,
            remis: None,
            wachsam: [false; 2],
            hinweise: [false; 2],
        })
        .expect("state serialises")
    }

    fn apply_move(
        &self,
        state: &Value,
        mv: &Value,
        ctx: &MoveContext<'_>,
    ) -> Result<Value, String> {
        let mut s = lesen(state)?;
        let mv: Move =
            serde_json::from_value(mv.clone()).map_err(|_| "Ungültiger Zug".to_string())?;
        if s.winner.is_some() || s.draw {
            return Err("Das Spiel ist beendet.".into());
        }
        let ich = usize::try_from(ctx.seat)
            .ok()
            .filter(|sitz| *sitz < 2)
            .ok_or("Du spielst nicht mit")?;
        match mv {
            Move::Wachsam(an) => s.wachsam[ich] = an,
            Move::Hinweise(an) => s.hinweise[ich] = an,
            Move::Remis(true) => match s.remis {
                Some(sitz) if sitz != ctx.seat => {
                    s.draw = true;
                    s.grund = Some("vereinbart".into());
                    s.remis = None;
                }
                _ => s.remis = Some(ctx.seat),
            },
            Move::Remis(false) => s.remis = None,
            Move::Zug(zug) => {
                if ctx.seat != s.turn {
                    return Err("Du bist nicht am Zug.".into());
                }
                s.zuege.push(zug);
                let (brett, mal) = nachspielen(&s.zuege)?;
                s.fen = brett.to_string();
                // Wer zieht, lehnt ein Angebot des anderen damit ab.
                if s.remis.is_some_and(|sitz| sitz != ctx.seat) {
                    s.remis = None;
                }
                let grund = match brett.status() {
                    GameStatus::Won => {
                        s.winner = Some(ctx.seat);
                        Some("matt")
                    }
                    GameStatus::Drawn if brett.halfmove_clock() >= 100 => Some("fuenfzig"),
                    GameStatus::Drawn => Some("patt"),
                    GameStatus::Ongoing if mal >= 3 => Some("stellung"),
                    GameStatus::Ongoing if zu_wenig_material(&brett) => Some("material"),
                    GameStatus::Ongoing => None,
                };
                s.draw = grund.is_some() && s.winner.is_none();
                s.grund = grund.map(str::to_string);
                if grund.is_some() {
                    s.remis = None;
                } else {
                    s.turn = if brett.side_to_move() == Color::White {
                        s.weiss
                    } else {
                        1 - s.weiss
                    };
                }
            }
        }
        serde_json::to_value(s).map_err(|_| "Spielstand konnte nicht gespeichert werden".into())
    }

    fn current_seat(&self, state: &Value) -> Option<i32> {
        let s = lesen(state).ok()?;
        (s.winner.is_none() && !s.draw).then_some(s.turn)
    }

    fn outcome(&self, state: &Value) -> Outcome {
        let Ok(s) = lesen(state) else {
            return Outcome::default();
        };
        Outcome {
            finished: s.winner.is_some() || s.draw,
            draw: s.draw,
            winner_seats: s.winner.into_iter().collect(),
        }
    }

    fn mitteilung(&self, vorher: &Value, nachher: &Value) -> Option<(i32, &'static str)> {
        let (a, b) = (lesen(vorher).ok()?, lesen(nachher).ok()?);
        if b.winner.is_some() || b.draw {
            return None;
        }
        if b.zuege.len() > a.zuege.len() {
            return Some((b.turn, "Du bist am Zug"));
        }
        if let (None, Some(sitz)) = (a.remis, b.remis) {
            return Some((1 - sitz, "Dir wird Remis angeboten"));
        }
        // Eine Zustimmung ist da, die andere fehlt: Das ist eine Frage.
        let gefragt = (0..2).find(|&i| !a.wachsam[i] && b.wachsam[i] && !b.wachsam[1 - i])?;
        Some((
            1 - gefragt as i32,
            "Hinweise auf heikle Züge: Bist du einverstanden?",
        ))
    }

    fn describe(&self, state: &Value) -> String {
        let Ok(s) = lesen(state) else {
            return "Spiel".to_string();
        };
        match (s.winner.is_some(), s.draw) {
            (true, _) => "Schachmatt".to_string(),
            (_, true) => "Remis".to_string(),
            _ => format!("Zug {}", s.zuege.len() / 2 + 1),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn partie(zuege: &str) -> Result<State, String> {
        let mut stand = Schach.initial_state(&[]);
        for zug in zuege.split_whitespace() {
            stand = ziehen(&stand, json!({ "zug": zug }), None)?;
        }
        lesen(&stand)
    }

    fn ziehen(stand: &Value, zug: Value, sitz: Option<i32>) -> Result<Value, String> {
        let seat = sitz.unwrap_or(lesen(stand)?.turn);
        Schach.apply_move(
            stand,
            &zug,
            &MoveContext {
                seat,
                user_id: Uuid::nil(),
                players: &[],
            },
        )
    }

    #[test]
    fn schaefermatt() {
        let s = partie("e2e4 e7e5 d1h5 b8c6 f1c4 g8f6 h5f7").unwrap();
        assert_eq!(s.winner, Some(s.weiss));
        assert_eq!(s.grund.as_deref(), Some("matt"));
    }

    #[test]
    fn rochade_en_passant_umwandlung() {
        let s = partie("e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 e1g1").unwrap();
        assert!(s
            .fen
            .starts_with("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1"));
        let s = partie("e2e4 a7a6 e4e5 d7d5 e5d6").unwrap();
        assert!(s.fen.starts_with("rnbqkbnr/1pp1pppp/p2P4/8/"));
        let s = partie("a2a4 b7b5 a4b5 a7a6 b5a6 c8b7 a6b7 h7h6 b7a8q").unwrap();
        assert!(s.fen.starts_with("Qn1qkbnr/"));
    }

    #[test]
    fn verbotenes_bleibt_verboten() {
        for zuege in [
            "e2e5",
            "e7e5",
            "quatsch",
            "e2e4 e7e5 e1g1",
            "f2f3 e7e5 g2g4 d8h4 a2a3",
        ] {
            assert!(partie(zuege).is_err(), "{zuege}");
        }
        let stand = Schach.initial_state(&[]);
        let nicht_dran = 1 - lesen(&stand).unwrap().turn;
        assert!(ziehen(&stand, json!({"zug": "e2e4"}), Some(nicht_dran)).is_err());
        assert!(ziehen(&stand, json!({"hinweise": true}), Some(2)).is_err());
    }

    #[test]
    fn remis_durch_wiederholung_patt_und_material() {
        let s = partie("g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8").unwrap();
        assert_eq!(s.grund.as_deref(), Some("stellung"));
        // Das kürzeste bekannte Patt (Sam Loyd).
        let s = partie(
            "e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 \
             b8c8 f7g6 c8e6",
        )
        .unwrap();
        assert_eq!((s.grund.as_deref(), s.draw), (Some("patt"), true));
        for (fen, wenig) in [
            ("8/8/4k3/8/8/3NK3/8/8 w - - 0 1", true),
            ("8/8/4k3/8/8/2NNK3/8/8 w - - 0 1", false),
            ("8/8/4kb2/8/8/2B1K3/8/8 w - - 0 1", true),
            ("8/8/4k1b1/8/8/2B1K3/8/8 w - - 0 1", false),
            ("8/8/4k3/8/8/3PK3/8/8 w - - 0 1", false),
        ] {
            assert_eq!(zu_wenig_material(&fen.parse().unwrap()), wenig, "{fen}");
        }
    }

    #[test]
    fn remisangebot() {
        let stand = Schach.initial_state(&[]);
        let ich = lesen(&stand).unwrap().turn;
        let er = 1 - ich;
        let angebot = ziehen(&stand, json!({"remis": true}), Some(ich)).unwrap();
        assert_eq!(
            Schach.mitteilung(&stand, &angebot),
            Some((er, "Dir wird Remis angeboten"))
        );
        // Noch einmal selbst anbieten nimmt nicht an.
        let doppelt = ziehen(&angebot, json!({"remis": true}), Some(ich)).unwrap();
        assert!(!lesen(&doppelt).unwrap().draw);
        // Weiterziehen hält das eigene Angebot offen, der Zug des anderen lehnt ab.
        let zug = ziehen(&angebot, json!({"zug": "e2e4"}), None).unwrap();
        assert_eq!(lesen(&zug).unwrap().remis, Some(ich));
        let abgelehnt = ziehen(&zug, json!({"zug": "e7e5"}), None).unwrap();
        assert_eq!(lesen(&abgelehnt).unwrap().remis, None);
        let fertig = ziehen(&zug, json!({"remis": true}), Some(er)).unwrap();
        assert!(Schach.outcome(&fertig).draw);
    }

    #[test]
    fn hilfe_wird_vereinbart() {
        let stand = Schach.initial_state(&[]);
        let eins = ziehen(&stand, json!({"wachsam": true}), Some(0)).unwrap();
        assert_eq!(Schach.mitteilung(&stand, &eins).map(|m| m.0), Some(1));
        let beide = ziehen(&eins, json!({"wachsam": true}), Some(1)).unwrap();
        assert_eq!(lesen(&beide).unwrap().wachsam, [true, true]);
        assert_eq!(Schach.mitteilung(&eins, &beide), None);
        let nur_ich = ziehen(&stand, json!({"hinweise": true}), Some(1)).unwrap();
        assert_eq!(lesen(&nur_ich).unwrap().hinweise, [false, true]);
        assert_eq!(Schach.mitteilung(&stand, &nur_ich), None);
    }
}
