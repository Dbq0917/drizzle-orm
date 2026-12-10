import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MemoryMeter,
	assertNonDestructive,
	estimateRows,
	makeBill,
	openDatabase,
	runNaiveMigration,
	runResumableMigration,
	seedLegacy,
	countNaiveDuplicateRows,
	countNaiveStageRows,
} from '../src/index.js';

describe('防护与边界', () => {
	it('搬迁引擎拒绝 DROP / DELETE / ALTER 类破坏性 SQL', () => {
		assert.throws(() => assertNonDestructive('DROP TABLE bill'));
		assert.throws(() => assertNonDestructive('DELETE FROM bill'));
		assert.throws(() => assertNonDestructive('ALTER TABLE bill RENAME TO old'));
		assert.doesNotThrow(() => assertNonDestructive('INSERT INTO bill VALUES (?)'));
	});

	it('续跑引擎的单批内存有硬上限，远低于整表加载', () => {
		const db = openDatabase();
		seedLegacy(db, 12_000, new MemoryMeter());
		const meter = new MemoryMeter();
		runResumableMigration(db, { batchSize: 200, meter });

		const fullLoad = estimateRows(Array.from({ length: 12_000 }, (_, index) => makeBill(index)));
		assert.ok(meter.peak < fullLoad / 30, '峰值不足整表加载的 1/30');
		assert.ok(meter.peak < 6.2 * 1024 * 1024, '峰值压进 6.2MB');
	});

	it('对照：旧的一次性搬迁把整表读进内存，续跑会堆出重复', () => {
		const db = openDatabase();
		seedLegacy(db, 12_000, new MemoryMeter());

		const naiveMeter = new MemoryMeter();
		runNaiveMigration(db, { meter: naiveMeter });
		const resumableMeter = new MemoryMeter();
		const freshDb = openDatabase();
		seedLegacy(freshDb, 12_000, new MemoryMeter());
		runResumableMigration(freshDb, { batchSize: 200, meter: resumableMeter });
		runNaiveMigration(db, { meter: naiveMeter });

		assert.equal(countNaiveStageRows(db), 24_000);
		assert.equal(countNaiveDuplicateRows(db), 12_000, '旧写法续跑必出重复');
		assert.ok(
			naiveMeter.peak > resumableMeter.peak * 30,
			'旧写法整表加载峰值是分批搬迁的 30 倍以上',
		);
	});
});
