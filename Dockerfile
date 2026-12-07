FROM python:3.12-slim

WORKDIR /app

# Install Tesseract OCR, Chromium (for URL Screenshot/PDF), and system libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    chromium \
    libqpdf-dev \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend

WORKDIR /app/backend
RUN mkdir -p /app/backend/temp_files /app/backend/data

ENV APP_HOST=0.0.0.0
ENV TEMP_DIR=/app/backend/temp_files
ENV DATABASE_PATH=/app/backend/data/app.db
ENV FRONTEND_DIR=/app/frontend

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
