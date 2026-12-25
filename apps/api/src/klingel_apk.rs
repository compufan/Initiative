//! Die Klingel-App für Android: fertig gebaut dabei, unterschrieben hier.
//!
//! Android nimmt eine App nur unterschrieben an und ein Update nur vom
//! selben Schlüssel. Der gehört weder ins (öffentliche) Repository noch soll
//! ihn jemand von Hand verwalten: Der Server legt ihn beim ersten Bedarf in
//! der Datenbank an (Tabelle in Schema `public`), dort liegt er auch in der
//! Sicherung. Geht er verloren, muss man die App einmal neu installieren.
//!
//! Verfahren: APK Signature Scheme v2 (ab Android 7) mit ECDSA P-256 –
//! <https://source.android.com/docs/security/features/apksigning/v2>.

use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::pkcs8::EncodePublicKey;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tokio::sync::OnceCell;

/// Gebaut aus `apps/klingel` (siehe dort README.md), noch ohne Unterschrift.
const ROH: &[u8] = include_bytes!("../klingel/initiative-klingel.apk");

const ECDSA_SHA256: u32 = 0x0201;
const BLOCK_V2: u32 = 0x7109_871a;
const MARKE: &[u8] = b"APK Sig Block 42";

/// Die unterschriebene App. Sie entsteht einmal je Prozess.
pub async fn unterschrieben(pool: &PgPool) -> Result<&'static [u8], String> {
    static FERTIG: OnceCell<Vec<u8>> = OnceCell::const_new();
    FERTIG
        .get_or_try_init(|| async {
            let (schluessel, zertifikat) = schluessel(pool).await?;
            unterschreiben(ROH, &schluessel, &zertifikat)
        })
        .await
        .map(Vec::as_slice)
}

/// Erst anlegen, dann lesen: Starten zwei Prozesse zugleich, gilt eine Zeile.
async fn schluessel(pool: &PgPool) -> Result<(SigningKey, Vec<u8>), String> {
    let neu = SigningKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
    let zertifikat = zertifikat(&neu)?;
    let db = |f: sqlx::Error| f.to_string();
    sqlx::query(
        "insert into klingel_signatur (id, schluessel, zertifikat) values (1, $1, $2)
         on conflict (id) do nothing",
    )
    .bind(neu.to_bytes().as_slice())
    .bind(&zertifikat)
    .execute(pool)
    .await
    .map_err(db)?;
    let (geheim, zertifikat): (Vec<u8>, Vec<u8>) =
        sqlx::query_as("select schluessel, zertifikat from klingel_signatur where id = 1")
            .fetch_one(pool)
            .await
            .map_err(db)?;
    let schluessel = SigningKey::from_slice(&geheim).map_err(|f| f.to_string())?;
    Ok((schluessel, zertifikat))
}

/* ---------- X.509, gerade so viel wie nötig ------------------------------- */

fn der(art: u8, teile: &[&[u8]]) -> Vec<u8> {
    let inhalt = teile.concat();
    let mut aus = vec![art];
    match inhalt.len() {
        n @ 0..=127 => aus.push(n as u8),
        n @ 128..=255 => aus.extend([0x81, n as u8]),
        n => aus.extend([0x82, (n >> 8) as u8, n as u8]),
    }
    aus.extend(inhalt);
    aus
}

/// Selbst ausgestellt, 50 Jahre gültig. Android prüft nur, dass es dasselbe bleibt.
fn zertifikat(schluessel: &SigningKey) -> Result<Vec<u8>, String> {
    let spki = oeffentlich(schluessel)?;
    // ecdsa-with-SHA256 (1.2.840.10045.4.3.2)
    let verfahren = der(0x30, &[&[0x06, 8, 0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]]);
    // CN=Initiative Klingel
    let name = der(
        0x30,
        &[&der(
            0x31,
            &[&der(
                0x30,
                &[&[0x06, 3, 0x55, 4, 3], &der(0x0c, &[b"Initiative Klingel"])],
            )],
        )],
    );
    let gueltig = der(
        0x30,
        &[
            &der(0x17, &[b"260101000000Z"]),
            &der(0x18, &[b"20760101000000Z"]),
        ],
    );
    let kern = der(
        0x30,
        &[&[0x02, 1, 1], &verfahren, &name, &gueltig, &name, &spki],
    );
    let unterschrift: Signature = schluessel.sign(&kern);
    let bits = der(0x03, &[&[0], unterschrift.to_der().as_bytes()]);
    Ok(der(0x30, &[&kern, &verfahren, &bits]))
}

fn oeffentlich(schluessel: &SigningKey) -> Result<Vec<u8>, String> {
    Ok(schluessel
        .verifying_key()
        .to_public_key_der()
        .map_err(|f| f.to_string())?
        .into_vec())
}

/* ---------- APK Signature Scheme v2 --------------------------------------- */

/// Mit vorangestellter Länge (u32, little endian), wie überall im Format.
fn lang(teile: &[&[u8]]) -> Vec<u8> {
    let inhalt = teile.concat();
    let mut aus = (inhalt.len() as u32).to_le_bytes().to_vec();
    aus.extend(inhalt);
    aus
}

pub fn unterschreiben(
    apk: &[u8],
    schluessel: &SigningKey,
    zertifikat: &[u8],
) -> Result<Vec<u8>, String> {
    // Ende des Zips (EOCD, hier immer ohne Kommentar) und sein Verzeichnis.
    let ende = apk.len().checked_sub(22).ok_or("keine APK")?;
    if apk[ende..ende + 4] != *b"PK\x05\x06" {
        return Err("Zip-Ende nicht gefunden".into());
    }
    let zahl = |ab: usize| u32::from_le_bytes([apk[ab], apk[ab + 1], apk[ab + 2], apk[ab + 3]]);
    let verzeichnis = zahl(ende + 16) as usize;
    if verzeichnis + zahl(ende + 12) as usize != ende {
        return Err("Zip-Verzeichnis passt nicht".into());
    }

    // Prüfsumme über Stücke von höchstens 1 MiB. Das Verzeichnis beginnt
    // dabei gedacht dort, wo der Block eingefügt wird – also wie jetzt.
    let mut stuecke = Vec::new();
    for teil in [&apk[..verzeichnis], &apk[verzeichnis..ende], &apk[ende..]] {
        for stueck in teil.chunks(1 << 20) {
            let mut h = Sha256::new();
            h.update([0xa5]);
            h.update((stueck.len() as u32).to_le_bytes());
            h.update(stueck);
            stuecke.push(h.finalize());
        }
    }
    let mut h = Sha256::new();
    h.update([0x5a]);
    h.update((stuecke.len() as u32).to_le_bytes());
    for s in &stuecke {
        h.update(s);
    }
    let summe = h.finalize();

    let art = ECDSA_SHA256.to_le_bytes();
    let daten = [
        lang(&[&lang(&[&art, &lang(&[&summe])])]),
        lang(&[&lang(&[zertifikat])]),
        lang(&[]),
    ]
    .concat();
    let unterschrift: Signature = schluessel.sign(&daten);
    let unterzeichner = lang(&[
        &lang(&[&daten]),
        &lang(&[&lang(&[&art, &lang(&[unterschrift.to_der().as_bytes()])])]),
        &lang(&[&oeffentlich(schluessel)?]),
    ]);
    let wert = lang(&[&unterzeichner]);

    let paar = [
        &(wert.len() as u64 + 4).to_le_bytes()[..],
        &BLOCK_V2.to_le_bytes(),
        &wert,
    ]
    .concat();
    let laenge = (paar.len() as u64 + 24).to_le_bytes();
    let block = [&laenge[..], &paar, &laenge, MARKE].concat();

    let mut aus = Vec::with_capacity(apk.len() + block.len());
    aus.extend(&apk[..verzeichnis]);
    aus.extend(&block);
    aus.extend(&apk[verzeichnis..ende + 16]);
    aus.extend(((verzeichnis + block.len()) as u32).to_le_bytes());
    aus.extend(&apk[ende + 20..]);
    Ok(aus)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Mit `KLINGEL_APK_ZIEL=/pfad/a.apk` legt der Test sie zum Prüfen mit
    /// `apksigner verify` ab.
    #[test]
    fn unterschrift_steht_vor_dem_verzeichnis() {
        let schluessel = SigningKey::from_slice(&[7; 32]).unwrap();
        let zertifikat = zertifikat(&schluessel).unwrap();
        let fertig = unterschreiben(ROH, &schluessel, &zertifikat).unwrap();
        let ende = fertig.len() - 22;
        let ab = u32::from_le_bytes(fertig[ende + 16..ende + 20].try_into().unwrap()) as usize;
        assert_eq!(&fertig[ab - 16..ab], MARKE);
        assert_eq!(&fertig[ab..ab + 4], b"PK\x01\x02");
        assert_eq!(
            fertig,
            unterschreiben(ROH, &schluessel, &zertifikat).unwrap()
        );
        assert!(unterschreiben(&ROH[..ROH.len() - 1], &schluessel, &zertifikat).is_err());
        if let Ok(ziel) = std::env::var("KLINGEL_APK_ZIEL") {
            std::fs::write(ziel, fertig).unwrap();
        }
    }
}
