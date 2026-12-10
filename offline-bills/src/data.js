const EPOCH_MS = Date.UTC(2024, 0, 1);
const HOUR_MS = 60 * 60 * 1000;

export function makeBill(index) {
	const id = index + 1;
	return {
		id,
		code: `BILL-${String(id).padStart(6, '0')}`,
		amount: (index * 137) % 100_000,
		status: index % 5,
		issued_at: EPOCH_MS + index * HOUR_MS,
	};
}

export function serializeLegacy(bill) {
	return JSON.stringify(bill);
}

export function parseLegacy(kv) {
	return JSON.parse(kv);
}
