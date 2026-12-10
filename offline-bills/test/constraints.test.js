import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MemoryMeter,
	makeBill,
	openDatabase,
	runResumableMigration,
	saveBills,
	seedLegacy,
	serializeLegacy,
	TABLES,
} from '../src/index.js';

describe('去重约束前置生效', () => {
	it('bill 表建表即带主键，裸插重复 id 直接被数据库拒绝', () => {
		const db = openDatabase();
		seedLegacy(db, 100, new MemoryMeter());
		saveBills(db, [makeBill(0)], { dualWrite: false, serialize: serializeLegacy });

		assert.throws(
			() => db.prepare(`INSERT INTO ${TABLES.bill} (id, code, amount, status, issued_at) VALUES (?, ?, ?, ?, ?)`)
				.run(1, 'DUP', 1, 1, 1),
			/UNIQUE|constraint/i,
		);
	});

	it('搬迁完成后无需补建任何唯一索引', () => {
		const db = openDatabase();
		seedLegacy(db, 500, new MemoryMeter());
		runResumableMigration(db, { batchSize: 100 });

		const ddl = db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(TABLES.bill).sql;
		assert.match(ddl, /id INTEGER PRIMARY KEY/, '主键随建表存在，不依赖事后补建唯一索引');
	});
});
