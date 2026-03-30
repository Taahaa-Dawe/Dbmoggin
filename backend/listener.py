"""LISTEN/NOTIFY schema change listener for dbmoggin real-time sync."""

import asyncio
import json
import logging
from datetime import datetime, timezone

import asyncpg

from ws_manager import ConnectionManager

logger = logging.getLogger("dbmoggin")


class SchemaChangeListener:
    def __init__(self, pool: asyncpg.Pool, ws_manager: ConnectionManager, introspect_fn, schemas: list[str]):
        self.pool = pool
        self.ws_manager = ws_manager
        self.introspect_fn = introspect_fn  # async fn(pool) -> schema dict
        self.schemas = schemas
        self._listener_conn: asyncpg.Connection | None = None
        self._running = False
        self._debounce_task: asyncio.Task | None = None
        self._debounce_delay = 0.5  # seconds
        self._loop: asyncio.AbstractEventLoop | None = None

    async def start(self):
        """Acquire a dedicated connection and start listening."""
        self._loop = asyncio.get_running_loop()
        self._listener_conn = await self.pool.acquire()
        self._running = True

        await self._listener_conn.add_listener(
            'dbmoggin_schema_change',
            self._on_notification
        )

        logger.info("Listening for schema changes on 'dbmoggin_schema_change' channel")

    def _on_notification(self, connection, pid, channel, payload):
        """Callback fired by asyncpg when a NOTIFY arrives.

        Runs in asyncpg's internal thread -- schedule async work on the event loop.
        """
        try:
            change_info = json.loads(payload)
            logger.info(
                f"Schema change detected: {change_info.get('tag', 'unknown')} "
                f"on {change_info.get('object_identity', 'unknown')}"
            )
        except json.JSONDecodeError:
            change_info = {"raw": payload}
            logger.info(f"Schema change detected (raw): {payload}")

        # Debounce: cancel pending refresh and schedule a new one
        if self._debounce_task and not self._debounce_task.done():
            self._debounce_task.cancel()

        self._loop.call_soon_threadsafe(
            lambda: setattr(
                self, '_debounce_task',
                self._loop.create_task(self._debounced_refresh(change_info))
            )
        )

    async def _debounced_refresh(self, change_info: dict):
        """Wait briefly, then re-introspect and broadcast."""
        await asyncio.sleep(self._debounce_delay)

        if self.ws_manager.client_count == 0:
            logger.debug("No WebSocket clients connected, skipping broadcast")
            return

        try:
            schema_data = await self.introspect_fn(self.pool)

            await self.ws_manager.broadcast({
                "type": "schema_update",
                "trigger": change_info,
                "schema": schema_data,
                "updated_at": datetime.now(timezone.utc).isoformat()
            })

            logger.info(
                f"Schema update broadcast to {self.ws_manager.client_count} client(s)"
            )
        except Exception as e:
            logger.error(f"Error during schema refresh: {e}")

    async def stop(self):
        """Clean up the listener connection."""
        self._running = False
        if self._debounce_task and not self._debounce_task.done():
            self._debounce_task.cancel()
        if self._listener_conn:
            await self._listener_conn.remove_listener(
                'dbmoggin_schema_change',
                self._on_notification
            )
            await self.pool.release(self._listener_conn)
            self._listener_conn = None
        logger.info("Schema change listener stopped")
