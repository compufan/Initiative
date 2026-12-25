# Inhalte erschliessen für die Kontextsuche – siehe dienst.py und
# docs/DEPLOYMENT.md, „Inhaltssuche“.
#
# Feste Versionen überall: Ein neues Abbild soll ein bewusster Schritt sein.
FROM python:3.12.8-slim-bookworm

# OCR: PP-OCRv6 (Modelle beim ersten Gebrauch, Apache-2.0) über onnxruntime
# (MIT) und opencv-python-headless (Apache-2.0); Tesseract 5 (Apache-2.0)
# mit tessdata Deutsch/Englisch (Apache-2.0) bleibt als Ersatz. pypdfium2
# (Apache-2.0/BSD-3) bringt PDFium als fertiges Rad mit, tokenizers
# (Apache-2.0) ebenso – kein Compiler im Abbild. sentencepiece (Apache-2.0)
# zerlegt Suchtexte für das Bildmodell.
#
# ffmpeg/ffprobe für Videobilder: das Debian-Paket, gebaut mit --enable-gpl,
# also GPL-2.0-or-later. Es läuft nur als eigener Prozess und unverändert; die
# Quellen gibt es bei Debian (`apt-get source ffmpeg`, snapshot.debian.org).
#
# heif-convert für HEIC/AVIF-Fotos (iPhone): Debian-Paket libheif-examples –
# das Programm MIT, die Bibliotheken libheif und libde265 LGPL-3.0-or-later,
# x265 (nur mitgeladen) GPL-2.0-or-later. Wie ffmpeg unverändert und nur als
# eigener Prozess; Quellen mit `apt-get source libheif libde265 x265`.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libheif-examples tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng unzip curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir \
      numpy==2.2.1 \
      onnxruntime==1.20.1 \
      tokenizers==0.21.0 \
      pypdfium2==4.30.1 \
      sentencepiece==0.2.1 \
      opencv-python-headless==4.10.0.84 \
 && useradd --system --uid 10002 --home-dir /modelle erschliesser \
 && mkdir -p /modelle && chown erschliesser /modelle

WORKDIR /app
# Ortsliste für „Fotos aus München“: GeoNames, Städte ab 15 000 Einwohnern
# (rund 3 MB, CC BY 4.0 – Namensnennung in Datenschutz/Über). Beim Bau
# geholt, im Betrieb kein Netz dafür nötig.
RUN curl -fsSL -o /tmp/staedte.zip https://download.geonames.org/export/dump/cities15000.zip \
 && unzip -q /tmp/staedte.zip -d /app && rm /tmp/staedte.zip \
 && apt-get purge -y unzip curl && apt-get autoremove -y
COPY dienst.py gesicht.py ton.py handschrift.py handschrift_enc.onnx handschrift_dec.onnx ./

ENV MALLOC_ARENA_MAX=2 \
    PYTHONUNBUFFERED=1 \
    OMP_THREAD_LIMIT=1 \
    INHALT_MODELLE=/modelle

USER erschliesser
EXPOSE 5001
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5001/health', timeout=4)"]
CMD ["python", "dienst.py", "dienen"]
