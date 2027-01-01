// Fast-forwards the dev database with the latest production backup from the `backups` branch.
//
// Usage:
//   node server/scripts/fast-forward-dev-db.js           # Fast-forwards local dev (server/data/movies.db)
//   node server/scripts/fast-forward-dev-db.js --remote  # Fast-forwards remote Turso (uses TURSO_DATABASE_URL/AUTH_TOKEN in env)

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { createClient } = require('@libsql/client');

async function main() {
  const isRemote = process.argv.includes('--remote');
  console.log(`\n🚀 Fast-forwarding ${isRemote ? 'REMOTE Turso' : 'LOCAL dev'} database from production...\n`);

  // 1. Identify the latest snapshot file
  let latestFile = null;
  let sqlDump = null;

  const backupsDir = process.env.BACKUPS_DIR || path.join(__dirname, '..', '..', 'backups-branch');
  if (fs.existsSync(backupsDir)) {
    console.log(`📂 Reading snapshots from folder: ${backupsDir}...`);
    const files = fs.readdirSync(backupsDir)
      .filter(f => f.startsWith('movies_') && f.endsWith('.sql'))
      .sort();
    if (files.length > 0) {
      latestFile = files[files.length - 1];
      console.log(`📄 Found latest snapshot: ${latestFile}`);
      sqlDump = fs.readFileSync(path.join(backupsDir, latestFile), 'utf8');
    }
  }

  if (!sqlDump) {
    console.log('📦 Fetching latest snapshots from git origin/backups...');
    let backupRef = 'origin/backups';
    try {
      execSync('git fetch origin backups:refs/remotes/origin/backups --force', { stdio: 'pipe' });
    } catch (err) {
      try {
        execSync('git fetch origin backups', { stdio: 'pipe' });
        backupRef = 'FETCH_HEAD';
      } catch (_) {
        console.warn('⚠️  Could not fetch origin/backups over network, trying local git cache...');
      }
    }

    let backupFiles = [];
    try {
      let lsOutput;
      try {
        lsOutput = execSync(`git ls-tree ${backupRef}`, { encoding: 'utf8' });
      } catch (_) {
        lsOutput = execSync('git ls-tree origin/backups', { encoding: 'utf8' });
        backupRef = 'origin/backups';
      }
      backupFiles = lsOutput
        .split('\n')
        .filter(line => line.includes('movies_') && line.endsWith('.sql'))
        .map(line => line.split('\t')[1])
        .filter(Boolean)
        .sort();
    } catch (err) {
      console.error('❌ Failed to list files from origin/backups:', err.message);
      process.exit(1);
    }

    if (backupFiles.length === 0) {
      console.error('❌ No SQL snapshots found on origin/backups branch.');
      process.exit(1);
    }

    latestFile = backupFiles[backupFiles.length - 1];
    console.log(`📄 Found latest snapshot: ${latestFile}`);

    console.log('⏳ Extracting snapshot contents...');
    sqlDump = execSync(`git show ${backupRef}:${latestFile}`, {
      encoding: 'utf8',
      maxBuffer: 100 * 1024 * 1024,
    });
  }

  // Parse statements from SQL dump preserving multi-line schemas
  const lines = sqlDump.split('\n');
  const statements = [];
  let buffer = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('--')) continue;
    if (trimmed.toUpperCase().startsWith('BEGIN') || trimmed.toUpperCase().startsWith('COMMIT')) continue;
    if (trimmed.toUpperCase().startsWith('PRAGMA FOREIGN_KEYS')) continue;

    buffer += (buffer ? '\n' : '') + trimmed;
    if (trimmed.endsWith(';')) {
      statements.push(buffer);
      buffer = '';
    }
  }

  // 4. Connect to target database
  let targetUrl;
  let authToken;
  const DATA_DIR = path.join(__dirname, '..', 'data');
  const localDbPath = path.join(DATA_DIR, 'movies.db');

function extractJwtTokens(raw) {
  if (!raw) return [];
  let text = raw.trim().replace(/^['"]|['"]$/g, '');
  text = text.replace(/^Bearer\s+/i, '');

  const indices = [];
  let idx = text.indexOf('eyJhbGciOi');
  while (idx !== -1) {
    indices.push(idx);
    idx = text.indexOf('eyJhbGciOi', idx + 1);
  }

  const found = [];
  for (let i = 0; i < indices.length; i++) {
    const start = indices[i];
    const end = (i + 1 < indices.length) ? indices[i + 1] : text.length;
    let candidate = text.slice(start, end).trim();
    candidate = candidate.replace(/^['"]|['"]$/g, '').replace(/[\s\r\n,;]+$/, '').replace(/\.+$/, '');
    if (candidate.split('.').length === 3) {
      found.push(candidate);
    }
  }

  if (found.length > 0) return found;

  const matches = text.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_=-]+/g);
  if (matches && matches.length > 0) {
    return matches.map(m => m.replace(/\.+$/, ''));
  }
  return [text.replace(/\.+$/, '')];
}

function parseJwtClaims(token) {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const decoded = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(decoded);
  } catch (_) {
    return null;
  }
}

async function testToken(httpsUrl, token) {
  try {
    const resp = await fetch(`${httpsUrl}/v2/pipeline`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          { type: 'execute', stmt: { sql: 'SELECT 1' } },
          { type: 'close' }
        ]
      })
    });
    const body = await resp.text();
    return { ok: resp.ok, status: resp.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: err.message };
  }
}

async function testWriteAccess(httpsUrl, token) {
  try {
    const resp = await fetch(`${httpsUrl}/v2/pipeline`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          { type: 'execute', stmt: { sql: 'CREATE TABLE IF NOT EXISTS _turso_perm_probe (x INT)' } },
          { type: 'execute', stmt: { sql: 'DROP TABLE IF EXISTS _turso_perm_probe' } },
          { type: 'close' }
        ]
      })
    });
    const body = await resp.text();
    return { ok: resp.ok, status: resp.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: err.message };
  }
}

  if (isRemote) {
    targetUrl = (process.env.TURSO_DATABASE_URL || '').trim().replace(/^['"]|['"]$/g, '');
    const rawAuth = (process.env.TURSO_AUTH_TOKEN || '').trim().replace(/^['"]|['"]$/g, '');
    if (!targetUrl || !rawAuth) {
      console.error('❌ When using --remote, TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set in environment.');
      process.exit(1);
    }

    console.log(`📡 Target DB: ${targetUrl}`);

    const candidates = extractJwtTokens(rawAuth);
    console.log(`🔍 Extracted ${candidates.length} candidate token(s) from TURSO_AUTH_TOKEN (raw length: ${rawAuth.length} chars).`);

    const httpsUrl = targetUrl.replace(/^libsql:\/\//, 'https://');
    let workingToken = null;

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const masked = candidate.length > 10
        ? `${candidate.slice(0, 6)}...${candidate.slice(-4)} (${candidate.length} chars)`
        : `*** (${candidate.length} chars)`;

      const claims = parseJwtClaims(candidate);
      const permLabel = claims?.a === 'ro' ? 'READ-ONLY' : (claims?.a ? claims.a : 'Full/Default');
      const targetNs = claims?.id || (claims?.p ? JSON.stringify(claims.p) : 'all');
      console.log(`\n🔑 Testing candidate #${i + 1}: ${masked} [target: ${targetNs}, perm: ${permLabel}]`);

      const probe = await testToken(httpsUrl, candidate);
      console.log(`   Read probe (SELECT 1) HTTP status: ${probe.status}`);
      if (probe.ok) {
        console.log(`   ✅ Candidate #${i + 1} authenticated successfully!`);

        const writeProbe = await testWriteAccess(httpsUrl, candidate);
        console.log(`   Write probe HTTP status: ${writeProbe.status}`);
        if (writeProbe.ok) {
          console.log(`   ✅ Candidate #${i + 1} has full READ/WRITE permissions!`);
          workingToken = candidate;
          break;
        } else {
          console.warn(`   ⚠️ Candidate #${i + 1} read probe succeeded, but write test failed (${writeProbe.status}):\n      ${writeProbe.body}`);
          if (claims?.a === 'ro' || writeProbe.body.toLowerCase().includes('read-only') || writeProbe.body.toLowerCase().includes('permission')) {
            console.error(`   ❌ Candidate #${i + 1} is a READ-ONLY token. Restoring requires a Full Access (read/write) token.`);
          }
        }
      } else {
        console.warn(`   ❌ Candidate #${i + 1} rejected by Turso (${probe.status}):\n      ${probe.body}`);
      }
    }

    if (!workingToken) {
      console.error('\n❌ No valid working WRITE token found for Turso target DB.');
      console.error('💡 Troubleshooting TURSO_DEV_AUTH_TOKEN in GitHub repository secrets:');
      console.error('  1. Go to Turso Web Dashboard: https://turso.tech/app');
      console.error('  2. Select your database: "movies-dev"');
      console.error('  3. Click "+ Create Token"');
      console.error('  4. Ensure permission is "Full access" (Read & Write) - NOT "Read-only"');
      console.error('  5. Click the copy icon to copy only the token string');
      console.error('  6. In GitHub: Settings -> Secrets and variables -> Actions -> TURSO_DEV_AUTH_TOKEN -> Update secret');
      process.exit(1);
    }

    authToken = workingToken;
    process.env.TURSO_AUTH_TOKEN = workingToken;
    console.log(`\n🎉 Verified working read/write token selected!\n`);
  } else {
    targetUrl = `file:${localDbPath}`;
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

    // Backup existing local database if it exists
    if (fs.existsSync(localDbPath)) {
      const backupPath = path.join(DATA_DIR, `movies.db.pre-sync.bak`);
      fs.copyFileSync(localDbPath, backupPath);
      console.log(`💾 Backed up current local DB to ${backupPath}`);
    }
  }

  const client = createClient({ url: targetUrl, authToken });

  // 5. Query counts before restore
  let beforeCounts = { movies: 0, ratings: 0, top3: 0 };
  try {
    const m = await client.execute('SELECT COUNT(*) as c FROM movies');
    const r = await client.execute('SELECT COUNT(*) as c FROM ratings');
    const t = await client.execute('SELECT COUNT(*) as c FROM top3');
    beforeCounts = { movies: m.rows[0].c, ratings: r.rows[0].c, top3: t.rows[0].c };
  } catch (_) {
    // Tables may not exist yet if fresh DB
  }

  // 6. Execute restore cleanly
  console.log(`⚡ Disabling foreign keys for restore...`);
  try { await client.execute('PRAGMA foreign_keys = OFF'); } catch (_) {}

  // Ensure base users and groups tables exist so FK definitions in dump don't fail
  try {
    await client.executeMultiple(`
      CREATE TABLE IF NOT EXISTS users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT    NOT NULL COLLATE NOCASE UNIQUE,
        display_name  TEXT    NOT NULL,
        password_hash TEXT    NOT NULL,
        is_admin      INTEGER NOT NULL DEFAULT 0,
        avatar_url    TEXT    DEFAULT NULL,
        created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS groups (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT    NOT NULL,
        slug       TEXT    NOT NULL COLLATE NOCASE UNIQUE,
        created_at TEXT    NOT NULL DEFAULT (datetime('now'))
      );
      INSERT OR IGNORE INTO groups (id, name, slug) VALUES (1, 'The Originals', 'the-originals');
      INSERT OR IGNORE INTO users (id, username, display_name, password_hash, is_admin) VALUES
        (1, 'fotis', 'Φώτης', 'migrated', 0),
        (3, 'mitseas', 'Μητσέας', 'migrated', 0),
        (5, 'pantelis', 'Παντελής', 'migrated', 0),
        (7, 'stelias', 'Στέλιας', 'migrated', 0),
        (9, 'leontios', 'Λεόντιος', 'migrated', 0),
        (11, 'claire', 'Κλαίρη', 'migrated', 0);
    `);
  } catch (_) {}

  console.log(`⚡ Dropping existing tables and views in reverse dependency order...`);
  try {
    await client.execute('DROP VIEW IF EXISTS movie_scores');
    console.log('  Dropped view movie_scores.');
  } catch (e) {
    console.warn('  Note: could not drop view movie_scores:', e.message);
  }

  const dropOrder = ['rating_history', 'list_items', 'list_slug_aliases', 'lists', 'watchlist_votes', 'top3', 'ratings', 'movies'];
  for (const table of dropOrder) {
    process.stdout.write(`  Dropping ${table}... `);
    try {
      await client.execute(`DROP TABLE IF EXISTS "${table}"`);
      console.log('done.');
    } catch (e) {
      console.log('FAILED!');
      console.error(`❌ Detailed error dropping ${table}:`, e);
      throw e;
    }
  }

  const activeStmts = statements.filter(s => !s.trim().toUpperCase().startsWith('DROP TABLE'));
  const creates = activeStmts.filter(s => s.trim().toUpperCase().startsWith('CREATE TABLE'));
  const inserts = activeStmts.filter(s => s.trim().toUpperCase().startsWith('INSERT INTO'));

  console.log(`⚡ Creating ${creates.length} tables...`);
  for (const createStmt of creates) {
    await client.execute(createStmt);
  }

  console.log(`⚡ Inserting ${inserts.length} rows in batches of 50 via Turso executeMultiple (FKs off)...`);
  const BATCH_SIZE = 50;
  for (let i = 0; i < inserts.length; i += BATCH_SIZE) {
    const slice = inserts.slice(i, i + BATCH_SIZE);
    const script = [
      'PRAGMA foreign_keys = OFF;',
      'BEGIN TRANSACTION;',
      ...slice,
      'COMMIT;',
    ].join('\n');
    await client.executeMultiple(script);
  }

  try { await client.execute('PRAGMA foreign_keys = ON'); } catch (_) {}
  console.log(`✅ All tables and rows restored successfully!`);

  // 7. Recreate view and run migrations via db.init()
  console.log('🔧 Recreating derived views (movie_scores) and applying dev schema migrations...');
  const db = require('../db');
  await db.init();

  // Ensure group_movie_status for group 1 mirrors restored movies.mn / watchlist
  try {
    await client.execute(`
      INSERT INTO group_movie_status (group_id, movie_id, mn, watchlist)
      SELECT 1, id, COALESCE(mn, 0), COALESCE(watchlist, 0)
      FROM movies
      ON CONFLICT(group_id, movie_id) DO UPDATE SET
        mn = excluded.mn,
        watchlist = excluded.watchlist
    `);
  } catch (e) {
    console.warn('  Note: could not refresh group_movie_status for group 1:', e.message);
  }

  // 8. Query counts after restore
  const afterM = await client.execute('SELECT COUNT(*) as c FROM movies');
  const afterR = await client.execute('SELECT COUNT(*) as c FROM ratings');
  const afterT = await client.execute('SELECT COUNT(*) as c FROM top3');
  const afterCounts = { movies: afterM.rows[0].c, ratings: afterR.rows[0].c, top3: afterT.rows[0].c };

  client.close();

  console.log('\n✅ Database fast-forwarded successfully to latest production data!\n');
  console.log('┌─────────────┬───────────┬──────────┬───────────┐');
  console.log('│ Table       │ Before    │ After    │ Diff      │');
  console.log('├─────────────┼───────────┼──────────┼───────────┤');
  console.log(`│ Movies      │ ${String(beforeCounts.movies).padEnd(9)} │ ${String(afterCounts.movies).padEnd(8)} │ +${String(afterCounts.movies - beforeCounts.movies).padEnd(8)} │`);
  console.log(`│ Ratings     │ ${String(beforeCounts.ratings).padEnd(9)} │ ${String(afterCounts.ratings).padEnd(8)} │ +${String(afterCounts.ratings - beforeCounts.ratings).padEnd(8)} │`);
  console.log(`│ Top 10s     │ ${String(beforeCounts.top3).padEnd(9)} │ ${String(afterCounts.top3).padEnd(8)} │ +${String(afterCounts.top3 - beforeCounts.top3).padEnd(8)} │`);
  console.log('└─────────────┴───────────┴──────────┴───────────┘\n');
}

main().catch(err => {
  console.error('\n❌ Error during database fast-forward:', err.message || err);
  if (err.stack) console.error(err.stack);
  if (err.cause) console.error('Cause:', err.cause);
  if (String(err).includes('401')) {
    console.error('\n💡 HTTP 401 Unauthorized Troubleshooting:');
    console.error('  1. Verify TURSO_DEV_DATABASE_URL points to the DEV database (e.g. libsql://movies-dev-xxxx.turso.io)');
    console.error('  2. Verify TURSO_DEV_AUTH_TOKEN is the full, un-truncated token for movies-dev (JWT starting with eyJ...)');
    console.error('  3. In Render dashboard, click the copy/reveal button on TURSO_AUTH_TOKEN to avoid copying truncated text.');
    console.error('  4. Ensure the token has not expired and was minted for movies-dev (prod tokens get 401 against dev).');
  }
  process.exit(1);
});
