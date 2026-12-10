import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MemoryMeter,
	KillSwitch,
	captureTableIdentity,
	checkpointAndClose,
	countBills,
	countDuplicateBillIds,
	countLegacy,
	createTempDbPath,
	getBill,
	getLegacyKv,
	legacyFingerprint,
	makeBill,
	openDatabase,
	parseLegacy,
	runResumableMigration,
	seedLegacy,
} from '../src/index.js';

const TOTAL = 12_000;
const BATCH = 200;

describe('可断点续跑的搬迁', () => {
	it('中途被杀后重跑一轮跑完，不重来、不重复、不丢单', () => {
		const db = openDatabase();
		seedLegacy(db, TOTAL, new MemoryMeter());
		const beforeFingerprint = legacyFingerprint(db);
		const identityBefore = captureTableIdentity(db);

		const firstMeter = new MemoryMeter();
		assert.throws(
			() => runResumableMigration(db, { batchSize: BATCH, meter: firstMeter, killAfterBatches: 36 }),
			KillSwitch,
		);

		assert.equal(countBills(db), 36 * BATCH, '被杀点停在 7200 条');
		assert.equal(countDuplicateBillIds(db), 0);

		const secondMeter = new MemoryMeter();
		const result = runResumableMigration(db, { batchSize: BATCH, meter: secondMeter });

		assert.equal(result.status, 'completed');
		assert.equal(result.killed, false);
		assert.equal(countBills(db), TOTAL, '新版本读出一万二千条');
		assert.equal(countLegacy(db), TOTAL, '旧版本仍读出一万二千条');
		assert.equal(countDuplicateBillIds(db), 0, '重复一条都不许有');

		for (const index of [0, 7_199, 7_200, TOTAL - 1]) {
			const bill = makeBill(index);
			assert.deepEqual(getBill(db, bill.id), bill);
			assert.deepEqual(parseLegacy(getLegacyKv(db, bill.id)), bill);
		}

		assert.deepEqual(legacyFingerprint(db), beforeFingerprint, '旧写法数据一条不差');
		const identityAfter = captureTableIdentity(db);
		for (const before of identityBefore) {
			const after = identityAfter.find((row) => row.name === before.name);
			assert.ok(after, `表 ${before.name} 仍然存在`);
			assert.equal(after.rootpage, before.rootpage, `表 ${before.name} 没有被推倒重建`);
			assert.equal(after.sql, before.sql);
		}
		const namesAfter = new Set(identityAfter.map((row) => row.name));
		assert.ok(namesAfter.has('bill'));
		assert.ok(namesAfter.has('bill_migration'));
	});

	it('真重启（关闭重开数据库文件）后仍从断点继续', async () => {
		const path = await createTempDbPath('restart');
		const firstDb = openDatabase(path);
		seedLegacy(firstDb, TOTAL, new MemoryMeter());
		assert.throws(
			() => runResumableMigration(firstDb, { batchSize: BATCH, killAfterBatches: 24 }),
			KillSwitch,
		);
		checkpointAndClose(firstDb);

		const secondDb = openDatabase(path);
		const result = runResumableMigration(secondDb, { batchSize: BATCH });
		assert.equal(result.status, 'completed');
		assert.equal(result.resumedFrom, 24 * BATCH);
		assert.equal(countBills(secondDb), TOTAL);
		assert.equal(countDuplicateBillIds(secondDb), 0);
		secondDb.close();
	});

	it('再跑一轮直接空转，不产生重复', () => {
		const db = openDatabase();
		seedLegacy(db, TOTAL, new MemoryMeter());
		runResumableMigration(db, { batchSize: BATCH });
		const result = runResumableMigration(db, { batchSize: BATCH });

		assert.equal(result.status, 'completed');
		assert.equal(result.rowsMigrated, 0);
		assert.equal(countBills(db), TOTAL);
		assert.equal(countDuplicateBillIds(db), 0);
	});

	it('任意批次边界被杀都能续跑且总数正确', () => {
		for (const killAt of [1, 7, 36, 59]) {
			const db = openDatabase();
			seedLegacy(db, TOTAL, new MemoryMeter());
			assert.throws(
				() => runResumableMigration(db, { batchSize: BATCH, killAfterBatches: killAt }),
				KillSwitch,
			);
			runResumableMigration(db, { batchSize: BATCH });
			assert.equal(countBills(db), TOTAL, `killAt=${killAt} 总数正确`);
			assert.equal(countDuplicateBillIds(db), 0, `killAt=${killAt} 无重复`);
		}
	});
});
