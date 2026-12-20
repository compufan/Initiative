# Übersetzer für Initiative – siehe dienst.py und docs/DEPLOYMENT.md.
#
# Feste Versionen überall: Ein neues Abbild soll ein bewusster Schritt sein,
# kein Nebeneffekt eines Neubaus.
FROM python:3.12.8-slim-bookworm

# ctranslate2 (MIT) und sentencepiece (Apache-2.0) bringen fertige Räder für
# x86_64 und aarch64 mit – kein Compiler im Abbild. langdetect (Apache-2.0)
# nur für Anfragen ohne Ausgangssprache.
RUN pip install --no-cache-dir \
      ctranslate2==4.6.0 \
      sentencepiece==0.2.0 \
      langdetect==1.0.9 \
 && useradd --system --uid 10001 --home-dir /modelle uebersetzer \
 && mkdir -p /modelle && chown uebersetzer /modelle

WORKDIR /app
COPY dienst.py argos-index.json pruefsummen-fest.json ./

# Weniger Speicher-Arenen: glibc gibt entladene Modelle sonst nur zögerlich
# an das System zurück.
ENV MALLOC_ARENA_MAX=2 \
    PYTHONUNBUFFERED=1 \
    UEBERSETZER_MODELLE=/modelle

USER uebersetzer
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5000/health', timeout=4)"]
CMD ["python", "dienst.py", "dienen"]
