"""Configuration loader for dbmoggin.

Only server settings -- database credentials are now session-based.
"""

import os
from dataclasses import dataclass, field

from dotenv import load_dotenv


load_dotenv()


@dataclass
class Config:
    """Application configuration loaded from environment variables."""

    app_host: str = field(default_factory=lambda: os.getenv("DBMOGGIN_HOST", "0.0.0.0"))
    app_port: int = field(default_factory=lambda: int(os.getenv("DBMOGGIN_PORT", "8000")))
    preview_limit: int = field(
        default_factory=lambda: int(os.getenv("DBMOGGIN_PREVIEW_LIMIT", "5"))
    )


config = Config()
