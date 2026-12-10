export * from './bill-store.js';
export * from './data.js';
export * from './legacy-store.js';
export * from './memory-meter.js';
export * from './migration.js';
export * from './schema.js';

import { DatabaseSync } from 'node:sqlite';
import { rmSync, statSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPragmas } from './schema.js';

export function openDatabase(path = ':memory:') {
	const db = new DatabaseSync(path);
	applyPragmas(db);
	return db;
}

export async function createTempDbPath(label = 'offline-bills') {
	const directory = await mkdtemp(join(tmpdir(), `${label}-`));
	return join(directory, 'bills.db');
}

export function cleanupDb(path) {
	if (!path || path === ':memory:') {
		return;
	}
	rmSync(path, { force: true });
	rmSync(`${path}-wal`, { force: true });
	rmSync(`${path}-shm`, { force: true });
}

export function checkpointAndClose(db) {
	db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
	db.close();
}

export function fileBytes(path) {
	return statSync(path).size;
}
