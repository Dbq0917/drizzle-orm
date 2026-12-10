const OBJECT_OVERHEAD = 64;
const ARRAY_OVERHEAD = 32;
const SLOT_BYTES = 8;

export function estimateRow(row) {
	let bytes = OBJECT_OVERHEAD;
	for (const value of Object.values(row)) {
		bytes += SLOT_BYTES;
		bytes += typeof value === 'string' ? value.length * 2 : SLOT_BYTES;
	}
	return bytes;
}

export function estimateRows(rows) {
	let bytes = ARRAY_OVERHEAD;
	for (const row of rows) {
		bytes += estimateRow(row);
	}
	return bytes;
}

export class MemoryMeter {
	#retained = 0;
	#peak = 0;

	hold(label, rows) {
		const bytes = estimateRows(rows);
		this.#retained += bytes;
		if (this.#retained > this.#peak) {
			this.#peak = this.#retained;
		}
		return { label, bytes, released: false };
	}

	release(handle) {
		if (!handle || handle.released) {
			return;
		}
		handle.released = true;
		this.#retained -= handle.bytes;
	}

	get peak() {
		return this.#peak;
	}

	get retained() {
		return this.#retained;
	}
}
