//! Ein Präfix vor jedem Schlüssel – die Ablage einer weiteren Instanz.
//!
//! Alle Instanzen teilen sich die Treiber (dieselbe Platte, denselben Eimer,
//! dieselben Verbindungen zur Storage-Box). Damit sich ihre Dateien nie
//! begegnen, liegt jede weitere Instanz unter `i/<id>/…`. Der Präfix sitzt
//! INNEN, direkt am Treiber: Die Datenbank der Instanz, die Weiche (die dort
//! nachsieht, ob warm oder kalt) und der Tresor sehen die Schlüssel ohne
//! Präfix, so wie die erste Instanz auch. Kein Schlüssel einer Instanz kann
//! damit eine Datei ausserhalb ihres Präfixes treffen – auch nicht einer mit
//! `..`, den die Treiber ohnehin ablehnen.

use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;
use axum::body::Bytes;

use super::{ByteRange, DownloadOptions, ObjectStream, ObjektInfo, PresignedUpload, Storage};
use crate::error::AppResult;

pub struct Praefix {
    innen: Arc<dyn Storage>,
    praefix: String,
}

impl Praefix {
    pub fn neu(innen: Arc<dyn Storage>, praefix: String) -> Self {
        Self { innen, praefix }
    }

    fn voll(&self, key: &str) -> String {
        format!("{}{}", self.praefix, key.trim_start_matches('/'))
    }
}

#[async_trait]
impl Storage for Praefix {
    fn kind(&self) -> &'static str {
        self.innen.kind()
    }

    fn supports_presigned_upload(&self) -> bool {
        self.innen.supports_presigned_upload()
    }

    fn presign_upload(&self, key: &str, mime: &str) -> AppResult<PresignedUpload> {
        self.innen.presign_upload(&self.voll(key), mime)
    }

    fn download_url(&self, key: &str, options: &DownloadOptions) -> AppResult<Option<String>> {
        self.innen.download_url(&self.voll(key), options)
    }

    async fn adresse(&self, key: &str, options: &DownloadOptions) -> AppResult<Option<String>> {
        self.innen.adresse(&self.voll(key), options).await
    }

    async fn put(&self, key: &str, body: Bytes, mime: &str) -> AppResult<()> {
        self.innen.put(&self.voll(key), body, mime).await
    }

    async fn put_datei(&self, key: &str, pfad: &Path, mime: &str) -> AppResult<()> {
        self.innen.put_datei(&self.voll(key), pfad, mime).await
    }

    async fn uebernehmen(&self, key: &str, pfad: &Path, mime: &str) -> AppResult<()> {
        self.innen.uebernehmen(&self.voll(key), pfad, mime).await
    }

    fn lokaler_pfad(&self, key: &str) -> Option<std::path::PathBuf> {
        self.innen.lokaler_pfad(&self.voll(key))
    }

    async fn read(&self, key: &str, range: Option<ByteRange>) -> AppResult<Option<ObjectStream>> {
        self.innen.read(&self.voll(key), range).await
    }

    async fn delete(&self, key: &str) -> AppResult<()> {
        self.innen.delete(&self.voll(key)).await
    }

    async fn kapazitaet(&self) -> Option<(u64, u64)> {
        self.innen.kapazitaet().await
    }

    /// Nur die eigenen Objekte, ohne Präfix – so wie die Datenbank sie kennt.
    async fn auflisten(&self) -> AppResult<Option<Vec<ObjektInfo>>> {
        Ok(self.innen.auflisten().await?.map(|alle| {
            alle.into_iter()
                .filter_map(|objekt| {
                    objekt
                        .key
                        .strip_prefix(&self.praefix)
                        .map(|rest| ObjektInfo {
                            key: rest.to_string(),
                            size: objekt.size,
                        })
                })
                .collect()
        }))
    }

    // `beenden` bewusst nicht weitergereicht: Die Treiber gehören allen
    // Instanzen, geschlossen werden sie einmal, mit der ersten.

    async fn zustand(&self) -> Option<String> {
        self.innen.zustand().await
    }

    async fn teilreste_raeumen(&self, aelter_als: std::time::Duration) -> AppResult<usize> {
        self.innen.teilreste_raeumen(aelter_als).await
    }
}

/**
 * Die Ablage der ersten Instanz, wenn es weitere gibt: Schlüssel ohne
 * Präfix wie bisher – nur beim Auflisten (Konsistenzcheck) fallen die
 * Dateien der anderen Instanzen (`i/…`) heraus, sonst hielte der Check sie
 * für verwaist.
 */
pub struct OhneFremde {
    innen: Arc<dyn Storage>,
}

impl OhneFremde {
    pub fn neu(innen: Arc<dyn Storage>) -> Self {
        Self { innen }
    }
}

#[async_trait]
impl Storage for OhneFremde {
    fn kind(&self) -> &'static str {
        self.innen.kind()
    }
    fn supports_presigned_upload(&self) -> bool {
        self.innen.supports_presigned_upload()
    }
    fn presign_upload(&self, key: &str, mime: &str) -> AppResult<PresignedUpload> {
        self.innen.presign_upload(key, mime)
    }
    fn download_url(&self, key: &str, options: &DownloadOptions) -> AppResult<Option<String>> {
        self.innen.download_url(key, options)
    }
    async fn adresse(&self, key: &str, options: &DownloadOptions) -> AppResult<Option<String>> {
        self.innen.adresse(key, options).await
    }
    async fn put(&self, key: &str, body: Bytes, mime: &str) -> AppResult<()> {
        self.innen.put(key, body, mime).await
    }
    async fn put_datei(&self, key: &str, pfad: &Path, mime: &str) -> AppResult<()> {
        self.innen.put_datei(key, pfad, mime).await
    }
    async fn uebernehmen(&self, key: &str, pfad: &Path, mime: &str) -> AppResult<()> {
        self.innen.uebernehmen(key, pfad, mime).await
    }
    fn lokaler_pfad(&self, key: &str) -> Option<std::path::PathBuf> {
        self.innen.lokaler_pfad(key)
    }
    async fn read(&self, key: &str, range: Option<ByteRange>) -> AppResult<Option<ObjectStream>> {
        self.innen.read(key, range).await
    }
    async fn delete(&self, key: &str) -> AppResult<()> {
        self.innen.delete(key).await
    }
    async fn kapazitaet(&self) -> Option<(u64, u64)> {
        self.innen.kapazitaet().await
    }
    async fn auflisten(&self) -> AppResult<Option<Vec<ObjektInfo>>> {
        Ok(self.innen.auflisten().await?.map(|alle| {
            alle.into_iter()
                .filter(|objekt| !objekt.key.starts_with("i/"))
                .collect()
        }))
    }
    async fn beenden(&self) {
        self.innen.beenden().await
    }
    async fn zustand(&self) -> Option<String> {
        self.innen.zustand().await
    }
    async fn teilreste_raeumen(&self, aelter_als: std::time::Duration) -> AppResult<usize> {
        self.innen.teilreste_raeumen(aelter_als).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::local::LocalStorage;

    #[tokio::test]
    async fn zwei_instanzen_sehen_nur_ihre_dateien() {
        let wurzel = std::env::temp_dir().join(format!("praefix-{}", uuid::Uuid::now_v7()));
        let platte: Arc<dyn Storage> = Arc::new(LocalStorage::new(&wurzel.to_string_lossy()));
        let a = Praefix::neu(platte.clone(), "i/2/".into());
        let b = Praefix::neu(platte.clone(), "i/3/".into());
        a.put("bild/x.png", Bytes::from_static(b"A"), "image/png")
            .await
            .unwrap();
        assert!(b.read("bild/x.png", None).await.unwrap().is_none());
        assert!(a.read("bild/x.png", None).await.unwrap().is_some());
        assert!(platte.read("bild/x.png", None).await.unwrap().is_none());
        let _ = tokio::fs::remove_dir_all(&wurzel).await;
    }
}
