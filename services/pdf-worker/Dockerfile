FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /app

# OpenCV / PyMuPDF runtime libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock* ./
COPY src ./src

RUN uv sync --no-dev

EXPOSE 8001

CMD ["uv", "run", "--no-dev", "uvicorn", "pdf_worker.app:app", "--host", "0.0.0.0", "--port", "8001"]
