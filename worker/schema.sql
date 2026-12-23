-- A passkey prompt that was opened. `code` is the hash of the code it will use up.
CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, code TEXT);
CREATE INDEX IF NOT EXISTS stale_challenges ON challenges(expires);
-- `zone` is the time zone a person's days end in. While `auto` is on it follows the device they last used.
CREATE TABLE IF NOT EXISTS accounts(
  id TEXT PRIMARY KEY, upload TEXT UNIQUE, zone TEXT NOT NULL DEFAULT 'UTC', auto INTEGER NOT NULL DEFAULT 1
);
-- An account can have several passkeys. Each only works at the address (`site`) it was made for.
CREATE TABLE IF NOT EXISTS passkeys(
  credential TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, site TEXT NOT NULL,
  name TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS passkeys_owner ON passkeys(owner);
-- Hashes of codes that add one passkey to an account: a 'device' code for a few minutes, and a
-- 'recovery' code that doesn't expire. An account has at most one of each.
CREATE TABLE IF NOT EXISTS codes(
  hash TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER, UNIQUE(owner,kind)
);
CREATE INDEX IF NOT EXISTS stale_codes ON codes(expires) WHERE expires IS NOT NULL;
-- Removing a passkey signs out whoever signed in with it.
CREATE TABLE IF NOT EXISTS sessions(
  hash TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires INTEGER NOT NULL,
  passkey TEXT NOT NULL REFERENCES passkeys(credential) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS stale_sessions ON sessions(expires);
CREATE INDEX IF NOT EXISTS sessions_passkey ON sessions(passkey);
-- `latest` is the newest export. `plan` holds the plan and its settings. `pending` lists API
-- uploads that aren't filed into months yet, one JSON object per line, and `filing` when to do it.
CREATE TABLE IF NOT EXISTS villages(
  owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, tag TEXT NOT NULL, rev INTEGER NOT NULL,
  latest TEXT NOT NULL, plan TEXT NOT NULL,
  uploads INTEGER DEFAULT 0, day INTEGER DEFAULT 0, filing INTEGER, pending TEXT NOT NULL DEFAULT '', PRIMARY KEY(owner,tag)
);
CREATE INDEX IF NOT EXISTS due_filing ON villages(filing) WHERE filing IS NOT NULL;
-- The history, filed by month (clash/archive.js). `rev` is the village revision that last changed it.
-- `log` lists finished upgrades and `exports` the packed exports, both compressed. The columns that
-- list months come first, so listing them doesn't read the exports.
CREATE TABLE IF NOT EXISTS months(
  owner TEXT NOT NULL, tag TEXT NOT NULL, month INTEGER NOT NULL, rev INTEGER NOT NULL, count INTEGER NOT NULL,
  log TEXT NOT NULL, exports TEXT NOT NULL, PRIMARY KEY(owner,tag,month),
  FOREIGN KEY(owner,tag) REFERENCES villages(owner,tag) ON DELETE CASCADE
);
-- Where notifications go. `target` and `secret` are encrypted with HOOK_KEY.
CREATE TABLE IF NOT EXISTS hooks(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created INTEGER NOT NULL,
  kind TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, secret TEXT, settings TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0, tested INTEGER NOT NULL DEFAULT 0, sent INTEGER, error TEXT
);
CREATE INDEX IF NOT EXISTS hooks_owner ON hooks(owner);
-- What each destination will hear about one village, and when the next message is due.
CREATE TABLE IF NOT EXISTS queues(
  hook TEXT NOT NULL REFERENCES hooks(id) ON DELETE CASCADE, owner TEXT NOT NULL, tag TEXT NOT NULL, rev INTEGER NOT NULL,
  jobs TEXT NOT NULL, due INTEGER, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(hook,tag),
  FOREIGN KEY(owner,tag) REFERENCES villages(owner,tag) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS queues_village ON queues(owner,tag);
CREATE INDEX IF NOT EXISTS due_queues ON queues(due) WHERE due IS NOT NULL;
