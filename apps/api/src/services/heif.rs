//! Die EXIF-Angaben einer HEIC-/HEIF-/AVIF-Datei (Fotos vom iPhone).
//!
//! Entschlüsselt wird hier nichts – nur der Behälter gelesen: Der Kasten
//! `meta` (beim iPhone am Anfang, bei Samsung hinter den Bilddaten) sagt in `iinf`, welcher Eintrag „Exif“ heisst,
//! und in `iloc`, wo er liegt. Dieses kleine Stück (ein TIFF-Block wie im
//! JPEG) wird dann geholt; Aufnahmedatum und Ort liest daraus derselbe Code
//! wie bei JPEG (`services::aufnahme`, `services::inhalt::gps`).

/// MIME-Arten in diesem Behälter.
pub fn ist_heif(mime: &str) -> bool {
    matches!(
        mime.split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "image/heic" | "image/heif" | "image/heic-sequence" | "image/heif-sequence" | "image/avif"
    )
}

/// Grösser ist kein ehrlicher EXIF-Block.
const EXIF_HOECHSTENS: u64 = 256 * 1024;

fn zahl(b: &[u8], i: usize, bytes: usize) -> Option<u64> {
    let teil = b.get(i..i.checked_add(bytes)?)?;
    Some(teil.iter().fold(0, |w, z| (w << 8) | u64::from(*z)))
}

/// Die Kästen in `b`: (Typ, Inhalt). Ein abgeschnittener letzter Kasten zählt
/// mit dem, was da ist.
fn kaesten(b: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    let mut i = 0usize;
    std::iter::from_fn(move || {
        let laenge = zahl(b, i, 4)?;
        let typ = b.get(i + 4..i + 8)?;
        let (kopf, laenge) = match laenge {
            0 => (8, (b.len() - i) as u64),
            1 => (16, zahl(b, i + 8, 8)?),
            l => (8, l),
        };
        let ende = i.checked_add(usize::try_from(laenge).ok()?)?;
        let inhalt = b.get(i + kopf..ende.min(b.len()))?;
        i = ende;
        Some((typ, inhalt))
    })
}

fn kasten<'a>(b: &'a [u8], typ: &[u8; 4]) -> Option<&'a [u8]> {
    kaesten(b)
        .find(|(t, _)| *t == typ)
        .map(|(_, inhalt)| inhalt)
}

/// Die Nummer des Eintrags „Exif“ aus `iinf`.
fn exif_nummer(iinf: &[u8]) -> Option<u64> {
    let eintraege = iinf.get(if iinf.first()? == &0 { 6 } else { 8 }..)?;
    kaesten(eintraege).find_map(|(typ, e)| {
        let (breite, version) = match e.first()? {
            2 => (2, true),
            3 => (4, true),
            _ => (2, false),
        };
        // Danach: Schutz (2 Bytes), dann die Art.
        (typ == b"infe" && version && e.get(4 + breite + 2..4 + breite + 6)? == b"Exif")
            .then(|| zahl(e, 4, breite))?
    })
}

/// Wo der Eintrag `nummer` liegt: (Anfang, Länge) in der Datei.
fn stelle(iloc: &[u8], nummer: u64) -> Option<(u64, u64)> {
    let version = *iloc.first()?;
    let breiten = zahl(iloc, 4, 2)?;
    let (offset_b, laenge_b, basis_b, index_b) = (
        (breiten >> 12 & 15) as usize,
        (breiten >> 8 & 15) as usize,
        (breiten >> 4 & 15) as usize,
        if version == 0 {
            0
        } else {
            (breiten & 15) as usize
        },
    );
    let nr_b = if version < 2 { 2 } else { 4 };
    let anzahl = zahl(iloc, 6, nr_b)?;
    let mut i = 6 + nr_b;
    for _ in 0..anzahl {
        let nr = zahl(iloc, i, nr_b)?;
        i += nr_b;
        let mut art = 0;
        if version > 0 {
            art = zahl(iloc, i, 2)? & 15;
            i += 2;
        }
        i += 2; // Datei-Verweis
        let basis = zahl(iloc, i, basis_b)?;
        i += basis_b;
        let teile = zahl(iloc, i, 2)?;
        i += 2;
        if nr == nummer {
            // Nur ein Stück an einer Stelle der Datei – so schreiben es alle.
            if art != 0 || teile != 1 {
                return None;
            }
            i += index_b;
            let anfang = basis.checked_add(zahl(iloc, i, offset_b)?)?;
            return Some((anfang, zahl(iloc, i + offset_b, laenge_b)?));
        }
        i += usize::try_from(teile).ok()? * (index_b + offset_b + laenge_b);
    }
    None
}

/// (Anfang, Länge) des EXIF-Eintrags aus dem Inhalt des Kastens `meta`.
pub fn exif_stelle(meta: &[u8]) -> Option<(u64, u64)> {
    // Ein „FullBox“: vier Bytes Version und Schalter zuerst.
    let meta = meta.get(4..)?;
    let (anfang, laenge) = stelle(kasten(meta, b"iloc")?, exif_nummer(kasten(meta, b"iinf")?)?)?;
    (laenge > 4 && laenge <= EXIF_HOECHSTENS).then_some((anfang, laenge))
}

/// Der TIFF-Block aus dem Eintrag: Vorn steht, wie viel davor zu überspringen ist.
pub fn tiff(eintrag: &[u8]) -> Option<&[u8]> {
    let weg = usize::try_from(zahl(eintrag, 0, 4)?).ok()?;
    eintrag.get(4usize.checked_add(weg)?..)
}

/// Ein kleinster HEIC-Behälter um einen TIFF-Block – für Tests.
#[doc(hidden)]
pub fn heic_mit_exif(tiff: &[u8]) -> Vec<u8> {
    fn box_(typ: &[u8; 4], inhalt: &[u8]) -> Vec<u8> {
        let mut b = ((inhalt.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend_from_slice(typ);
        b.extend_from_slice(inhalt);
        b
    }
    let ftyp = box_(b"ftyp", b"heic\0\0\0\0mif1heic");
    let infe = |nr: u8, art: &[u8; 4]| {
        let mut i = vec![2, 0, 0, 0, 0, nr, 0, 0];
        i.extend_from_slice(art);
        i.push(0);
        box_(b"infe", &i)
    };
    let mut iinf = vec![0, 0, 0, 0, 0, 2];
    iinf.extend(infe(1, b"hvc1"));
    iinf.extend(infe(2, b"Exif"));
    let bauen = |anfang: u32| {
        let mut iloc = vec![1, 0, 0, 0, 0x44, 0, 0, 2];
        for (nr, a, l) in [(1u8, anfang, 0u32), (2, anfang, tiff.len() as u32 + 10)] {
            iloc.extend_from_slice(&[0, nr, 0, 0, 0, 0, 0, 1]);
            iloc.extend_from_slice(&a.to_be_bytes());
            iloc.extend_from_slice(&l.to_be_bytes());
        }
        let mut meta = vec![0, 0, 0, 0];
        meta.extend(box_(b"iinf", &iinf));
        meta.extend(box_(b"iloc", &iloc));
        let mut alles = ftyp.clone();
        alles.extend(box_(b"meta", &meta));
        alles
    };
    let anfang = bauen(0).len() as u32 + 8;
    let mut datei = bauen(anfang);
    let mut daten = 6u32.to_be_bytes().to_vec();
    daten.extend_from_slice(b"Exif\0\0");
    daten.extend_from_slice(tiff);
    datei.extend(box_(b"mdat", &daten));
    datei
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exif_im_behaelter_gefunden() {
        let datei = heic_mit_exif(b"II*\0Inhalt");
        let (a, l) = exif_stelle(kasten(&datei, b"meta").unwrap()).unwrap();
        let eintrag = &datei[a as usize..(a + l) as usize];
        assert_eq!(tiff(eintrag).unwrap(), b"II*\0Inhalt");
    }

    #[test]
    fn kaputtes_ergibt_nichts() {
        let datei = heic_mit_exif(b"II*\0Inhalt");
        for bis in 0..datei.len() {
            // Abgeschnitten: nie ein Absturz.
            if let Some(meta) = kasten(&datei[..bis], b"meta") {
                let _ = exif_stelle(meta);
            }
        }
        assert_eq!(exif_stelle(b"\xFF\xD8\xFF\xE1 kein HEIC"), None);
        assert_eq!(tiff(&[255, 255, 255, 255, 0]), None);
    }

    #[test]
    fn arten() {
        assert!(ist_heif("image/HEIC; x=1"));
        assert!(ist_heif("image/avif"));
        assert!(!ist_heif("image/jpeg"));
    }
}
