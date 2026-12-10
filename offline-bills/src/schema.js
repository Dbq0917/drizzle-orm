export const TABLES = {
	legacy: 'legacy_bill_kv',
	bill: 'bill',
	migration: 'bill_migration',
	naiveStage: 'bill_naive_stage',
};

const PRAGMA_STATEMENTS = [
	'PRAGMA journal_mode=WAL',
	'PRAGMA synchronous=NORMAL',
	'PRAGMA temp_store=MEMORY',
	'PRAGMA cache_size=-2048',
];

export function applyPragmas(db) {
	for (const statement of PRAGMA_STATEMENTS) {
		db.exec(statement);
	}
}

export const DDL = {
	legacy: `CREATE TABLE IF NOT EXISTS ${TABLES.legacy} (
		id INTEGER PRIMARY KEY,
		kv TEXT NOT NULL
	)`,
	bill: `CREATE TABLE IF NOT EXISTS ${TABLES.bill} (
		id INTEGER PRIMARY KEY,
		code TEXT NOT NULL,
		amount INTEGER NOT NULL,
		status INTEGER NOT NULL,
		issued_at INTEGER NOT NULL
	)`,
	migration: `CREATE TABLE IF NOT EXISTS ${TABLES.migration} (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		last_id INTEGER NOT NULL,
		done INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	naiveStage: `CREATE TABLE IF NOT EXISTS ${TABLES.naiveStage} (
		legacy_id INTEGER NOT NULL,
		code TEXT NOT NULL,
		amount INTEGER NOT NULL,
		status INTEGER NOT NULL,
		issued_at INTEGER NOT NULL
	)`,
};

const FORBIDDEN_PATTERNS = [
	/\bDROP\b/i,
	/\bALTER\s+TABLE\b/i,
	/\bTRUNCATE\b/i,
	/\bDELETE\s+FROM\b/i,
];

export function assertNonDestructive(sql) {
	for (const pattern of FORBIDDEN_PATTERNS) {
		if (pattern.test(sql)) {
			throw new Error(`搬迁期间禁止破坏性 SQL: ${sql}`);
		}
	}
}
