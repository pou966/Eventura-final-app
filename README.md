# Eventura

## Running with a real Render database

Eventura now uses PostgreSQL when a database URL is available. If no database URL exists, it falls back to `eventura-db.json` for local testing.

### Render setup

1. Open your Render PostgreSQL database.
2. Copy the database connection string.
3. Open your Eventura web service in Render.
4. Go to `Environment`.
5. Add this environment variable:
   - `DATABASE_URL` = your Render PostgreSQL connection string
6. If you use Render's external database URL, also add:
   - `DATABASE_SSL` = `true`
7. Redeploy the web service.

After redeploy, accounts, tickets, invite lists, scan logs, guest updates, staff roles, and host data save into PostgreSQL.
