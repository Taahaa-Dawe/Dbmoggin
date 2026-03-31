"""PostgreSQL schema introspection for dbmoggin."""

import logging
from datetime import datetime, timezone
from typing import Any

import asyncpg

logger = logging.getLogger("dbmoggin")


INTROSPECTION_QUERY = """
WITH pk_columns AS (
    SELECT
        tc.table_schema,
        tc.table_name,
        kcu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
    WHERE tc.constraint_type = 'PRIMARY KEY'
),
fk_info AS (
    SELECT
        tc.table_schema,
        tc.table_name,
        kcu.column_name,
        ccu.table_schema AS foreign_table_schema,
        ccu.table_name AS foreign_table_name,
        ccu.column_name AS foreign_column_name,
        tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
    JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
),
table_row_counts AS (
    SELECT
        schemaname AS table_schema,
        relname AS table_name,
        n_live_tup AS estimated_row_count
    FROM pg_stat_user_tables
)
SELECT
    c.table_schema,
    c.table_name,
    c.column_name,
    c.data_type,
    c.udt_name,
    c.is_nullable,
    c.column_default,
    c.character_maximum_length,
    c.ordinal_position,
    CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_primary_key,
    fk.foreign_table_schema,
    fk.foreign_table_name,
    fk.foreign_column_name,
    fk.constraint_name AS fk_constraint_name,
    trc.estimated_row_count
FROM information_schema.columns c
LEFT JOIN pk_columns pk
    ON c.table_schema = pk.table_schema
    AND c.table_name = pk.table_name
    AND c.column_name = pk.column_name
LEFT JOIN fk_info fk
    ON c.table_schema = fk.table_schema
    AND c.table_name = fk.table_name
    AND c.column_name = fk.column_name
LEFT JOIN table_row_counts trc
    ON c.table_schema = trc.table_schema
    AND c.table_name = trc.table_name
WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
ORDER BY c.table_schema, c.table_name, c.ordinal_position
"""

SINGLE_TABLE_QUERY = INTROSPECTION_QUERY.replace(
    "WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')",
    "WHERE c.table_schema = $1 AND c.table_name = $2",
)


PG_CATALOG_FK_QUERY = """
SELECT
    cn.nspname AS table_schema,
    cl.relname AS table_name,
    a.attname AS column_name,
    cnf.nspname AS foreign_table_schema,
    clf.relname AS foreign_table_name,
    af.attname AS foreign_column_name,
    co.conname AS constraint_name
FROM pg_catalog.pg_constraint co
JOIN pg_catalog.pg_class cl ON co.conrelid = cl.oid
JOIN pg_catalog.pg_namespace cn ON cl.relnamespace = cn.oid
JOIN pg_catalog.pg_class clf ON co.confrelid = clf.oid
JOIN pg_catalog.pg_namespace cnf ON clf.relnamespace = cnf.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = ANY(co.conkey)
JOIN pg_catalog.pg_attribute af ON af.attrelid = co.confrelid AND af.attnum = ANY(co.confkey)
WHERE co.contype = 'f'
  AND cn.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
ORDER BY cn.nspname, cl.relname, a.attname;
"""


def _build_schema_dict(rows: list[asyncpg.Record]) -> dict[str, Any]:
    """Transform flat introspection rows into structured schema dict."""
    tables_map: dict[tuple[str, str], dict[str, Any]] = {}
    relationships: list[dict[str, str]] = []
    schemas_set: set[str] = set()
    total_columns = 0

    for row in rows:
        schema = row["table_schema"]
        table = row["table_name"]
        key = (schema, table)
        schemas_set.add(schema)

        if key not in tables_map:
            tables_map[key] = {
                "schema": schema,
                "name": table,
                "estimated_rows": row["estimated_row_count"] or 0,
                "columns": [],
            }

        fk = None
        if row["foreign_table_name"] is not None:
            fk = {
                "schema": row["foreign_table_schema"],
                "table": row["foreign_table_name"],
                "column": row["foreign_column_name"],
                "constraint": row["fk_constraint_name"],
            }
            relationships.append({
                "from_schema": schema,
                "from_table": table,
                "from_column": row["column_name"],
                "to_schema": row["foreign_table_schema"],
                "to_table": row["foreign_table_name"],
                "to_column": row["foreign_column_name"],
                "constraint_name": row["fk_constraint_name"],
            })

        max_length = row["character_maximum_length"]
        tables_map[key]["columns"].append({
            "name": row["column_name"],
            "type": row["data_type"],
            "udt_name": row["udt_name"],
            "nullable": row["is_nullable"] == "YES",
            "default": row["column_default"],
            "max_length": max_length,
            "position": row["ordinal_position"],
            "is_pk": row["is_primary_key"],
            "fk": fk,
        })
        total_columns += 1

    tables = list(tables_map.values())

    return {
        "tables": tables,
        "relationships": relationships,
        "stats": {
            "table_count": len(tables),
            "column_count": total_columns,
            "relationship_count": len(relationships),
            "schemas": sorted(schemas_set),
            "introspected_at": datetime.now(timezone.utc).isoformat(),
        },
    }


def _merge_pg_catalog_fks(schema_dict: dict, fk_rows: list) -> dict:
    """Merge FK relationships from pg_catalog into the schema dict."""
    relationships = []

    tables_by_key = {}
    for table in schema_dict["tables"]:
        key = (table["schema"], table["name"])
        tables_by_key[key] = table

    for row in fk_rows:
        table_schema = row["table_schema"]
        table_name = row["table_name"]
        column_name = row["column_name"]
        fk_schema = row["foreign_table_schema"]
        fk_table = row["foreign_table_name"]
        fk_column = row["foreign_column_name"]
        constraint = row["constraint_name"]

        relationships.append({
            "from_schema": table_schema,
            "from_table": table_name,
            "from_column": column_name,
            "to_schema": fk_schema,
            "to_table": fk_table,
            "to_column": fk_column,
            "constraint_name": constraint,
        })

        table_key = (table_schema, table_name)
        if table_key in tables_by_key:
            for col in tables_by_key[table_key]["columns"]:
                if col["name"] == column_name:
                    col["fk"] = {
                        "schema": fk_schema,
                        "table": fk_table,
                        "column": fk_column,
                        "constraint": constraint,
                    }
                    break

    schema_dict["relationships"] = relationships
    schema_dict["stats"]["relationship_count"] = len(relationships)

    return schema_dict


async def introspect_full_schema(pool: asyncpg.Pool) -> dict[str, Any]:
    """Introspect all tables, columns, PKs, FKs, and row counts."""
    async with pool.acquire() as conn:
        rows = await conn.fetch(INTROSPECTION_QUERY)

    result = _build_schema_dict(rows)

    # If no FK relationships found via information_schema,
    # try pg_catalog as a fallback (works on read replicas)
    if result["stats"]["relationship_count"] == 0:
        try:
            async with pool.acquire() as conn:
                fk_rows = await conn.fetch(PG_CATALOG_FK_QUERY)

            if fk_rows:
                result = _merge_pg_catalog_fks(result, fk_rows)
                logger.info(
                    "Used pg_catalog fallback: found %d FK relationships",
                    len(fk_rows),
                )
        except Exception as e:
            logger.warning("pg_catalog FK fallback failed: %s", e)

    return result


async def introspect_single_table(
    pool: asyncpg.Pool, schema: str, table: str
) -> dict[str, Any]:
    """Introspect a single table by schema and name."""
    async with pool.acquire() as conn:
        rows = await conn.fetch(SINGLE_TABLE_QUERY, schema, table)
    if not rows:
        return {}
    return _build_schema_dict(rows)
