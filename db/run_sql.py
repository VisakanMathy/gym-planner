"""Run a .sql file against the Supabase database using this folder's .env. Usage: .venv/bin/python db/run_sql.py db/schema.sql
DATABASE_URL in .env points it (and the other scripts here) at another database, for testing."""
import pathlib, re, sys
import psycopg
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb


def connect():
    if sb.ENV.get("DATABASE_URL"):
        return psycopg.connect(sb.ENV["DATABASE_URL"], connect_timeout=10)
    ref = re.match(r"https://([a-z0-9]+)\.supabase\.co", sb.ENV["SUPABASE_URL"])[1]
    return psycopg.connect(host=sb.ENV.get("SUPABASE_DB_HOST") or "aws-0-eu-west-2.pooler.supabase.com", port=5432, user=f"postgres.{ref}",
                           password=sb.ENV["SUPABASE_DB_PASSWORD"], dbname="postgres", connect_timeout=10)


def main():
    with connect() as c:
        c.execute(pathlib.Path(sys.argv[1]).read_text())
        rows = c.execute("""select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
                            where n.nspname='public' and c.relkind='r' order by 1""").fetchall()
        for name, rls in rows:
            print(f"{name:18} row security: {'on' if rls else 'OFF'}")


if __name__ == "__main__":
    main()
