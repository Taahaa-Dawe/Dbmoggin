"""DDL event trigger management for dbmoggin real-time schema sync."""

import logging

import asyncpg

logger = logging.getLogger("dbmoggin")

INSTALL_DDL_TRIGGER_SQL = """
-- Function that fires on CREATE/ALTER (ddl_command_end)
CREATE OR REPLACE FUNCTION dbmoggin_ddl_notify()
RETURNS event_trigger
LANGUAGE plpgsql
AS $$
DECLARE
    obj record;
    payload jsonb;
BEGIN
    FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands()
    LOOP
        payload := jsonb_build_object(
            'event', TG_EVENT,
            'tag', TG_TAG,
            'object_type', obj.object_type,
            'schema_name', obj.schema_name,
            'object_identity', obj.object_identity,
            'timestamp', now()
        );
        PERFORM pg_notify('dbmoggin_schema_change', payload::text);
    END LOOP;
END;
$$;

DROP EVENT TRIGGER IF EXISTS dbmoggin_on_ddl_change;
CREATE EVENT TRIGGER dbmoggin_on_ddl_change
ON ddl_command_end
EXECUTE FUNCTION dbmoggin_ddl_notify();
"""

INSTALL_DROP_TRIGGER_SQL = """
-- Function that fires on DROP (sql_drop)
CREATE OR REPLACE FUNCTION dbmoggin_drop_notify()
RETURNS event_trigger
LANGUAGE plpgsql
AS $$
DECLARE
    obj record;
    payload jsonb;
BEGIN
    FOR obj IN SELECT * FROM pg_event_trigger_dropped_objects()
    LOOP
        IF obj.object_type IN ('table', 'table column', 'index', 'constraint', 'sequence', 'view') THEN
            payload := jsonb_build_object(
                'event', TG_EVENT,
                'tag', TG_TAG,
                'object_type', obj.object_type,
                'schema_name', obj.schema_name,
                'object_identity', obj.object_identity,
                'timestamp', now()
            );
            PERFORM pg_notify('dbmoggin_schema_change', payload::text);
        END IF;
    END LOOP;
END;
$$;

DROP EVENT TRIGGER IF EXISTS dbmoggin_on_drop;
CREATE EVENT TRIGGER dbmoggin_on_drop
ON sql_drop
EXECUTE FUNCTION dbmoggin_drop_notify();
"""

UNINSTALL_SQL = """
DROP EVENT TRIGGER IF EXISTS dbmoggin_on_ddl_change;
DROP EVENT TRIGGER IF EXISTS dbmoggin_on_drop;
DROP FUNCTION IF EXISTS dbmoggin_ddl_notify();
DROP FUNCTION IF EXISTS dbmoggin_drop_notify();
"""

CHECK_TRIGGERS_SQL = """
SELECT COUNT(*) FROM pg_event_trigger
WHERE evtname IN ('dbmoggin_on_ddl_change', 'dbmoggin_on_drop');
"""


async def install_triggers(pool: asyncpg.Pool) -> bool:
    """Install DDL event triggers for real-time schema change notifications.

    Requires superuser or database owner privileges.
    Returns True on success, False if insufficient privileges.
    """
    try:
        async with pool.acquire() as conn:
            await conn.execute(INSTALL_DDL_TRIGGER_SQL)
            await conn.execute(INSTALL_DROP_TRIGGER_SQL)
        logger.info("DDL event triggers installed successfully")
        return True
    except asyncpg.InsufficientPrivilegeError:
        logger.warning(
            "Cannot install DDL event triggers: insufficient privileges. "
            "The database user needs superuser or database owner role. "
            "Real-time schema sync will be unavailable."
        )
        return False
    except Exception as e:
        logger.warning(f"Failed to install DDL event triggers: {e}")
        return False


async def uninstall_triggers(pool: asyncpg.Pool) -> bool:
    """Remove all dbmoggin DDL event triggers and functions."""
    try:
        async with pool.acquire() as conn:
            await conn.execute(UNINSTALL_SQL)
        logger.info("DDL event triggers removed")
        return True
    except Exception as e:
        logger.warning(f"Failed to uninstall DDL event triggers: {e}")
        return False


async def check_triggers_installed(pool: asyncpg.Pool) -> bool:
    """Check if both dbmoggin event triggers are installed."""
    try:
        async with pool.acquire() as conn:
            count = await conn.fetchval(CHECK_TRIGGERS_SQL)
        return count == 2
    except Exception:
        return False
