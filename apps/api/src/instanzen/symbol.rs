//! Das App-Symbol einer Instanz ohne eigenes Logo.
//!
//! # Warum überhaupt eines
//!
//! Das allgemeine Symbol der App (das Herz, `apps/web/public/marke/logo.png`)
//! gehört der ersten Instanz. Legte eine zweite es auch auf den
//! Startbildschirm, stünden dort zwei gleiche Kacheln – und eine Mitteilung
//! aus B sähe aus wie eine aus A. Deshalb bekommt jede weitere Instanz, bis
//! ihre Admins ein Logo hochladen, ein eigenes: die Anfangsbuchstaben ihres
//! Namens auf ihrer Akzentfarbe (ohne Akzent: eine feste Farbe aus ihrer
//! Kennung).
//!
//! # Warum ohne Schrift-Bibliothek
//!
//! Buchstaben zu setzen hiesse sonst: eine Schriftdatei im Programm und eine
//! Abhängigkeit, die sie liest. Hier genügen zwei Buchstaben, und die sind als
//! Linienzüge beschrieben (eine schlichte, gleichmässig starke Groteske) und
//! werden mit weicher Kante gezeichnet – wenige Dutzend Zeilen statt einer
//! Bibliothek.

use std::io::Cursor;

use serde_json::Value;

use crate::error::{AppError, AppResult};

/// Untergrund, wenn eine Farbe zu hell für weisse Buchstaben ist.
const DUNKEL: [u8; 3] = [0x0b, 0x10, 0x20];
/// Eckenrundung der Kachel (wie `scripts/marke.mjs`).
const RUNDUNG: f32 = 0.22;
/// Strichstärke im Verhältnis zur Höhe der Grossbuchstaben.
const STRICH: f32 = 0.17;

type Zug = Vec<(f32, f32)>;

fn l(punkte: &[(f32, f32)]) -> Zug {
    punkte.to_vec()
}

/// Ein Bogen um `(cx, cy)` von `a0` bis `a1` (Grad, y nach unten).
fn bogen(cx: f32, cy: f32, rx: f32, ry: f32, a0: f32, a1: f32) -> Zug {
    let schritte = (((a1 - a0).abs() / 10.0).ceil() as usize).max(2);
    (0..=schritte)
        .map(|i| {
            let a = (a0 + (a1 - a0) * i as f32 / schritte as f32).to_radians();
            (cx + rx * a.cos(), cy + ry * a.sin())
        })
        .collect()
}

fn dazu(mut zug: Zug, weiter: Zug) -> Zug {
    zug.extend(weiter);
    zug
}

/// Die Züge eines Zeichens – Grossbuchstaben 10 hoch, Grundlinie bei 10.
fn zeichen(z: char) -> Option<Vec<Zug>> {
    Some(match z {
        'A' => vec![
            l(&[(0., 10.), (4., 0.), (8., 10.)]),
            l(&[(1.5, 6.5), (6.5, 6.5)]),
        ],
        'B' => vec![
            dazu(
                dazu(
                    l(&[(0., 5.), (0., 0.), (3.8, 0.)]),
                    bogen(3.8, 2.5, 2.6, 2.5, -90., 90.),
                ),
                l(&[(0., 5.)]),
            ),
            dazu(
                dazu(
                    l(&[(0., 5.), (4.2, 5.)]),
                    bogen(4.2, 7.5, 2.8, 2.5, -90., 90.),
                ),
                l(&[(0., 10.), (0., 5.)]),
            ),
        ],
        'C' => vec![bogen(5., 5., 4.8, 5., -45., -315.)],
        'D' => vec![dazu(
            dazu(
                l(&[(0., 10.), (0., 0.), (3., 0.)]),
                bogen(3., 5., 5., 5., -90., 90.),
            ),
            l(&[(0., 10.)]),
        )],
        'E' => vec![
            l(&[(7., 0.), (0., 0.), (0., 10.), (7., 10.)]),
            l(&[(0., 5.), (5.5, 5.)]),
        ],
        'F' => vec![
            l(&[(7., 0.), (0., 0.), (0., 10.)]),
            l(&[(0., 5.), (5.5, 5.)]),
        ],
        'G' => vec![dazu(bogen(5., 5., 4.8, 5., -45., -360.), l(&[(5.6, 5.)]))],
        'H' => vec![
            l(&[(0., 0.), (0., 10.)]),
            l(&[(7., 0.), (7., 10.)]),
            l(&[(0., 5.), (7., 5.)]),
        ],
        'I' => vec![l(&[(0., 0.), (0., 10.)])],
        'J' => vec![dazu(
            l(&[(6., 0.), (6., 7.)]),
            bogen(3., 7., 3., 3., 0., 180.),
        )],
        'K' => vec![
            l(&[(0., 0.), (0., 10.)]),
            l(&[(7., 0.), (0., 6.5)]),
            l(&[(2.4, 4.4), (7., 10.)]),
        ],
        'L' => vec![l(&[(0., 0.), (0., 10.), (6.5, 10.)])],
        'M' => vec![l(&[(0., 10.), (0., 0.), (4.5, 7.), (9., 0.), (9., 10.)])],
        'N' => vec![l(&[(0., 10.), (0., 0.), (7.5, 10.), (7.5, 0.)])],
        'O' => vec![bogen(5., 5., 5., 5., 0., 360.)],
        'P' => vec![dazu(
            dazu(
                l(&[(0., 10.), (0., 0.), (4., 0.)]),
                bogen(4., 2.75, 3., 2.75, -90., 90.),
            ),
            l(&[(0., 5.5)]),
        )],
        'Q' => vec![
            bogen(5., 5., 5., 5., 0., 360.),
            l(&[(6.2, 7.2), (9.6, 10.4)]),
        ],
        'R' => vec![
            dazu(
                dazu(
                    l(&[(0., 10.), (0., 0.), (4., 0.)]),
                    bogen(4., 2.75, 3., 2.75, -90., 90.),
                ),
                l(&[(0., 5.5)]),
            ),
            l(&[(3.6, 5.5), (7., 10.)]),
        ],
        'S' => vec![dazu(
            bogen(3.6, 2.5, 3.3, 2.5, -20., -270.),
            bogen(3.6, 7.5, 3.6, 2.5, -90., 160.),
        )],
        'T' => vec![l(&[(0., 0.), (8., 0.)]), l(&[(4., 0.), (4., 10.)])],
        'U' => vec![dazu(
            dazu(
                l(&[(0., 0.), (0., 6.5)]),
                bogen(3.75, 6.5, 3.75, 3.5, 180., 0.),
            ),
            l(&[(7.5, 0.)]),
        )],
        'V' => vec![l(&[(0., 0.), (4., 10.), (8., 0.)])],
        'W' => vec![l(&[
            (0., 0.),
            (2.6, 10.),
            (5.25, 2.5),
            (7.9, 10.),
            (10.5, 0.),
        ])],
        'X' => vec![l(&[(0., 0.), (7.5, 10.)]), l(&[(7.5, 0.), (0., 10.)])],
        'Y' => vec![
            l(&[(0., 0.), (4., 5.), (8., 0.)]),
            l(&[(4., 5.), (4., 10.)]),
        ],
        'Z' => vec![l(&[(0., 0.), (7.5, 0.), (0., 10.), (7.5, 10.)])],
        '0' => vec![bogen(3.75, 5., 3.75, 5., 0., 360.)],
        '1' => vec![l(&[(0., 2.4), (3., 0.), (3., 10.)])],
        '2' => vec![dazu(
            bogen(3.6, 3., 3.4, 3., -160., 10.),
            l(&[(0., 10.), (7.2, 10.)]),
        )],
        '3' => vec![dazu(
            bogen(3.5, 2.6, 3.2, 2.6, -160., 90.),
            bogen(3.5, 7.4, 3.6, 2.6, -90., 160.),
        )],
        '4' => vec![l(&[(5.5, 10.), (5.5, 0.), (0., 7.), (7.5, 7.)])],
        '5' => vec![dazu(
            l(&[(7., 0.), (1., 0.), (0.5, 4.4)]),
            bogen(3.7, 6.7, 3.5, 3.3, -125., 150.),
        )],
        '6' => vec![
            bogen(6.6, 6.6, 6.2, 6.6, -100., -180.),
            bogen(3.7, 6.6, 3.5, 3.4, 0., 360.),
        ],
        '7' => vec![l(&[(0., 0.), (7.5, 0.), (2.5, 10.)])],
        '8' => vec![
            bogen(3.75, 2.6, 3.2, 2.6, 0., 360.),
            bogen(3.75, 7.4, 3.75, 2.6, 0., 360.),
        ],
        '9' => vec![
            bogen(3.8, 3.4, 3.6, 3.4, 0., 360.),
            bogen(1.0, 3.4, 6.4, 6.6, 0., 80.),
        ],
        _ => return None,
    })
}

/// Grossbuchstabe ohne Umlaut/Akzent, wenn das Zeichen gezeichnet werden kann.
fn zeichnbar(z: char) -> Option<char> {
    let gross = z.to_uppercase().next()?;
    let ersatz = match gross {
        'Ä' | 'Á' | 'À' | 'Â' | 'Å' | 'Ã' => 'A',
        'Ö' | 'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ø' => 'O',
        'Ü' | 'Ú' | 'Ù' | 'Û' => 'U',
        'É' | 'È' | 'Ê' | 'Ë' => 'E',
        'Í' | 'Ì' | 'Î' | 'Ï' => 'I',
        'Ç' => 'C',
        'Ñ' => 'N',
        'ẞ' => 'S',
        anders => anders,
    };
    zeichen(ersatz).map(|_| ersatz)
}

/**
 * Die Anfangsbuchstaben: von den ersten zwei Wörtern je einer („Verein Nord“
 * → „VN“), bei einem Wort nur dessen erster („Orden“ → „O“). Was sich nicht
 * zeichnen lässt, überspringt die Wahl; bleibt nichts, kommt der erste
 * Buchstabe der Kennung.
 */
pub fn initialen(name: &str, slug: &str) -> String {
    let aus_name: String = name
        .split(|z: char| z.is_whitespace() || z == '-' || z == '–')
        .filter_map(|wort| wort.chars().find_map(zeichnbar))
        .take(2)
        .collect();
    if !aus_name.is_empty() {
        return aus_name;
    }
    slug.chars()
        .find_map(zeichnbar)
        .map(String::from)
        .unwrap_or_default()
}

/// Feste Farbe aus der Kennung – dieselbe Instanz, dieselbe Farbe.
pub fn farbe_aus_slug(slug: &str) -> [u8; 3] {
    let mut h: u32 = 2166136261;
    for b in slug.bytes() {
        h = (h ^ b as u32).wrapping_mul(16777619);
    }
    hsl((h % 360) as f32, 0.55, 0.38)
}

fn hsl(h: f32, s: f32, l: f32) -> [u8; 3] {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match h as u32 / 60 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    [
        ((r + m) * 255.0).round() as u8,
        ((g + m) * 255.0).round() as u8,
        ((b + m) * 255.0).round() as u8,
    ]
}

/// `#rrggbb` → Farbe.
fn hex(farbe: &str) -> Option<[u8; 3]> {
    let roh = farbe.strip_prefix('#')?;
    if roh.len() != 6 {
        return None;
    }
    let teil = |i: usize| u8::from_str_radix(&roh[i..i + 2], 16).ok();
    Some([teil(0)?, teil(2)?, teil(4)?])
}

/// Die Grundfarbe: Akzent der Instanz, sonst die aus der Kennung.
pub fn grundfarbe(branding: &Value, slug: &str) -> [u8; 3] {
    branding
        .get("akzent")
        .and_then(Value::as_str)
        .and_then(hex)
        .unwrap_or_else(|| farbe_aus_slug(slug))
}

/// Ein kurzer Stand für die Adresse: ändert sich, wenn sich das Bild ändert.
/// Beim Abzeichen zählt dessen eigenes Bild zuerst, dann das Logo.
pub fn stand(name: &str, slug: &str, branding: &Value, abzeichen: bool) -> String {
    let eigenes = abzeichen
        .then(|| branding.get("abzeichenStand").and_then(Value::as_i64))
        .flatten()
        .map(|s| format!("a{s}"));
    if let Some(stand) = eigenes {
        return stand;
    }
    if let Some(stand) = branding.get("logoStand").and_then(Value::as_i64) {
        return stand.to_string();
    }
    let [r, g, b] = grundfarbe(branding, slug);
    let mut h: u32 = 2166136261;
    for b in initialen(name, slug).bytes().chain([r, g, b]) {
        h = (h ^ b as u32).wrapping_mul(16777619);
    }
    format!("g{h:08x}")
}

fn helligkeit([r, g, b]: [u8; 3]) -> f32 {
    let lin = |c: u8| {
        let c = c as f32 / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/// Abstand eines Punktes von einer Strecke.
fn abstand(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let laenge = dx * dx + dy * dy;
    let t = if laenge == 0.0 {
        0.0
    } else {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / laenge).clamp(0.0, 1.0)
    };
    let (x, y) = (a.0 + t * dx - p.0, a.1 + t * dy - p.1);
    (x * x + y * y).sqrt()
}

/// Wie ein Symbol gebraucht wird.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Form {
    /// Abgerundete Kachel, Ecken durchsichtig (`purpose: any`, Kopf der Seite).
    Kachel,
    /// Randlos, Buchstaben in der sicheren Zone (`purpose: maskable`).
    Maskierbar,
    /// Nur die Buchstaben, weiss auf durchsichtig – das kleine Zeichen in der
    /// Statusleiste von Android (`badge`).
    Abzeichen,
}

/**
 * Das Symbol als PNG. `kante` in Bildpunkten (16 bis 512).
 *
 * Die Buchstaben füllen bei der Kachel gut 40 % der Höhe, bei der
 * maskierbaren Fassung ein Drittel – so bleiben sie im Kreis mit 80 %
 * Durchmesser, den Android höchstens ausschneidet.
 */
pub fn zeichnen(
    name: &str,
    slug: &str,
    branding: &Value,
    kante: u32,
    form: Form,
) -> AppResult<Vec<u8>> {
    let kante = kante.clamp(16, 512);
    let k = kante as f32;
    let grund = grundfarbe(branding, slug);
    let schrift = if form == Form::Abzeichen || helligkeit(grund) < 0.45 {
        [255, 255, 255]
    } else {
        DUNKEL
    };
    let buchstaben = initialen(name, slug);
    let mut bild = image::RgbaImage::new(kante, kante);

    // Der Grund.
    if form != Form::Abzeichen {
        let r = if form == Form::Kachel {
            k * RUNDUNG
        } else {
            0.0
        };
        for (x, y, p) in bild.enumerate_pixels_mut() {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
            // Abstand zur Ecke der gerundeten Kachel (weiche Kante).
            let qx = (px.min(k - px) - r).min(0.0);
            let qy = (py.min(k - py) - r).min(0.0);
            let aussen = (qx * qx + qy * qy).sqrt() - r;
            let deckung = if r == 0.0 {
                1.0
            } else {
                (0.5 - aussen).clamp(0.0, 1.0)
            };
            *p = image::Rgba([grund[0], grund[1], grund[2], (deckung * 255.0) as u8]);
        }
    }

    // Die Buchstaben: Züge sammeln, nebeneinander setzen, einpassen.
    let mut zuege: Vec<Zug> = Vec::new();
    let mut x0 = 0.0f32;
    for z in buchstaben.chars() {
        let Some(glyph) = zeichen(z) else { continue };
        let breite = glyph
            .iter()
            .flatten()
            .map(|(x, _)| *x)
            .fold(0.0f32, f32::max);
        for zug in glyph {
            zuege.push(zug.into_iter().map(|(x, y)| (x + x0, y)).collect());
        }
        x0 += breite + 3.2;
    }
    if zuege.is_empty() {
        zuege.push(bogen(5., 5., 2., 2., 0., 360.));
    }
    let (mut min_x, mut max_x) = (f32::MAX, f32::MIN);
    for (x, _) in zuege.iter().flatten() {
        min_x = min_x.min(*x);
        max_x = max_x.max(*x);
    }
    let strich = STRICH * 10.0;
    let breite = (max_x - min_x) + strich;
    let hoehe = 10.0 + strich;
    let (hoch, breit) = match form {
        Form::Kachel => (0.42, 0.64),
        Form::Maskierbar => (0.34, 0.52),
        Form::Abzeichen => (0.62, 0.86),
    };
    let massstab = (k * hoch / hoehe).min(k * breit / breite);
    let versatz_x = (k - breite * massstab) / 2.0 + strich / 2.0 * massstab - min_x * massstab;
    let versatz_y = (k - hoehe * massstab) / 2.0 + strich / 2.0 * massstab;
    let strecken: Vec<((f32, f32), (f32, f32))> = zuege
        .iter()
        .flat_map(|zug| {
            let punkte: Vec<(f32, f32)> = zug
                .iter()
                .map(|(x, y)| (versatz_x + x * massstab, versatz_y + y * massstab))
                .collect();
            if punkte.len() == 1 {
                vec![(punkte[0], punkte[0])]
            } else {
                punkte.windows(2).map(|w| (w[0], w[1])).collect()
            }
        })
        .collect();
    let halb = strich * massstab / 2.0;
    let rand = halb + 1.0;
    let (lx, hx, ly, hy) = strecken.iter().fold(
        (f32::MAX, f32::MIN, f32::MAX, f32::MIN),
        |(lx, hx, ly, hy), (a, b)| {
            (
                lx.min(a.0).min(b.0),
                hx.max(a.0).max(b.0),
                ly.min(a.1).min(b.1),
                hy.max(a.1).max(b.1),
            )
        },
    );
    let von_x = ((lx - rand).floor().max(0.0)) as u32;
    let bis_x = ((hx + rand).ceil().min(k)) as u32;
    let von_y = ((ly - rand).floor().max(0.0)) as u32;
    let bis_y = ((hy + rand).ceil().min(k)) as u32;
    for y in von_y..bis_y {
        for x in von_x..bis_x {
            let p = (x as f32 + 0.5, y as f32 + 0.5);
            let mut d = f32::MAX;
            for (a, b) in &strecken {
                // Grobe Vorprüfung spart die meisten Wurzeln.
                if p.0 < a.0.min(b.0) - rand
                    || p.0 > a.0.max(b.0) + rand
                    || p.1 < a.1.min(b.1) - rand
                    || p.1 > a.1.max(b.1) + rand
                {
                    continue;
                }
                d = d.min(abstand(p, *a, *b));
            }
            let deckung = (halb + 0.5 - d).clamp(0.0, 1.0);
            if deckung <= 0.0 {
                continue;
            }
            let alt = *bild.get_pixel(x, y);
            let mischen =
                |s: u8, g: u8| (s as f32 * deckung + g as f32 * (1.0 - deckung)).round() as u8;
            let neu = if alt.0[3] == 0 {
                image::Rgba([schrift[0], schrift[1], schrift[2], (deckung * 255.0) as u8])
            } else {
                image::Rgba([
                    mischen(schrift[0], alt.0[0]),
                    mischen(schrift[1], alt.0[1]),
                    mischen(schrift[2], alt.0[2]),
                    alt.0[3].max((deckung * 255.0) as u8),
                ])
            };
            bild.put_pixel(x, y, neu);
        }
    }

    let mut aus = Vec::new();
    image::DynamicImage::ImageRgba8(bild)
        .write_to(&mut Cursor::new(&mut aus), image::ImageFormat::Png)
        .map_err(|_| AppError::internal("Symbol nicht gespeichert"))?;
    Ok(aus)
}

/**
 * Ein Bild als Abzeichen: weisse Silhouette mit Deckung, quadratisch.
 *
 * Android zeigt vom Abzeichen nur die Deckung (als weisse Form in der
 * Statusleiste). Hat das Bild selbst Durchsichtiges, ist das die Form. Ist
 * es ganz deckend (ein Foto, ein JPEG), wird der Abstand jedes Punktes zur
 * Farbe der Ecken zur Deckung – so wird aus einem dunklen Zeichen auf hellem
 * Grund trotzdem eine Form statt eines weissen Quadrats.
 */
pub fn silhouette(bild: &image::DynamicImage, kante: u32) -> AppResult<Vec<u8>> {
    let klein = bild
        .resize(kante, kante, image::imageops::FilterType::Lanczos3)
        .to_rgba8();
    let deckend = klein.pixels().all(|p| p.0[3] == 255);
    let (b, h) = klein.dimensions();
    let ecken = [(0, 0), (b - 1, 0), (0, h - 1), (b - 1, h - 1)];
    let grund = ecken.iter().fold([0f32; 3], |summe, (x, y)| {
        let p = klein.get_pixel(*x, *y).0;
        [
            summe[0] + p[0] as f32 / 4.0,
            summe[1] + p[1] as f32 / 4.0,
            summe[2] + p[2] as f32 / 4.0,
        ]
    });
    let mut aus = image::RgbaImage::new(kante, kante);
    let (dx, dy) = ((kante - b) / 2, (kante - h) / 2);
    for (x, y, p) in klein.enumerate_pixels() {
        let deckung = if deckend {
            let d = ((p.0[0] as f32 - grund[0]).powi(2)
                + (p.0[1] as f32 - grund[1]).powi(2)
                + (p.0[2] as f32 - grund[2]).powi(2))
            .sqrt();
            ((d - 24.0) * 3.0).clamp(0.0, 255.0) as u8
        } else {
            p.0[3]
        };
        aus.put_pixel(x + dx, y + dy, image::Rgba([255, 255, 255, deckung]));
    }
    let mut roh = Vec::new();
    image::DynamicImage::ImageRgba8(aus)
        .write_to(&mut Cursor::new(&mut roh), image::ImageFormat::Png)
        .map_err(|_| AppError::internal("Abzeichen nicht gespeichert"))?;
    Ok(roh)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn initialen_aus_dem_namen() {
        assert_eq!(initialen("Verein Nord", "verein"), "VN");
        assert_eq!(initialen("Orden", "orden"), "O");
        assert_eq!(initialen("Ökumenischer Chor e.V.", "chor"), "OC");
        assert_eq!(initialen("☀️", "sonne-2"), "S");
        assert_eq!(initialen("2. Kreis", "k2"), "2K");
    }

    #[test]
    fn jedes_zeichen_ist_gezeichnet() {
        for z in ('A'..='Z').chain('0'..='9') {
            assert!(zeichen(z).is_some(), "{z}");
        }
    }

    #[test]
    fn farbe_und_stand_sind_fest() {
        assert_eq!(farbe_aus_slug("verein"), farbe_aus_slug("verein"));
        assert_ne!(farbe_aus_slug("verein"), farbe_aus_slug("chor"));
        let ohne = json!({});
        let rot = json!({ "akzent": "#d6336c" });
        assert_eq!(grundfarbe(&rot, "x"), [0xd6, 0x33, 0x6c]);
        assert_ne!(
            stand("Verein", "verein", &ohne, false),
            stand("Verein", "verein", &rot, false)
        );
        assert_ne!(
            stand("Verein", "verein", &ohne, false),
            stand("Chor", "verein", &ohne, false)
        );
        assert_eq!(stand("V", "v", &json!({ "logoStand": 42 }), false), "42");
        let beide = json!({ "logoStand": 42, "abzeichenStand": 7 });
        assert_eq!(stand("V", "v", &beide, true), "a7");
        assert_eq!(stand("V", "v", &beide, false), "42");
    }

    #[test]
    fn symbol_hat_grund_buchstaben_und_durchsichtige_ecken() {
        let marke = json!({ "akzent": "#204080" });
        let png = zeichnen("Verein Nord", "verein", &marke, 192, Form::Kachel).unwrap();
        let bild = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(bild.dimensions(), (192, 192));
        assert_eq!(bild.get_pixel(0, 0).0[3], 0, "Ecke durchsichtig");
        assert_eq!(
            bild.get_pixel(96, 12).0,
            [0x20, 0x40, 0x80, 255],
            "Grund oben"
        );
        // Irgendwo in der Mitte stehen weisse Striche.
        let weiss = (40..152)
            .flat_map(|x| (60..132).map(move |y| (x, y)))
            .filter(|(x, y)| bild.get_pixel(*x, *y).0[..3] == [255, 255, 255])
            .count();
        assert!(weiss > 300, "Buchstaben fehlen ({weiss})");

        let maske = zeichnen("Verein", "verein", &marke, 512, Form::Maskierbar).unwrap();
        let bild = image::load_from_memory(&maske).unwrap().to_rgba8();
        assert_eq!(bild.get_pixel(0, 0).0[3], 255, "randlos");
        // Ausserhalb des Kreises mit 80 % Durchmesser nur Grund.
        for (x, y) in [(256u32, 40u32), (40, 256), (472, 256), (256, 472)] {
            assert_eq!(bild.get_pixel(x, y).0, [0x20, 0x40, 0x80, 255], "{x},{y}");
        }

        let abzeichen = zeichnen("Verein", "verein", &marke, 96, Form::Abzeichen).unwrap();
        let bild = image::load_from_memory(&abzeichen).unwrap().to_rgba8();
        assert_eq!(bild.get_pixel(0, 0).0[3], 0);
    }

    #[test]
    fn silhouette_aus_deckendem_bild() {
        // Dunkler Kreis auf weissem Grund, ganz deckend.
        let mut bild = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 255, 255, 255]));
        for (x, y, p) in bild.enumerate_pixels_mut() {
            let (dx, dy) = (x as f32 - 32.0, y as f32 - 32.0);
            if dx * dx + dy * dy < 400.0 {
                *p = image::Rgba([20, 20, 20, 255]);
            }
        }
        let png = silhouette(&image::DynamicImage::ImageRgba8(bild), 96).unwrap();
        let aus = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(aus.dimensions(), (96, 96));
        assert_eq!(aus.get_pixel(2, 2).0[3], 0, "Grund wird durchsichtig");
        assert_eq!(
            aus.get_pixel(48, 48).0,
            [255, 255, 255, 255],
            "Form wird weiss"
        );
    }
}
