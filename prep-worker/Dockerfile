# UpfitOutreach data prep pipeline worker.
# Deployed on Render as an always-on background worker (dev + prod services).
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Install dependencies first (better layer caching) — package metadata + source.
COPY pyproject.toml README.md ./
COPY worker ./worker
RUN pip install --upgrade pip && pip install .

# Playwright browser + its OS dependencies (used by the crawl stage, Piece 14).
RUN playwright install --with-deps chromium

# Seed + shared schema definitions.
COPY seed ./seed
COPY schema ./schema

# The worker reads/writes the prep DB but NEVER runs migrations.
CMD ["python", "-m", "worker"]
