# Document scanner image, deployed to Google Cloud Run (see README); also runs anywhere with Docker.
#
#   docker build -t kenzol-scanner scanner
#   docker run -p 8080:8080 -e SCANNER_API_KEY=<long random value> kenzol-scanner
#
# The OCR, layout and table models are downloaded while the image is built, so an instance
# that starts from zero only has to load them, not download about 2 GB again.
FROM python:3.11-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Run as an unprivileged user; the model caches live in its home folder.
RUN useradd --create-home --uid 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=2
WORKDIR /home/user/app

# CPU-only PyTorch: the default Linux wheels bundle about 3 GB of GPU libraries Cloud Run cannot use.
COPY --chown=user requirements.txt .
RUN pip install --no-cache-dir --user --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt

COPY --chown=user app.py scan.py register_fields.py zones.py gemini.py backup.py ./
RUN python -c "from scan import build_converter; build_converter()"

# Cloud Run tells the container which port to listen on through PORT.
ENV PORT=8080
EXPOSE 8080
CMD exec uvicorn app:app --host 0.0.0.0 --port "$PORT" --timeout-keep-alive 30
