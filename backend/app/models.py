from __future__ import annotations

from typing import Dict, List, Optional
from pydantic import BaseModel, Field


class JobLogSchema(BaseModel):
    id: str
    created_at: str
    expires_at: str
    tool: str
    mode: str
    original_filename: str
    output_filename: Optional[str] = None
    input_path: Optional[str] = None
    output_path: Optional[str] = None
    input_size_bytes: int = 0
    output_size_bytes: int = 0
    status: str
    client_ip: str = ""
    duration_ms: int = 0
    details: str = ""
    error_message: str = ""
    file_exists: bool = False


class ProcessResponse(BaseModel):
    job_id: str
    tool: str
    original_filename: str
    output_filename: str
    input_size_bytes: int
    output_size_bytes: int
    duration_ms: int
    download_url: str
    details: str = ""
    expires_at: str


class ClientEventRequest(BaseModel):
    tool: str = Field(..., max_length=64)
    original_filename: str = Field(..., max_length=255)
    output_filename: Optional[str] = Field(default=None, max_length=255)
    input_size_bytes: int = Field(default=0, ge=0)
    output_size_bytes: int = Field(default=0, ge=0)
    duration_ms: int = Field(default=0, ge=0)
    details: str = Field(default="Processed locally in browser", max_length=500)


class AdminLoginRequest(BaseModel):
    username: str
    password: str


class AdminLoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    username: str
    expires_in_hours: int


class AdminLogsResponse(BaseModel):
    total: int
    items: List[JobLogSchema]


class AdminStatsResponse(BaseModel):
    total_jobs: int
    completed_jobs: int
    failed_jobs: int
    active_file_jobs: int
    temp_files_on_disk: int
    temp_disk_usage_bytes: int
    retention_minutes: int
    tool_breakdown: Dict[str, int]


class CleanupResponse(BaseModel):
    deleted_files: int
    updated_jobs: int
    orphans_removed: int
    freed_bytes: int
    timestamp: str
