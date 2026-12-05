FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim

WORKDIR /app

# OpenCV / PyMuPDF runtime libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml uv.lock* ./
RUN uv sync --no-dev --no-install-project

COPY src ./src

EXPOSE 8001

CMD ["uv", "run", "--no-dev", "uvicorn", "app:app", "--app-dir", "src", "--host", "0.0.0.0", "--port", "8001"]
