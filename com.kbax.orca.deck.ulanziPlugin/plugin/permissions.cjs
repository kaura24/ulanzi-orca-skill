'use strict';

/**
 * Reads Orca's own coordinator-approval permission.
 *
 * The Ulanzi plugin must never widen Orca's permission: it only mirrors
 * Settings → "Let coordinators approve worker permission prompts"
 * (`orchestrationCoordinatorApprovalsEnabled`) from the active local profile.
 * The value is cached briefly and the database is opened read-only.
 */

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULT_DB = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'orca',
  'profiles',
  'local-default',
  'profile-state.db',
);
const DEFAULT_SQLITE = '/usr/bin/sqlite3';
const SETTINGS_SQL =
  "select payload from profile_state_documents where domain='settings' limit 1;";

function expandHome(value) {
  if (typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

/**
 * @param {object} options
 * @param {'auto'|true|false} [options.mode] auto = read Orca's setting
 * @param {string} [options.dbPath] profile-state.db
 * @param {string} [options.sqlitePath] sqlite3 executable
 * @param {number} [options.ttlMs] cache TTL
 * @param {Function} [options.runCommand] sync test replacement (file, args) -> stdout
 * @param {Function} [options.now]
 */
function createPermissionReader({
  mode = 'auto',
  dbPath = DEFAULT_DB,
  sqlitePath = DEFAULT_SQLITE,
  ttlMs = 5000,
  runCommand,
  now = Date.now,
} = {}) {
  if (mode === true || mode === false) {
    return { enabled: () => mode, source: 'config', dbPath: null };
  }

  const execute =
    typeof runCommand === 'function'
      ? runCommand
      : (file, args) =>
          execFileSync(file, args, {
            encoding: 'utf8',
            timeout: 4000,
            maxBuffer: 1024 * 1024,
          });

  const db = expandHome(dbPath);
  const uri = `file:${db}?mode=ro`;
  let cached = false;
  let cachedAt = -Infinity;

  function read() {
    const at = typeof now === 'function' ? now() : Date.now();
    if (at - cachedAt < ttlMs) return cached;
    cachedAt = at;
    cached = false;
    try {
      const raw = execute(expandHome(sqlitePath), [uri, SETTINGS_SQL]);
      const payload = JSON.parse(String(raw).trim());
      cached = payload.orchestrationCoordinatorApprovalsEnabled === true;
    } catch (error) {
      // Unreadable settings mean "not allowed" — never wider than Orca.
      cached = false;
    }
    return cached;
  }

  return { enabled: read, read, source: 'orca-settings', dbPath: db };
}

module.exports = {
  createPermissionReader,
  DEFAULT_DB,
  DEFAULT_SQLITE,
  SETTINGS_SQL,
  expandHome,
};
