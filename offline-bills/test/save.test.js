import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MemoryMeter,
	countBills,
	countLegacy,
	getBill,
	getLegacyKv,
	makeBill,
	openDatabase,
	parseLegacy,
	saveBills,
	seedLegacy,
	serializeLegacy,
} from '../src/index.js';

describe('双写保存', () => {
	it('一次事务同时落新旧两表，两边都能翻到同一张单', () => {
		const db = openDatabase();
		seedLegacy(db, 12_000, new MemoryMeter());

		const fresh = Array.from({ length: 2_000 }, (_, index) => makeBill(12_000 + index));
		saveBills(db, fresh, { dualWrite: true, serialize: serializeLegacy });

		assert.equal(countBills(db), 2_000, '新表只含新写法写入的单据');
		assert.equal(countLegacy(db), 14_000);

		const bill = fresh[337];
		assert.deepEqual(getBill(db, bill.id), bill);
		assert.deepEqual(parseLegacy(getLegacyKv(db, bill.id)), bill);
	});

	it('重复保存走 UPSERT，不制造重复行', () => {
		const db = openDatabase();
		const bills = Array.from({ length: 2_000 }, (_, index) => makeBill(index));
		saveBills(db, bills, { dualWrite: true, serialize: serializeLegacy });
		const changed = bills.map((bill) => ({ ...bill, amount: bill.amount + 1 }));
		saveBills(db, changed, { dualWrite: true, serialize: serializeLegacy });

		assert.equal(countBills(db), 2_000);
		assert.equal(countLegacy(db), 2_000);
		assert.equal(getBill(db, bills[0].id).amount, bills[0].amount + 1);
	});

	it('保存失败时整笔回滚，不留半截数据', () => {
		const db = openDatabase();
		const bills = Array.from({ length: 100 }, (_, index) => makeBill(index));
		const broken = [...bills, { id: 1, code: null, amount: 1, status: 1, issued_at: 1 }];

		assert.throws(() => saveBills(db, broken, { dualWrite: true, serialize: serializeLegacy }));
		assert.equal(countBills(db), 0);
		assert.equal(countLegacy(db), 0);
	});
});
