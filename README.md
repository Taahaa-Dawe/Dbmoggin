# dbmoggin

**your schema, but it mogs**

A real-time PostgreSQL schema visualizer. Connect your database, instantly see an interactive schema map with table relationships, and watch it update live when your schema changes.

![dbmoggin schema map](screenshots/map-dark.png)

## Features

- **Visual schema map** -- interactive force-directed and hierarchical flow layouts powered by D3.js and dagre
- **Real-time sync** -- DDL event triggers detect schema changes (CREATE, ALTER, DROP) and update the UI instantly via WebSocket
- **Data preview** -- click any table to see columns, types, and sample data
- **Relationship mapping** -- FK connections drawn automatically, hover to highlight related tables
- **Light + dark mode** -- toggle between themes, respects system preference
- **Session-based login** -- enter credentials in the browser, nothing saved to disk
- **Zero config** -- no `.env` files, no build tools, no npm. Just run and connect.

## Quick start

```bash
# Clone the repo
git clone https://github.com/Taahaa-Dawe/dbmoggin.git
cd dbmoggin

# Install dependencies
pip install -r backend/requirements.txt

# Run
python backend/main.py
```

Open `http://localhost:8000` in your browser, enter your PostgreSQL credentials, and you're in.

## Screenshots

### Schema map (dark mode)
![Schema map dark](screenshots/map-dark.png)

### Schema map with hover highlighting
![Hover highlighting](screenshots/map-hover.png)

### Expanded table node with columns and sample data
![Expanded node](screenshots/node-expanded.png)

### Light mode
![Light mode](screenshots/map-light.png)

### Connection form
![Connection form](screenshots/connect.png)

## How it works

1. **Connect** -- enter your PostgreSQL credentials in the browser (session-based, nothing saved to disk)
2. **Introspect** -- dbmoggin queries `information_schema` to discover all tables, columns, types, primary keys, and foreign keys
3. **Visualize** -- tables render as interactive nodes on a D3-powered graph with FK relationship lines
4. **Listen** -- DDL event triggers + PostgreSQL LISTEN/NOTIFY detect schema changes in real-time
5. **Update** -- changes push to the browser via WebSocket, the schema map updates automatically

## Layout modes

- **Flow** -- hierarchical top-to-bottom layout (dagre). Parent tables at top, children below. Great for understanding structure.
- **Force** -- physics-based force-directed layout (D3). Tables cluster organically based on relationships. Great for exploring.

## Tech stack

- **Backend:** Python, FastAPI, asyncpg
- **Frontend:** Vanilla JS, D3.js, dagre (zero build tools)
- **Database:** PostgreSQL 12+ (uses event triggers for real-time sync)
- **Real-time:** PostgreSQL LISTEN/NOTIFY + WebSocket

## Requirements

- Python 3.10+
- PostgreSQL 12+ (event triggers require database owner or superuser privileges for real-time sync; read-only users get static visualization)

## Notes

- Credentials are never saved to disk. They exist only in memory for the duration of the server session.
- Event triggers require owner/superuser privileges. Without them, dbmoggin still works but without real-time updates.
- Designed for databases with up to ~100 tables. Larger schemas will work but may be slower to render.

## Demo

The screenshots in this README use the [Pagila](https://github.com/devrimgunduz/pagila) sample database (a PostgreSQL port of MySQL's Sakila).

## License

MIT
