# MediaPipe for the posture lab page, pinned and checksummed (see the script).
FROM alpine:3.21 AS mediapipe
RUN apk add --no-cache curl
COPY scripts/fetch-mediapipe.sh /
RUN sh /fetch-mediapipe.sh /vendor

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /bin/uv
# ffmpeg (with SVT-AV1) compresses the uploaded clips (app/clips.py)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy LIBRETA_DB=/data/libreta.db
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY app ./app
COPY --from=mediapipe /vendor ./app/static/vendor/mediapipe
RUN useradd -u 1000 -m libreta && mkdir -p /data && chown libreta /data
USER libreta
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8090/api/settings')"
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8090"]
