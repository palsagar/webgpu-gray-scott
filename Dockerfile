FROM python:3.12-slim

WORKDIR /app

COPY pyproject.toml .
RUN pip install --no-cache-dir fastapi uvicorn

COPY server.py .
COPY static/ static/

ENV PORT=8002
# Umami analytics is injected at request time by UmamiInjectionMiddleware,
# driven by these runtime env vars — set them in Coolify. Empty default = inert.
ENV UMAMI_DOMAIN="" \
    UMAMI_ID=""
EXPOSE 8002

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:${PORT}/api/health')" || exit 1

CMD uvicorn server:app --host 0.0.0.0 --port ${PORT}
