import { statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	KillSwitch,
	MemoryMeter,
	checkpointAndClose,
	countBills,
	countDuplicateBillIds,
	countLegacy,
	createTempDbPath,
	legacyFingerprint,
	makeBill,
	openDatabase,
	runNaiveMigration,
	runResumableMigration,
	saveBills,
	seedLegacy,
	serializeLegacy,
} from '../src/index.js';

const TOTAL = 12_000;
const BATCH = 200;
const ROUNDS = 7;

const GATES = {
	migrationTotalMs: 110,
	migrationDeltaMs: 60,
	saveDualMs: 85,
	saveDeltaMs: 25,
	dbSizeBytes: 3.4 * 1024 * 1024,
	memoryBytes: 6.2 * 1024 * 1024,
};

const failures = [];

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

async function withTempDb(label, callback) {
	const path = await createTempDbPath(label);
	try {
		return await callback(path);
	} finally {
		await rm(path.slice(0, path.lastIndexOf('/')), { recursive: true, force: true });
	}
}

function measure(callback) {
	const start = performance.now();
	callback();
	return performance.now() - start;
}

function check(name, actual, limit, unit = 'ms') {
	const pass = actual <= limit;
	if (!pass) {
		failures.push(`${name}: ${actual.toFixed(2)}${unit} > ${limit}${unit}`);
	}
	return { name, actual, limit, unit, pass };
}

function freshSeededDb(path = ':memory:') {
	const db = openDatabase(path);
	seedLegacy(db, TOTAL, new MemoryMeter());
	return db;
}

function benchMigrationTiming() {
	const singlePass = [];
	const resumable = [];
	const deltas = [];

	for (let round = 0; round < ROUNDS; round += 1) {
		const baselineDb = freshSeededDb();
		singlePass.push(measure(() => runResumableMigration(baselineDb, { batchSize: BATCH })));
		baselineDb.close();

		const killedDb = freshSeededDb();
		const killMs = measure(() => {
			try {
				runResumableMigration(killedDb, { batchSize: BATCH, killAfterBatches: 36 });
			} catch (error) {
				if (!(error instanceof KillSwitch)) {
					throw error;
				}
			}
		});
		const resumeMs = measure(() => runResumableMigration(killedDb, { batchSize: BATCH }));
		resumable.push(killMs + resumeMs);
		deltas.push(killMs + resumeMs - singlePass[round]);
		killedDb.close();
	}

	return {
		singlePass: median(singlePass),
		resumable: median(resumable),
		delta: median(deltas),
	};
}

function benchSaveTiming() {
	const singleWrite = [];
	const dualWrite = [];

	for (let round = 0; round < ROUNDS; round += 1) {
		const db = openDatabase();
		const bills = Array.from({ length: 2_000 }, (_, index) => makeBill(round * 10_000 + index));
		singleWrite.push(
			measure(() => saveBills(db, bills, { dualWrite: false, serialize: serializeLegacy })),
		);
		dualWrite.push(
			measure(() =>
				saveBills(
					db,
					bills.map((bill) => ({ ...bill, id: bill.id + 5_000_000 })),
					{ dualWrite: true, serialize: serializeLegacy },
				)),
		);
		db.close();
	}

	return {
		single: median(singleWrite),
		dual: median(dualWrite),
		delta: median(dualWrite) - median(singleWrite),
	};
}

async function benchDbSize() {
	return withTempDb('size', (path) => {
		const db = openDatabase(path);
		seedLegacy(db, TOTAL, new MemoryMeter());
		try {
			runResumableMigration(db, { batchSize: BATCH, killAfterBatches: 36 });
		} catch (error) {
			if (!(error instanceof KillSwitch)) {
				throw error;
			}
		}
		runResumableMigration(db, { batchSize: BATCH });
		checkpointAndClose(db);
		return statSync(path).size;
	});
}

function benchMemory() {
	const db = freshSeededDb();
	const meter = new MemoryMeter();
	const heapSamples = [process.memoryUsage().heapUsed];

	try {
		try {
			runResumableMigration(db, { batchSize: BATCH, meter, killAfterBatches: 36 });
		} catch (error) {
			if (!(error instanceof KillSwitch)) {
				throw error;
			}
		}
		heapSamples.push(process.memoryUsage().heapUsed);
		runResumableMigration(db, { batchSize: BATCH, meter });
		heapSamples.push(process.memoryUsage().heapUsed);
	} finally {
		db.close();
	}

	return {
		enginePeak: meter.peak,
		processHeapBaseline: Math.min(...heapSamples),
		processHeapPeak: Math.max(...heapSamples),
	};
}

function benchCorrectness() {
	const db = freshSeededDb();
	const fingerprintBefore = legacyFingerprint(db);

	try {
		runResumableMigration(db, { batchSize: BATCH, killAfterBatches: 36 });
	} catch (error) {
		if (!(error instanceof KillSwitch)) {
			throw error;
		}
	}
	const partial = countBills(db);
	runResumableMigration(db, { batchSize: BATCH });

	const result = {
		partial,
		newCount: countBills(db),
		legacyCount: countLegacy(db),
		duplicates: countDuplicateBillIds(db),
		legacyUntouched:
			legacyFingerprint(db).checksum === fingerprintBefore.checksum
			&& legacyFingerprint(db).rows === fingerprintBefore.rows,
	};
	db.close();
	return result;
}

function benchNaiveBaseline() {
	const db = freshSeededDb();
	const meter = new MemoryMeter();
	const elapsed = measure(() => runNaiveMigration(db, { meter }));
	db.close();
	return { elapsed, enginePeak: meter.peak };
}

function reportGate(row) {
	const status = row.pass ? 'PASS' : 'FAIL';
	console.log(
		`[${status}] ${row.name}: ${row.actual.toFixed(2)}${row.unit} (门槛 ${row.limit}${row.unit})`,
	);
}

const migration = benchMigrationTiming();
const save = benchSaveTiming();
const size = await benchDbSize();
const memory = benchMemory();
	const correctness = benchCorrectness();
const naive = benchNaiveBaseline();

console.log('=== 正确性（硬约束）===');
console.log(`被杀点落库条数: ${correctness.partial}`);
console.log(`新版本读出: ${correctness.newCount} 条（要求 12000）`);
console.log(`旧版本读出: ${correctness.legacyCount} 条（要求 12000）`);
console.log(`重复单据: ${correctness.duplicates} 条（要求 0）`);
console.log(`旧表指纹不变: ${correctness.legacyUntouched}`);

if (correctness.newCount !== TOTAL || correctness.legacyCount !== TOTAL) {
	failures.push('两边读数必须都是 12000');
}
if (correctness.duplicates !== 0) {
	failures.push('搬迁后不允许出现重复单据');
}
if (!correctness.legacyUntouched) {
	failures.push('旧写法数据在搬迁中被改动，回退版本无法保证一条不差');
}
if (correctness.partial !== 36 * BATCH) {
	failures.push(`被杀点应停在 7200 条，实际 ${correctness.partial}`);
}

console.log('\n=== 搬迁耗时（中位数 ms）===');
console.log(`一次性搬迁基线: ${migration.singlePass.toFixed(2)} ms`);
console.log(`被杀后续跑总耗时: ${migration.resumable.toFixed(2)} ms`);
reportGate(check('搬迁总耗时', migration.resumable, GATES.migrationTotalMs));
reportGate(check('续跑相对一次性多花', migration.delta, GATES.migrationDeltaMs));

console.log('\n=== 两千条保存耗时（中位数 ms）===');
console.log(`只写新表单写: ${save.single.toFixed(2)} ms`);
console.log(`新旧双写: ${save.dual.toFixed(2)} ms`);
reportGate(check('双写保存耗时', save.dual, GATES.saveDualMs));
reportGate(check('双写比单写多花', save.delta, GATES.saveDeltaMs));

console.log('\n=== 体积与内存 ===');
reportGate({
	name: '本地库文件体积',
	actual: size,
	limit: GATES.dbSizeBytes,
	unit: 'B',
	pass: size <= GATES.dbSizeBytes,
});
if (size > GATES.dbSizeBytes) {
	failures.push(`本地库体积 ${size}B 超过 3.4MB 封顶`);
}
reportGate({
	name: '搬迁引擎峰值内存（批次高水位）',
	actual: memory.enginePeak,
	limit: GATES.memoryBytes,
	unit: 'B',
	pass: memory.enginePeak <= GATES.memoryBytes,
});
if (memory.enginePeak > GATES.memoryBytes) {
	failures.push('搬迁峰值内存超过 6.2MB');
}
console.log(
	`进程 heapUsed 采样: 基线 ${(memory.processHeapBaseline / 1048576).toFixed(3)} MB / 峰值 ${(memory.processHeapPeak / 1048576).toFixed(3)} MB（宿主基线，不计入 6.2MB 门槛）`,
);

console.log('\n=== 旧的一次性搬迁（对照基线）===');
console.log(`耗时: ${naive.elapsed.toFixed(2)} ms，整表高水位: ${(naive.enginePeak / 1048576).toFixed(3)} MB`);

console.log('\n=== 结论 ===');
if (failures.length === 0) {
	console.log('全部硬约束达成：回退有底、续跑不重、体积/速度/内存全部压进门槛。');
	process.exit(0);
} else {
	console.log('存在未达标项：');
	for (const failure of failures) {
		console.log(` - ${failure}`);
	}
	process.exit(1);
}
