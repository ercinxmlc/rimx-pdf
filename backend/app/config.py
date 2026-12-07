from __future__ import annotations

from pathlib import Path
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "RimX PDF Suite"
    APP_HOST: str = "127.0.0.1"
    APP_PORT: int = 8000
    DEBUG: bool = True

    TEMP_DIR: str = "./temp_files"
    DATABASE_PATH: str = "./app.db"
    FRONTEND_DIR: str = "../frontend"

    MAX_FILE_SIZE_MB: int = 100
    FILE_RETENTION_MINUTES: int = 60
    CLEANUP_INTERVAL_SECONDS: int = 60

    CORS_ORIGINS: str = "http://localhost:8000,http://127.0.0.1:8000"

    ADMIN_USERNAME: str = "admin"
    ADMIN_PASSWORD: str = "admin123"
    ADMIN_SECRET_KEY: str = "change-this-secret-key"
    ADMIN_TOKEN_EXPIRE_HOURS: int = 12
    ADMIN_PATH: str = "/rimx-hq-94"

    TESSERACT_CMD: str = ""
    GEMINI_API_KEY: str = ""
    OLLAMA_URL: str = "http://127.0.0.1:11434"
    OLLAMA_API_KEY: str = ""
    OLLAMA_MODEL: str = "llama3.2"

    def _resolve_path(self, raw_path: str) -> Path:
        p = Path(raw_path)
        if p.is_absolute():
            return p
        return (BACKEND_ROOT / p).resolve()

    @property
    def temp_dir_path(self) -> Path:
        path = self._resolve_path(self.TEMP_DIR)
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def database_file_path(self) -> Path:
        path = self._resolve_path(self.DATABASE_PATH)
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def frontend_dir_path(self) -> Path:
        return self._resolve_path(self.FRONTEND_DIR)

    @property
    def max_file_size_bytes(self) -> int:
        return self.MAX_FILE_SIZE_MB * 1024 * 1024

    @property
    def cors_origins_list(self) -> List[str]:
        origins = [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        return origins or ["*"]


settings = Settings()
