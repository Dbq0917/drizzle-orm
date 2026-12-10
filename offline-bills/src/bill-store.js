import { prepared } from './prep.js';
import { DDL, TABLES } from './schema.js';

export function ensureBillSchema(db) {
	db.exec(DDL.bill);
}

const UPSERT_SQL = `INSERT INTO ${TABLES.bill}
	(id, code, amount, status, issued_at)
	VALUES (?, ?, ?, ?, ?)
	ON CONFLICT(id) DO UPDATE SET
		code = excluded.code,
		amount = excluded.amount,
		status = excluded.status,
		issued_at = excluded.issued_at`;

const LEGACY_INSERT_SQL = `INSERT INTO ${TABLES.legacy} (id, kv) VALUES (?, ?)
	ON CONFLICT(id) DO UPDATE SET kv = excluded.kv`;

export function saveBills(db, bills, { dualWrite, serialize }) {
	ensureBillSchema(db);
	if (dualWrite) {
		db.exec(DDL.legacy);
	}
	const upsertBill = prepared(db, UPSERT_SQL);
	const upsertLegacy = dualWrite ? prepared(db, LEGACY_INSERT_SQL) : null;
	db.exec('BEGIN');
	try {
		for (const bill of bills) {
			upsertBill.run(bill.id, bill.code, bill.amount, bill.status, bill.issued_at);
			if (upsertLegacy) {
				upsertLegacy.run(bill.id, serialize(bill));
			}
		}
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function countBills(db) {
	return prepared(db, `SELECT count(*) AS c FROM ${TABLES.bill}`).get().c;
}

export function getBill(db, id) {
	const row = prepared(
		db,
		`SELECT id, code, amount, status, issued_at FROM ${TABLES.bill} WHERE id = ?`,
	).get(id);
	return row ? { ...row } : null;
}

export function listBills(db, limit = 100, offset = 0) {
	return prepared(
		db,
		`SELECT id, code, amount, status, issued_at FROM ${TABLES.bill}
		ORDER BY id LIMIT ? OFFSET ?`,
	).all(limit, offset).map((row) => ({ ...row }));
}

export function countDuplicateBillIds(db) {
	const row = prepared(
		db,
		`SELECT count(*) AS c FROM (
			SELECT id FROM ${TABLES.bill} GROUP BY id HAVING count(*) > 1
		)`,
	).get();
	return row.c;
}
