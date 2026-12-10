const cacheByDb = new WeakMap();

export function prepared(db, sql) {
	let cache = cacheByDb.get(db);
	if (!cache) {
		cache = new Map();
		cacheByDb.set(db, cache);
	}
	let statement = cache.get(sql);
	if (!statement) {
		statement = db.prepare(sql);
		cache.set(sql, statement);
	}
	return statement;
}
