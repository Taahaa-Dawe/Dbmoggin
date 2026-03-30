"""Data preview for dbmoggin - fetches sample rows from tables."""

import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

import asyncpg


async def get_valid_tables(pool: asyncpg.Pool) -> set[tuple[str, str]]:
    """Return a set of (schema, table) tuples that exist in the database."""
    query = """
        SELECT table_schema, table_name
        FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND table_type = 'BASE TABLE'
    """
    async with pool.acquire() as conn:
        rows = await conn.fetch(query)
    return {(row["table_schema"], row["table_name"]) for row in rows}


async def _get_estimated_row_count(
    pool: asyncpg.Pool, schema: str, table: str
) -> int:
    """Get estimated row count from pg_stat_user_tables."""
    query = """
        SELECT n_live_tup AS estimated_row_count
        FROM pg_stat_user_tables
        WHERE schemaname = $1 AND relname = $2
    """
    async with pool.acquire() as conn:
        row = await conn.fetchrow(query, schema, table)
    if row:
        return row["estimated_row_count"] or 0
    return 0


def _serialize_value(val: Any) -> Any:
    """Convert special PostgreSQL types to JSON-serializable values."""
    if val is None:
        return None
    if isinstance(val, (datetime, date, time)):
        return val.isoformat()
    if isinstance(val, timedelta):
        return str(val)
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, uuid.UUID):
        return str(val)
    if isinstance(val, (bytes, bytearray, memoryview)):
        return "(binary data)"
    if isinstance(val, list):
        return [_serialize_value(item) for item in val]
    if isinstance(val, dict):
        return {k: _serialize_value(v) for k, v in val.items()}
    return val


async def get_table_preview(
    pool: asyncpg.Pool, schema: str, table: str, limit: int = 5
) -> dict[str, Any]:
    """Fetch a preview of rows from the specified table.

    Validates the table exists before querying to prevent SQL injection.
    """
    valid_tables = await get_valid_tables(pool)
    if (schema, table) not in valid_tables:
        raise ValueError(f"Table {schema}.{table} not found")

    # Safe to interpolate since we validated against known tables
    query = f'SELECT * FROM "{schema}"."{table}" LIMIT $1'
    async with pool.acquire() as conn:
        rows = await conn.fetch(query, limit)

    if not rows:
        return {
            "schema": schema,
            "table": table,
            "columns": [],
            "rows": [],
            "row_count": 0,
            "limit": limit,
            "has_more": False,
        }

    columns = list(rows[0].keys())
    serialized_rows = [
        {k: _serialize_value(v) for k, v in dict(row).items()} for row in rows
    ]

    estimated = await _get_estimated_row_count(pool, schema, table)

    return {
        "schema": schema,
        "table": table,
        "columns": columns,
        "rows": serialized_rows,
        "row_count": len(serialized_rows),
        "limit": limit,
        "has_more": estimated > limit,
    }
