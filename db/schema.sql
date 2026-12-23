CREATE TABLE IF NOT EXISTS registrations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, public_id TEXT NOT NULL UNIQUE,
 role TEXT NOT NULL CHECK(role IN ('driver','passenger')), name TEXT NOT NULL, phone TEXT NOT NULL,
 area TEXT NOT NULL, availability TEXT NOT NULL, seats INTEGER, email TEXT, password_hash TEXT,
 user_id INTEGER REFERENCES users(id),
 rules_accepted INTEGER NOT NULL CHECK(rules_accepted = 1),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','archived')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT,
 CHECK((role = 'driver' AND seats BETWEEN 1 AND 4) OR (role = 'passenger' AND seats IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_registrations_status_created ON registrations(status, created_at DESC);
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 phone TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','driver','admin')),
 active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rides (
 id INTEGER PRIMARY KEY AUTOINCREMENT, driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 registration_id INTEGER UNIQUE REFERENCES registrations(id),
 area TEXT NOT NULL, destination TEXT NOT NULL DEFAULT 'ICC Angers', availability TEXT NOT NULL,
 departure_time TEXT NOT NULL DEFAULT '', seats_total INTEGER NOT NULL CHECK(seats_total BETWEEN 1 AND 4),
 notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 cancellation_reason TEXT, cancelled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bookings (
 id INTEGER PRIMARY KEY AUTOINCREMENT, ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
 passenger_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','cancelled')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(ride_id, passenger_id)
);
CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
