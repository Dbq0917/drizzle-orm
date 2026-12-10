import { parseLegacy } from './data.js';
import { readLegacyAll } from './legacy-store.js';
import { MemoryMeter } from './memory-meter.js';
import { prepared } from './prep.js';
import { assertNonDestructive, DDL, TABLES } from './schema.js';

export class KillSwitch extends Error {
	constructor(batchesDone, lastId) {
		super('模拟小程序被系统回收');
		this.name = 'KillSwitch';
		this.batchesDone = batchesDone;
		this.lastId = lastId;
	}
}

export function ensureMigrationSchema(db) {
	db.exec(DDL.migration);
}

export function getMigrationState(db) {
	ensureMigrationSchema(db);
	const row = prepared(db, `SELECT last_id, done FROM ${TABLES.migration} WHERE id = 1`).get();
	if (!row) {
		return { started: false, done: false, lastId: 0 };
	}
	return { started: true, done: row.done === 1, lastId: row.last_id };
}

function writeCheckpoint(db, lastId, done) {
	const sql = `INSERT INTO ${TABLES.migration} (id, last_id, done, updated_at)
		VALUES (1, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			last_id = excluded.last_id,
			done = excluded.done,
			updated_at = excluded.updated_at`;
	assertNonDestructive(sql);
	prepared(db, sql).run(lastId, done ? 1 : 0, Date.now());
}

export function runResumableMigration(db, options = {}) {
	const {
		batchSize = 200,
		meter = new MemoryMeter(),
		killAfterBatches = null,
	} = options;

	ensureMigrationSchema(db);
	db.exec(DDL.bill);

	const state = getMigrationState(db);
	if (state.done) {
		return {
			status: 'completed',
			batches: 0,
			rowsMigrated: 0,
			killed: false,
			resumedFrom: state.lastId,
			memoryPeak: meter.peak,
		};
	}

	const batchSelectSql = `SELECT id, kv FROM ${TABLES.legacy}
		WHERE id > ? ORDER BY id LIMIT ?`;
	const upsertSql = `INSERT INTO ${TABLES.bill}
		(id, code, amount, status, issued_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			code = excluded.code,
			amount = excluded.amount,
			status = excluded.status,
			issued_at = excluded.issued_at`;
	assertNonDestructive(batchSelectSql);
	assertNonDestructive(upsertSql);

	const selectBatch = prepared(db, batchSelectSql);
	const upsertBill = prepared(db, upsertSql);

	let lastId = state.lastId;
	let batches = 0;
	let rowsMigrated = 0;

	while (true) {
		const rows = selectBatch.all(lastId, batchSize);
		const handle = meter.hold('migration-batch', rows);
		if (rows.length === 0) {
			meter.release(handle);
			writeCheckpoint(db, lastId, true);
			return {
				status: 'completed',
				batches,
				rowsMigrated,
				killed: false,
				resumedFrom: state.lastId,
				memoryPeak: meter.peak,
			};
		}

		db.exec('BEGIN');
		try {
			for (const row of rows) {
				const bill = parseLegacy(row.kv);
				upsertBill.run(
					bill.id,
					bill.code,
					bill.amount,
					bill.status,
					bill.issued_at,
				);
			}
			lastId = rows[rows.length - 1].id;
			writeCheckpoint(db, lastId, false);
			db.exec('COMMIT');
		} catch (error) {
			db.exec('ROLLBACK');
			meter.release(handle);
			throw error;
		}
		meter.release(handle);

		batches += 1;
		rowsMigrated += rows.length;
		if (killAfterBatches !== null && batches >= killAfterBatches) {
			throw new KillSwitch(batches, lastId);
		}
	}
}

export function runNaiveMigration(db, options = {}) {
	const { meter = new MemoryMeter() } = options;
	db.exec(DDL.naiveStage);
	const insertStage = prepared(db, `INSERT INTO ${TABLES.naiveStage}
		(legacy_id, code, amount, status, issued_at) VALUES (?, ?, ?, ?, ?)`);

	const allRows = readLegacyAll(db);
	const handle = meter.hold('naive-full-load', allRows);
	db.exec('BEGIN');
	try {
		for (const row of allRows) {
			const bill = parseLegacy(row.kv);
			insertStage.run(
				bill.id,
				bill.code,
				bill.amount,
				bill.status,
				bill.issued_at,
			);
		}
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		meter.release(handle);
		throw error;
	}
	meter.release(handle);
	return { rowsLoaded: allRows.length, memoryPeak: meter.peak };
}

export function countNaiveStageRows(db) {
	return prepared(db, `SELECT count(*) AS c FROM ${TABLES.naiveStage}`).get().c;
}

export function countNaiveDuplicateRows(db) {
	return prepared(
		db,
		`SELECT count(*) AS c FROM (
			SELECT legacy_id FROM ${TABLES.naiveStage}
			GROUP BY legacy_id HAVING count(*) > 1
		)`,
	).get().c;
}

export function captureTableIdentity(db) {
	return prepared(
		db,
		`SELECT name, rootpage, sql FROM sqlite_schema
		WHERE type = 'table' AND name IN (?, ?, ?)
		ORDER BY name`,
	).all(TABLES.legacy, TABLES.bill, TABLES.migration);
}
