"""dbmoggin - Real-time PostgreSQL schema visualizer with data preview.

Session-based: server starts with NO database connection.
User connects via the browser, credentials live in memory only.
"""

import logging
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from config import config
from data_preview import get_table_preview
from introspect import introspect_full_schema, introspect_single_table
from listener import SchemaChangeListener
from session import db_session
from triggers import check_triggers_installed, install_triggers
from ws_manager import ConnectionManager

# Determine verbose mode once at import time
verbose = "--verbose" in sys.argv or "-v" in sys.argv

# Configure logging
if verbose:
    logging.basicConfig(
        level=logging.DEBUG,
        format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
    )
else:
    logging.basicConfig(level=logging.CRITICAL)
    logging.getLogger("asyncpg").setLevel(logging.CRITICAL)
    logging.getLogger("uvicorn").setLevel(logging.ERROR)
    logging.getLogger("uvicorn.access").setLevel(logging.CRITICAL)
    logging.getLogger("uvicorn.error").setLevel(logging.ERROR)
    logging.getLogger("fastapi").setLevel(logging.CRITICAL)

logger = logging.getLogger("dbmoggin")

# WebSocket manager
ws_manager = ConnectionManager()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage startup and shutdown lifecycle."""
    if verbose:
        logger.info("dbmoggin is running at http://%s:%s", config.app_host, config.app_port)
        logger.info("Verbose mode enabled")
        logger.info("Waiting for database connection...")
    else:
        print(f"\n  dbmoggin is running at http://{config.app_host}:{config.app_port}\n")

    yield

    # Shutdown: clean up any active session
    if db_session.is_connected:
        await db_session.disconnect()
    if verbose:
        logger.info("dbmoggin shut down.")
    else:
        print("  dbmoggin stopped.\n")


async def _introspect_and_cache(pool) -> dict[str, Any]:
    """Re-introspect and update the schema cache. Used by the listener."""
    db_session.cached_schema = await introspect_full_schema(pool)
    return db_session.cached_schema


def require_connection():
    """Raise 503 if no database is connected."""
    if not db_session.is_connected or not db_session.pool:
        raise HTTPException(status_code=503, detail="No database connected")


app = FastAPI(title="dbmoggin", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


@app.get("/", include_in_schema=False)
async def serve_frontend():
    """Serve the frontend index.html."""
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend not found")
    return FileResponse(index_path)


app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


# ---- Connection management endpoints ----


@app.post("/api/connect")
async def connect_to_database(request: Request):
    """Connect to a database using provided credentials."""
    body = await request.json()

    result = await db_session.connect(body)

    if result["success"]:
        # Install triggers
        triggers_ok = await install_triggers(db_session.pool)
        db_session.triggers_installed = triggers_ok

        if triggers_ok:
            logger.info("DDL event triggers active")
            db_session.listener = SchemaChangeListener(
                pool=db_session.pool,
                ws_manager=ws_manager,
                introspect_fn=_introspect_and_cache,
                schemas=[],
            )
            await db_session.listener.start()
        else:
            logger.warning(
                "Could not install DDL triggers. "
                "Real-time sync disabled -- schema will only update on manual refresh."
            )

        # Initial introspection
        db_session.cached_schema = await introspect_full_schema(db_session.pool)
        table_count = db_session.cached_schema["stats"]["table_count"]
        logger.info("Introspected %d tables", table_count)

        # Broadcast to any connected WebSocket clients
        await ws_manager.broadcast({
            "type": "connected",
            "connection": result,
            "schema": db_session.cached_schema,
        })

    return result


@app.post("/api/disconnect")
async def disconnect_from_database():
    """Disconnect from the current database."""
    await db_session.disconnect()

    await ws_manager.broadcast({"type": "disconnected"})

    return {"success": True}


@app.get("/api/connection-status")
async def get_connection_status():
    """Return current connection status for the frontend."""
    return db_session.get_status()


# ---- Schema and data endpoints (require active connection) ----


@app.get("/api/health")
async def health_check():
    """Health check endpoint with DB connection status."""
    if not db_session.is_connected:
        return {"status": "waiting", "connection": "none"}
    try:
        async with db_session.pool.acquire() as conn:
            await conn.fetchval("SELECT 1")
        return {
            "status": "healthy",
            "database": db_session.database_name,
            "connection": "ok",
        }
    except Exception:
        raise HTTPException(
            status_code=500,
            detail={"status": "unhealthy", "error": "Database connection failed"},
        )


@app.get("/api/schema")
async def get_schema(refresh: bool = Query(False)):
    """Return full schema introspection. Uses cache unless refresh=true."""
    require_connection()
    try:
        if refresh or db_session.cached_schema is None:
            db_session.cached_schema = await introspect_full_schema(db_session.pool)
        return db_session.cached_schema
    except Exception:
        raise HTTPException(status_code=500, detail="Schema introspection failed")


@app.get("/api/schema/{schema}/{table}")
async def get_table_schema(schema: str, table: str):
    """Return introspection data for a single table."""
    require_connection()
    try:
        result = await introspect_single_table(db_session.pool, schema, table)
        if not result:
            raise HTTPException(
                status_code=404,
                detail=f"Table {schema}.{table} not found",
            )
        return result
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=500, detail="Schema introspection failed")


@app.get("/api/preview/{schema}/{table}")
async def preview_table(schema: str, table: str, limit: int = Query(default=5, le=100)):
    """Return a preview of rows from the specified table."""
    require_connection()
    try:
        return await get_table_preview(db_session.pool, schema, table, limit)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        raise HTTPException(status_code=500, detail="Data preview failed")


@app.get("/api/triggers")
async def get_trigger_status():
    """Return status of DDL event triggers and real-time sync."""
    require_connection()
    installed = await check_triggers_installed(db_session.pool)
    return {
        "triggers_installed": installed,
        "listener_active": db_session.listener is not None and db_session.listener._running,
        "websocket_clients": ws_manager.client_count,
    }


@app.websocket("/ws/schema")
async def websocket_endpoint(websocket: WebSocket):
    """WebSocket endpoint for real-time schema updates."""
    await ws_manager.connect(websocket)
    try:
        # Send current connection status + cached schema on connect
        if db_session.is_connected and db_session.cached_schema is not None:
            await websocket.send_json({
                "type": "connected",
                "connection": db_session.get_status(),
                "schema": db_session.cached_schema,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            })
        else:
            await websocket.send_json({"type": "disconnected"})

        # Keep connection alive -- listen for client messages
        while True:
            try:
                data = await websocket.receive_text()
                if data == "refresh" and db_session.is_connected:
                    fresh = await _introspect_and_cache(db_session.pool)
                    await websocket.send_json({
                        "type": "schema_full",
                        "schema": fresh,
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    })
            except Exception:
                break
    finally:
        ws_manager.disconnect(websocket)


if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host=config.app_host,
        port=config.app_port,
        reload=verbose,
        log_level="info" if verbose else "error",
        access_log=verbose,
    )
