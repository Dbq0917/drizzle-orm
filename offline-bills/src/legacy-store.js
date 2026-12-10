import { makeBill, serializeLegacy } from './data.js';
import { prepared } from './prep.js';
import { DDL, TABLES } from './schema.js';

export function ensureLegacySchema(db) {
	db.exec(DDL.legacy);
}

export function seedLegacy(db, total, meter) {
	ensureLegacySchema(db);
	const insert = prepared(db, `INSERT INTO ${TABLES.legacy} (id, kv) VALUES (?, ?)`);
	const batch = [];
	let handle;
	db.exec('BEGIN');
	try {
		for (let index = 0; index < total; index += 1) {
			const bill = makeBill(index);
			batch.push({ id: bill.id, kv: serializeLegacy(bill) });
			if (batch.length === 500) {
				if (handle) meter.release(handle);
				handle = meter.hold('seed', batch);
				for (const row of batch) {
					insert.run(row.id, row.kv);
				}
				batch.length = 0;
			}
		}
		for (const row of batch) {
			insert.run(row.id, row.kv);
		}
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	} finally {
		if (handle) meter.release(handle);
	}
}

export function countLegacy(db) {
	return prepared(db, `SELECT count(*) AS c FROM ${TABLES.legacy}`).get().c;
}

export function getLegacyKv(db, id) {
	const row = prepared(db, `SELECT kv FROM ${TABLES.legacy} WHERE id = ?`).get(id);
	return row ? row.kv : null;
}

export function readLegacyBatch(db, afterId, limit) {
	return prepared(
		db,
		`SELECT id, kv FROM ${TABLES.legacy} WHERE id > ? ORDER BY id LIMIT ?`,
	).all(afterId, limit).map((row) => ({ ...row }));
}

export function readLegacyAll(db) {
	return prepared(db, `SELECT id, kv FROM ${TABLES.legacy} ORDER BY id`)
		.all()
		.map((row) => ({ ...row }));
}

export function legacyFingerprint(db) {
	const rows = readLegacyAll(db);
	let checksum = 0;
	for (const row of rows) {
		checksum = (checksum + row.id * 31 + hashString(row.kv)) >>> 0;
	}
	return { rows: rows.length, checksum };
}

function hashString(value) {
	let hash = 5381;
	for (let index = 0; index < value.length; index += 1) {
		hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0;
	}
	return hash;
}
