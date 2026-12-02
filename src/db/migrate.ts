/**
 * Applies the SQL files in ./drizzle before the API starts.
 * Uses drizzle-orm's migrator (already a production dependency), so drizzle-kit
 * is not needed inside the container.
 */
import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('[migrate] DATABASE_URL belum diset');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString });

// The database may still be starting, so retry briefly before giving up.
const MAX_ATTEMPTS = 10;
for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
  try {
    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
    console.log('[migrate] migrasi selesai');
    await pool.end();
    process.exit(0);
  } catch (error) {
    // Surface the underlying cause: "Failed query" alone hides connection errors.
    const err = error as { message?: string; cause?: { message?: string; code?: string } };
    const reason = err.cause?.message ?? err.message ?? 'unknown';

    if (attempt === MAX_ATTEMPTS) {
      console.error(`[migrate] gagal: ${reason}`);
      await pool.end();
      process.exit(1);
    }
    console.log(`[migrate] database belum siap (${attempt}/${MAX_ATTEMPTS}): ${reason}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
