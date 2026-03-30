"""Session-based database connection manager for dbmoggin.

All credentials live in memory only -- nothing is saved to disk.
Kill the server, credentials are gone.
"""

import logging
from typing import Any, Optional
from urllib.parse import urlparse

import asyncpg

logger = logging.getLogger("dbmoggin")


class DatabaseSession:
    """Manages the current database session: pool, listener, triggers."""

    def __init__(self):
        self.pool: Optional[asyncpg.Pool] = None
        self.connection_info: Optional[dict] = None
        self.is_connected: bool = False
        self.database_name: Optional[str] = None
        self.listener = None  # SchemaChangeListener
        self.triggers_installed: bool = False
        self.cached_schema: Optional[dict[str, Any]] = None

    async def connect(self, connection_params: dict) -> dict:
        """Connect to a database using provided credentials.

        connection_params can be EITHER:
        - {"connection_string": "postgres://user:pass@host:port/dbname"}
        - {"host": "...", "port": 5432, "database": "...", "user": "...", "password": "..."}

        Returns status dict with success/error info.
        """
        if self.is_connected:
            await self.disconnect()

        try:
            if "connection_string" in connection_params:
                dsn = connection_params["connection_string"]
                parsed = urlparse(dsn)
                self.database_name = parsed.path.lstrip("/") or "unknown"
                self.connection_info = {
                    "host": parsed.hostname or "localhost",
                    "port": parsed.port or 5432,
                    "database": self.database_name,
                    "user": parsed.username or "postgres",
                }
                self.pool = await asyncpg.create_pool(
                    dsn=dsn,
                    min_size=2,
                    max_size=10,
                    command_timeout=10,
                )
            else:
                self.database_name = connection_params.get("database", "unknown")
                self.connection_info = {
                    "host": connection_params.get("host", "localhost"),
                    "port": int(connection_params.get("port", 5432)),
                    "database": self.database_name,
                    "user": connection_params.get("user", "postgres"),
                }
                self.pool = await asyncpg.create_pool(
                    host=connection_params.get("host", "localhost"),
                    port=int(connection_params.get("port", 5432)),
                    database=connection_params.get("database"),
                    user=connection_params.get("user", "postgres"),
                    password=connection_params.get("password", ""),
                    min_size=2,
                    max_size=10,
                    command_timeout=10,
                )

            # Test the connection
            async with self.pool.acquire() as conn:
                version = await conn.fetchval("SELECT version()")

            self.is_connected = True

            logger.info(
                "Connected to %s @ %s:%s",
                self.database_name,
                self.connection_info["host"],
                self.connection_info["port"],
            )

            return {
                "success": True,
                "database": self.database_name,
                "host": self.connection_info["host"],
                "port": self.connection_info["port"],
                "user": self.connection_info["user"],
                "version": version,
            }

        except Exception as e:
            self.is_connected = False
            self.pool = None
            error_msg = str(e)

            if "password authentication failed" in error_msg:
                error_msg = "Authentication failed. Check your username and password."
            elif "could not connect to server" in error_msg or "Connection refused" in error_msg:
                error_msg = "Could not connect to server. Check host and port."
            elif "does not exist" in error_msg and "database" in error_msg:
                error_msg = f"Database '{connection_params.get('database', '')}' does not exist."
            elif "timeout" in error_msg.lower():
                error_msg = "Connection timed out. Check host and port."

            logger.error("Connection failed: %s", error_msg)

            return {
                "success": False,
                "error": error_msg,
            }

    async def disconnect(self):
        """Disconnect from the current database. Clean up everything."""
        try:
            if self.listener:
                await self.listener.stop()
                self.listener = None

            if self.pool and self.triggers_installed:
                try:
                    from triggers import uninstall_triggers

                    await uninstall_triggers(self.pool)
                except Exception:
                    pass
                self.triggers_installed = False

            if self.pool:
                await self.pool.close()
                self.pool = None

            self.is_connected = False
            self.connection_info = None
            self.database_name = None
            self.cached_schema = None

            logger.info("Disconnected from database")

        except Exception as e:
            logger.error("Error during disconnect: %s", e)

    def get_status(self) -> dict:
        """Return current connection status for the frontend."""
        if self.is_connected:
            return {
                "connected": True,
                "database": self.database_name,
                "host": self.connection_info["host"],
                "port": self.connection_info["port"],
                "user": self.connection_info["user"],
                "triggers_installed": self.triggers_installed,
            }
        return {"connected": False}


# Global singleton
db_session = DatabaseSession()
