//! Wo ein Foto entstand: GPS aus EXIF (JPEG `APP1`, PNG `eXIf`, WebP `EXIF`).
//!
//! Nur der Kopf der Datei wird gelesen (wie `services::aufnahme`). Fotos, die
//! die App für den Chat neu rechnet, haben keinen Ort mehr (absichtlich);
//! Originale in Sammlungen schon – dort ist der Ort ohnehin in der Datei,
//! die jede Person mit Zugriff herunterladen kann.

fn u16_aus(b: &[u8], i: usize, le: bool) -> Option<u16> {
    let z = b.get(i..i + 2)?;
    Some(if le {
        u16::from_le_bytes([z[0], z[1]])
    } else {
        u16::from_be_bytes([z[0], z[1]])
    })
}

fn u32_aus(b: &[u8], i: usize, le: bool) -> Option<u32> {
    let z = b.get(i..i + 4)?;
    let z = [z[0], z[1], z[2], z[3]];
    Some(if le {
        u32::from_le_bytes(z)
    } else {
        u32::from_be_bytes(z)
    })
}

/// Grad, Minuten, Sekunden (drei RATIONAL ab `o`) → Grad.
fn grad(tiff: &[u8], o: usize, le: bool) -> Option<f64> {
    let mut wert = 0.0;
    for (n, teiler) in [1.0, 60.0, 3600.0].iter().enumerate() {
        let zaehler = f64::from(u32_aus(tiff, o + n * 8, le)?);
        let nenner = f64::from(u32_aus(tiff, o + n * 8 + 4, le)?);
        if nenner == 0.0 {
            if zaehler == 0.0 {
                continue;
            }
            return None;
        }
        wert += zaehler / nenner / teiler;
    }
    Some(wert)
}

/// Breite und Länge aus einem TIFF-Block (Inhalt eines EXIF-Segments).
pub fn aus_tiff(tiff: &[u8]) -> Option<(f64, f64)> {
    let tiff = tiff.strip_prefix(b"Exif\0\0").unwrap_or(tiff);
    let le = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if u16_aus(tiff, 2, le)? != 42 {
        return None;
    }
    let ifd0 = u32_aus(tiff, 4, le)? as usize;
    let anzahl = usize::from(u16_aus(tiff, ifd0, le)?).min(512);
    let mut gps = None;
    for n in 0..anzahl {
        let e = ifd0 + 2 + n * 12;
        if u16_aus(tiff, e, le)? == 0x8825 {
            gps = Some(u32_aus(tiff, e + 8, le)? as usize);
        }
    }
    let gps = gps?;
    let anzahl = usize::from(u16_aus(tiff, gps, le)?).min(64);
    let (mut lat, mut lon, mut nord, mut ost) = (None, None, true, true);
    for n in 0..anzahl {
        let e = gps + 2 + n * 12;
        let tag = u16_aus(tiff, e, le)?;
        match tag {
            1 => nord = tiff.get(e + 8) != Some(&b'S'),
            3 => ost = tiff.get(e + 8) != Some(&b'W'),
            2 | 4 => {
                let o = u32_aus(tiff, e + 8, le)? as usize;
                let wert = grad(tiff, o, le);
                if tag == 2 {
                    lat = wert;
                } else {
                    lon = wert;
                }
            }
            _ => {}
        }
    }
    let (lat, lon) = (lat?, lon?);
    let lat = if nord { lat } else { -lat };
    let lon = if ost { lon } else { -lon };
    // 0/0 schreiben Kameras ohne Empfang.
    if !(-90.0..=90.0).contains(&lat)
        || !(-180.0..=180.0).contains(&lon)
        || (lat == 0.0 && lon == 0.0)
    {
        return None;
    }
    Some((lat, lon))
}

fn suchen(b: &[u8], muster: &[u8]) -> Option<usize> {
    b.windows(muster.len()).position(|w| w == muster)
}

/// Den Ort aus dem Anfang einer Bilddatei.
pub fn aus_bild(kopf: &[u8]) -> Option<(f64, f64)> {
    if kopf.starts_with(&[0xFF, 0xD8]) {
        let i = suchen(kopf, b"Exif\0\0")?;
        aus_tiff(&kopf[i..])
    } else if kopf.starts_with(b"\x89PNG\r\n\x1a\n") {
        let i = suchen(kopf, b"eXIf")?;
        aus_tiff(kopf.get(i + 4..)?)
    } else if kopf.len() >= 12 && &kopf[..4] == b"RIFF" && &kopf[8..12] == b"WEBP" {
        let i = suchen(kopf, b"EXIF")?;
        aus_tiff(kopf.get(i + 8..)?)
    } else {
        None
    }
}

/// Ein JPEG-Kopf mit GPS-IFD (Breite N/S, Länge O/W) – für Tests, auch die
/// Integrationstests in `tests/`.
#[doc(hidden)]
pub fn jpeg_mit_ort(lat: f64, lon: f64) -> Vec<u8> {
    let mut t: Vec<u8> = b"II".to_vec();
    t.extend_from_slice(&42u16.to_le_bytes());
    t.extend_from_slice(&8u32.to_le_bytes());
    // IFD0: ein Eintrag (GPS-Zeiger).
    t.extend_from_slice(&1u16.to_le_bytes());
    t.extend_from_slice(&0x8825u16.to_le_bytes());
    t.extend_from_slice(&4u16.to_le_bytes());
    t.extend_from_slice(&1u32.to_le_bytes());
    let gps = 8 + 2 + 12 + 4;
    t.extend_from_slice(&(gps as u32).to_le_bytes());
    t.extend_from_slice(&0u32.to_le_bytes());
    // GPS-IFD: vier Einträge, Daten dahinter.
    let daten = gps + 2 + 4 * 12 + 4;
    t.extend_from_slice(&4u16.to_le_bytes());
    let eintrag = |t: &mut Vec<u8>, tag: u16, typ: u16, zahl: u32, wert: [u8; 4]| {
        t.extend_from_slice(&tag.to_le_bytes());
        t.extend_from_slice(&typ.to_le_bytes());
        t.extend_from_slice(&zahl.to_le_bytes());
        t.extend_from_slice(&wert);
    };
    eintrag(
        &mut t,
        1,
        2,
        2,
        [if lat < 0.0 { b'S' } else { b'N' }, 0, 0, 0],
    );
    eintrag(&mut t, 2, 5, 3, (daten as u32).to_le_bytes());
    eintrag(
        &mut t,
        3,
        2,
        2,
        [if lon < 0.0 { b'W' } else { b'E' }, 0, 0, 0],
    );
    eintrag(&mut t, 4, 5, 3, (daten as u32 + 24).to_le_bytes());
    t.extend_from_slice(&0u32.to_le_bytes());
    for wert in [lat.abs(), lon.abs()] {
        let g = wert.trunc();
        let m = ((wert - g) * 60.0).trunc();
        let s = ((wert - g) * 60.0 - m) * 60.0;
        for (z, n) in [
            (g as u32, 1u32),
            (m as u32, 1),
            ((s * 1000.0).round() as u32, 1000),
        ] {
            t.extend_from_slice(&z.to_le_bytes());
            t.extend_from_slice(&n.to_le_bytes());
        }
    }
    let mut j = vec![0xFF, 0xD8, 0xFF, 0xE1];
    j.extend_from_slice(&((t.len() + 8) as u16).to_be_bytes());
    j.extend_from_slice(b"Exif\0\0");
    j.extend_from_slice(&t);
    j.extend_from_slice(&[0xFF, 0xD9]);
    j
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ort_aus_jpeg_auch_im_westen_und_sueden() {
        let (lat, lon) = aus_bild(&jpeg_mit_ort(48.137, 11.575)).unwrap();
        assert!((lat - 48.137).abs() < 1e-4 && (lon - 11.575).abs() < 1e-4);
        let (lat, lon) = aus_bild(&jpeg_mit_ort(-33.86, -70.65)).unwrap();
        assert!(lat < -33.0 && lon < -70.0);
        assert_eq!(aus_bild(&jpeg_mit_ort(0.0, 0.0)), None);
        assert_eq!(aus_bild(b"\xFF\xD8\xFF\xD9"), None);
    }
}
