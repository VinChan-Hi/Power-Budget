import type { DatasheetInput, DatasheetKey, DatasheetRequest } from '../src/flow/datasheets';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
	deleteDatasheet,
	getDatasheetPdf,
	getSavedDatasheetPdf,
	listDatasheets,
	listSavedDatasheets,
	queryDatasheet,
	querySavedDatasheet,
	saveDatasheet,
	saveDatasheetFigure,
	setDatasheetAccess,
} from '../src/flow/datasheets';

// 没有真实 EDA、网络或文件依赖。构造 PDF 头及足以跨块的载荷；实际解析由 PDF.js 的自测覆盖。
const store = new Map<string, string>();
const reads: string[] = [];
let writesBeforeFailure = Infinity;
let blockedDirectory: string | undefined;
const storage = {
	getExtensionAllUserConfigs() {
		return Object.fromEntries(store);
	},
	getExtensionUserConfig(key: string) {
		reads.push(key);
		return store.get(key);
	},
	async setExtensionUserConfig(key: string, value: string) {
		if (writesBeforeFailure-- <= 0 || key === blockedDirectory)
			return false;
		store.set(key, value);
		return true;
	},
	async deleteExtensionUserConfig(key: string) {
		if (key === blockedDirectory)
			return false;
		return store.delete(key);
	},
};
(globalThis as any).eda = { sys_Storage: storage };
const key: DatasheetKey = { projectId: 'A|P', model: 'TPS-1', supplierId: 'C123' };
const pdf = Buffer.from(`%PDF-1.7\n${'x'.repeat(201000)}\n%%EOF`);
const input: DatasheetInput = {
	title: 'TPS-1 示例文档',
	revision: 'r1',
	allowAi: false,
	base64: pdf.toString('base64'),
	pages: [
		'Typical Application\nVIN | GND | VOUT\nRecommended CIN = 10 µF',
		'',
		'Pin functions\n1  FB   feedback input\nEquation 3: Vout = Vref × (1 + R1/R2)',
		`${'a'.repeat(56000)}中文针脚XYZ`,
		'b'.repeat(56000),
		'c'.repeat(56000),
	],
};
const [first, other] = await Promise.all([
	saveDatasheet(key, input),
	saveDatasheet(key, { ...input, title: '另一本', url: 'https://example.org/secret.pdf', pages: ['另一本秘密'] }),
]);
assert.equal(first.source, 'local');
assert.equal(first.sizeBytes, pdf.length);
assert.equal(first.indexedChars, input.pages.join('').length);
assert.equal(first.readablePages, 5);
assert.equal(first.pageCount, 6);
assert.equal(other.source, 'url');
assert.notEqual(first.id, other.id);
assert.equal((await listDatasheets(key)).length, 2);
assert.equal(await getDatasheetPdf(key, first.id), input.base64);
assert.equal([...store.keys()].filter(k => k.includes('.pdf.')).length, 6);
assert.equal([...store.keys()].filter(k => k.includes('.text.')).length, 3);
const id = first.id;
const ask = (request: DatasheetRequest, ai = true) => queryDatasheet(key, id, request, ai);
const overview = { tool: 'readDatasheet' } as const;
for (const otherKey of [
	{ ...key, projectId: 'B' },
	{ ...key, model: 'tps-1' },
	{ ...key, model: 'TPS-10' },
	{ ...key, supplierId: 'C124' },
	{ ...key, supplierId: undefined },
	{ projectId: 'A', model: 'P|TPS-1', supplierId: 'C123' },
]) {
	assert.deepEqual(await listDatasheets(otherKey), []);
	await assert.rejects(queryDatasheet(otherKey, id, overview, false));
	await assert.rejects(getDatasheetPdf(otherKey, id));
	await assert.rejects(saveDatasheet(otherKey, { ...input, id }));
	await assert.rejects(saveDatasheetFigure(otherKey, id, 1, '插入'));
	await assert.rejects(setDatasheetAccess(otherKey, id, true));
	await assert.rejects(deleteDatasheet(otherKey, id));
}
await assert.rejects(listDatasheets({ ...key, projectId: ' ' }));
await assert.rejects(saveDatasheet(key, { ...input, id: 'missing' }));
await assert.rejects(saveDatasheet(key, { ...input, allowAi: 'false' as any }));
await assert.rejects(saveDatasheet(key, { ...input, pages: Array.from({ length: 1501 }, () => '') }));
await assert.rejects(saveDatasheet(key, { ...input, pages: ['x'.repeat(65537)] }));
await assert.rejects(saveDatasheet(key, { ...input, base64: 'QUJDRA==' }));
await assert.rejects(saveDatasheet(key, { ...input, base64: 'A'.repeat(28 * 1024 * 1024) }));
await assert.rejects(saveDatasheet(key, { ...input, url: 'javascript:alert(1)' }));
await assert.rejects(setDatasheetAccess(key, id, 1 as any));
assert.equal((await ask(overview, false)).pages[0].page, 1);
reads.length = 0;
await assert.rejects(ask(overview), /授权/);
await assert.rejects(queryDatasheet(key, id, overview, undefined as any), /授权/);
assert.ok(reads.every(k => !k.includes('.text.') && !k.includes('.pdf.') && !k.includes('.figures.')));
const updated = await setDatasheetAccess(key, id, true);
assert.ok(updated.allowAi);
assert.ok(updated.updatedAt > first.updatedAt);
await assert.rejects(queryDatasheet(key, other.id, overview, true), /授权/);
const figure = { tool: 'readDatasheetFigure', page: 2 } as const;
assert.match((await ask(figure)).note!, /尚未读图/);
await assert.rejects(saveDatasheetFigure(key, id, 0, 'abc'));
await assert.rejects(saveDatasheetFigure(key, id, 1, 'x'.repeat(8193)));
await Promise.all([saveDatasheetFigure(key, id, 2, '典型应用：图示 R3 与 COUT 相连'), saveDatasheetFigure(key, id, 1, '封面')]);
const meta = (await listDatasheets(key)).find(e => e.id === id)!;
assert.deepEqual(meta.figurePages, [1, 2]);
meta.figurePages.length = 0;
assert.deepEqual((await ask(figure)).pages, [{ page: 2, text: '', figure: '典型应用：图示 R3 与 COUT 相连', source: 'figure' }]);
const hits = await ask({ tool: 'searchDatasheetContent', keywords: ['cOut', 'fEeDBacK', 'XYZ'] });
assert.deepEqual(hits.pages.map(p => [p.page, p.source]), [[2, 'figure'], [3, 'text'], [4, 'text']]);
assert.ok(hits.pages[2].text.includes('中文针脚XYZ'));
assert.ok(hits.pages[2].text.length < 800);
assert.deepEqual((await ask({ tool: 'searchDatasheetContent', keywords: ['无此文本'] })).pages, []);
assert.deepEqual((await ask({ tool: 'readDatasheetPages', pages: [3, 1, 3] })).pages.map(p => p.page), [3, 1]);
assert.ok((await ask({ tool: 'readDatasheetPages', pages: [4] })).truncated);
assert.equal((await ask({ tool: 'readDatasheetPages', pages: [4] }, false)).pages[0].text, input.pages[3]);
const knowledge = await ask({ tool: 'getDeviceKnowledge' });
for (const [topic, page, source] of [['典型应用', 1, 'text'], ['推荐值', 1, 'text'], ['引脚', 3, 'text'], ['公式', 3, 'text'], ['典型应用', 2, 'figure']])
	assert.ok(knowledge.knowledge?.some(e => e.page === page && e.topic === topic && e.source === source));
assert.deepEqual((await ask({ tool: 'getDeviceKnowledge', keywords: ['引脚'] })).pages.map(p => p.page), [3]);
assert.doesNotMatch(JSON.stringify([knowledge, hits, await ask(overview)]), /base64|projectId|supplierId|C123|secret.pdf|另一本秘密|%PDF|JVBERi/);
assert.ok(reads.every(k => !k.includes('.pdf.')), '资料查询不读原件');
for (const pages of [[], [-1], [0], [2.5], [7], [1, 2, 3, 4, 5, 6, 1]])
	await assert.rejects(ask({ tool: 'readDatasheetPages', pages }));
await assert.rejects(ask({ tool: 'readDatasheetFigure', page: Number.NaN }));
await assert.rejects(ask({ tool: 'searchDatasheetContent' }));
await assert.rejects(ask({ tool: 'getDatasheetPdf' } as any));

// 版本切换仅在所有数据块落盘后进行；目录写失败时不丢旧版，也不隐式变更授权。
const snapshot = new Map(store);
writesBeforeFailure = 5;
await assert.rejects(saveDatasheet(key, { ...input, id, pages: ['不同内容'] }), /更新失败/);
assert.deepEqual(store, snapshot);
await assert.rejects(setDatasheetAccess(key, id, false), /授权未改变/);
assert.deepEqual(store, snapshot);
writesBeforeFailure = 1;
const temp = await saveDatasheet(key, input);
assert.ok(temp.temporary && temp.warning?.includes('仅本次会话'));
assert.deepEqual(store, snapshot);
assert.equal(await getDatasheetPdf(key, temp.id), input.base64);
await assert.rejects(queryDatasheet(key, temp.id, overview, true));
await setDatasheetAccess(key, temp.id, true);
await saveDatasheetFigure(key, temp.id, 2, '本次会话摘要');
assert.equal((await queryDatasheet(key, temp.id, figure, true)).pages[0].figure, '本次会话摘要');
await deleteDatasheet(key, temp.id);
assert.deepEqual(store, snapshot);
writesBeforeFailure = Infinity;
const replaced = await saveDatasheet(key, { ...input, id, allowAi: true, revision: 'r2', pages: ['仅有新内容', ''] });
assert.equal(replaced.id, id);
assert.equal(replaced.revision, 'r2');
assert.equal(replaced.allowAi, true);
assert.ok(replaced.updatedAt > meta.updatedAt);
assert.deepEqual(replaced.figurePages, []);
assert.equal((await ask(overview)).pages[0].text, '仅有新内容');
assert.equal((await ask(overview, false)).pages[0].text, '仅有新内容');
const textKey = [...store.keys()].find(k => k.includes(`${id}.text.`))!;
const saved = store.get(textKey)!;
store.set(textKey, '');
await assert.rejects(ask(overview, false), /损坏/);
store.set(textKey, saved);
await deleteDatasheet(key, id);
assert.deepEqual((await listDatasheets(key)).map(e => e.id), [other.id]);
await assert.rejects(getDatasheetPdf(key, id));
await deleteDatasheet(key, other.id);
assert.equal(store.size, 0, '删除后清除所有版本和分块');

// 固定时钟，强制在同一毫秒中授权、识图、替换，旧版摘要即使在排队时仍有效也不能回填。
const originalNow = Date.now;
try {
	Date.now = () => 1700000000000;
	const initial = await saveDatasheet(key, input);
	const allowed = await setDatasheetAccess(key, initial.id, true);
	assert.ok(allowed.updatedAt > initial.updatedAt);
	const withFigure = await saveDatasheetFigure(key, initial.id, 1, '原版');
	assert.ok(withFigure.updatedAt > allowed.updatedAt);
	const replacement = saveDatasheet(key, { ...input, id: initial.id, title: '并发替换' });
	const late = saveDatasheetFigure(key, initial.id, 2, '过期摘要', { updatedAt: withFigure.updatedAt, checkProject: async () => {} });
	await assert.rejects(late, /版本/);
	const fresh = await replacement;
	assert.ok(fresh.updatedAt > withFigure.updatedAt);
	const [stored] = await listDatasheets(key);
	assert.equal(stored.updatedAt, fresh.updatedAt);
	assert.deepEqual(stored.figurePages, []);
	await deleteDatasheet(key, fresh.id);
}
finally {
	Date.now = originalNow;
}

// 容量是整个插件的，不随所选工程、型号、供应商改变；写失败回退到会话也占一个名额。
const tiny = { ...input, base64: Buffer.from('%PDF-1.7\n%%EOF').toString('base64'), pages: ['测试'] };

// 查看全部只枚举两个工程、两个器件的持久目录；手动和自动缓存都可见，会话及孤立分块不可见。
const savedKeys = [key, { ...key, model: 'TPS-2' }, { ...key, projectId: 'B' }, { ...key, projectId: 'B', model: 'TPS-2' }];
try {
	Date.now = () => 1700000000000;
	const documents = await Promise.all(savedKeys.map((owner, i) => saveDatasheet(owner, { ...tiny, autoCache: i % 2 === 1 })));
	await setDatasheetAccess(key, documents[0].id, true);
	writesBeforeFailure = 0;
	const temporary = await saveDatasheet(savedKeys[2], tiny);
	writesBeforeFailure = Infinity;
	assert.equal(temporary.temporary, true);
	store.set('powerBudget.vision', 'config-secret');
	store.set('powerBudget.datasheets.v1.%5B%22orphan%22%5D.fake.text.version.0', 'orphan-text');
	const directoryName = [...store.keys()].find(name => name.endsWith('%5D'))!;
	const directoryRaw = store.get(directoryName)!;
	const directory = JSON.parse(directoryRaw);
	directory[0].meta.privateText = 'not-metadata';
	directory[0].pdfContent = 'not-a-pdf-result';
	store.set(directoryName, JSON.stringify(directory));
	const savedSnapshot = new Map(store);
	reads.length = 0;
	const all = await listSavedDatasheets();
	assert.equal(all.length, 4);
	assert.equal(all[0].id, documents[0].id, '最近更新排在最前面');
	assert.equal(all.filter(meta => meta.cachedAt).length, 2);
	assert.deepEqual(new Set(all.map(meta => meta.projectId)), new Set(['A|P', 'B']));
	assert.deepEqual(new Set(all.map(meta => meta.model)), new Set(['TPS-1', 'TPS-2']));
	assert.deepEqual(reads, [], '列表只用目录快照，不逐键读取 PDF、正文或摘要分块');
	assert.doesNotMatch(JSON.stringify(all), /not-metadata|not-a-pdf-result|config-secret|orphan-text|temporary/);
	assert.deepEqual(store, savedSnapshot, '只读枚举不写入、不迁移');
	const reversed = [...store].reverse();
	store.clear();
	for (const [name, value] of reversed)
		store.set(name, value);
	assert.deepEqual(await listSavedDatasheets(), all, '时间相同时不依赖枚举顺序');
	const document = { ...savedKeys[2], id: documents[2].id };
	assert.equal(await getSavedDatasheetPdf(document), tiny.base64);
	assert.equal((await querySavedDatasheet(document, overview)).pages[0].text, '测试');
	for (const invalid of [
		{ ...document, projectId: key.projectId }, { ...document, model: 'TPS-2' },
		{ ...document, supplierId: undefined }, { ...document, id: temporary.id },
	]) {
		await assert.rejects(getSavedDatasheetPdf(invalid));
		await assert.rejects(querySavedDatasheet(invalid, overview));
	}
	(globalThis as any).eda.sys_Storage = { ...storage, getExtensionUserConfig: () => { throw new Error('offline'); } };
	await assert.rejects(getSavedDatasheetPdf(document), /不可用/);
	await assert.rejects(querySavedDatasheet(document, overview), /不可用/);
	for (const unavailable of [undefined, () => { throw new Error('offline'); }, () => null, () => []]) {
		(globalThis as any).eda.sys_Storage = { ...storage, getExtensionAllUserConfigs: unavailable };
		await assert.rejects(listSavedDatasheets(), /枚举不可用或资料目录损坏/);
	}
	(globalThis as any).eda.sys_Storage = storage;
	store.set(directoryName, 'broken');
	await assert.rejects(listSavedDatasheets(), /目录损坏/);
	store.set(directoryName, directoryRaw);
	const wrongOwner = JSON.parse(directoryRaw);
	wrongOwner[0].meta.projectId = 'not-the-owner';
	store.set(directoryName, JSON.stringify(wrongOwner));
	await assert.rejects(listSavedDatasheets(), /目录损坏/);
	await assert.rejects(getSavedDatasheetPdf({ ...key, id: documents[0].id }), /标识不匹配/);
	store.set(directoryName, directoryRaw);
	await deleteDatasheet(savedKeys[2], temporary.id);
}
finally {
	Date.now = originalNow;
	writesBeforeFailure = Infinity;
	(globalThis as any).eda.sys_Storage = storage;
	store.clear();
}
assert.deepEqual(await listSavedDatasheets(), []);

const keys = Array.from({ length: 36 }, (_, i) => ({ projectId: `project.${i % 6}`, model: `TPS.${Math.floor(i / 6)}-%5D`, supplierId: `C${i}` }));
const permanent = await Promise.all(keys.slice(0, 34).map(k => saveDatasheet(k, tiny)));
assert.ok(permanent.every(entry => !entry.temporary));
store.set('powerBudget.datasheets.v1.%5B%22orphan%22%5D.fake.pdf.version.0', '不计孤立分块');
store.set('powerBudget.otherFeature', JSON.stringify(new Array(100).fill({})));
writesBeforeFailure = 0;
const thirtyFifth = await saveDatasheet(keys[34], tiny);
assert.equal(thirtyFifth.temporary, true);
writesBeforeFailure = Infinity;
const mixedSnapshot = new Map(store);
const limit = /最多保存 35 本手册.*手动删除/;
await assert.rejects(saveDatasheet(keys[35], tiny), limit);
assert.deepEqual(store, mixedSnapshot, '满额不写入或驱逐任何旧手册');
await deleteDatasheet(keys[34], thirtyFifth.id);
const concurrent = await Promise.allSettled(keys.slice(34).map(k => saveDatasheet(k, tiny)));
assert.equal(concurrent[0].status, 'fulfilled');
assert.equal(concurrent[1].status, 'rejected');
if (concurrent[1].status === 'rejected')
	assert.match(String(concurrent[1].reason), limit);
assert.equal((await listDatasheets(keys[35])).length, 0);
await setDatasheetAccess(keys[0], permanent[0].id, true);
await saveDatasheet(keys[0], { ...tiny, id: permanent[0].id });
await saveDatasheetFigure(keys[0], permanent[0].id, 1, '满额时可继续读图');
await deleteDatasheet(keys[0], permanent[0].id);
assert.equal((await saveDatasheet(keys[35], tiny)).temporary, undefined, '手动删除持久手册后可重新新增');
store.clear();

// 模拟旧版本在同一器件下已经保存 37 本，不迁移或驱逐；必须手动降到 34 本才能新增。
const seed = await saveDatasheet(key, tiny);
const legacyKey = [...store.keys()].find(k => k.endsWith('%5D'))!;
const initialChunkKeys = [...store.keys()].filter(k => k.startsWith(`${legacyKey}.${seed.id}.`));
const legacy = JSON.parse(store.get(legacyKey)!);
for (let i = 1; i <= 36; i++) {
	const legacyId = `legacy-${i}`;
	legacy.push({ ...legacy[0], meta: { ...legacy[0].meta, id: legacyId } });
	for (const k of initialChunkKeys)
		store.set(k.replace(`${legacyKey}.${seed.id}.`, `${legacyKey}.${legacyId}.`), store.get(k)!);
}
store.set(legacyKey, JSON.stringify(legacy));
const legacySnapshot = new Map(store);
assert.equal((await listDatasheets(key)).length, 37);
assert.equal(await getDatasheetPdf(key, 'legacy-36'), tiny.base64);
await assert.rejects(saveDatasheet(keys[35], tiny), limit);
assert.deepEqual(store, legacySnapshot);
await setDatasheetAccess(key, 'legacy-36', true);
await deleteDatasheet(key, 'legacy-1');
await deleteDatasheet(key, 'legacy-2');
await assert.rejects(saveDatasheet(keys[35], tiny), limit);
await deleteDatasheet(key, 'legacy-3');
assert.equal((await saveDatasheet(keys[35], tiny)).temporary, undefined);
assert.equal((await listDatasheets(key)).length, 34);

// 无法枚举时不推定没有别的工程资料；仍保留旧宿主的准确目录读、改、删操作。
const unchecked = /无法核对插件的手册总数/;
(globalThis as any).eda.sys_Storage = { ...storage, getExtensionAllUserConfigs: undefined };
await assert.rejects(saveDatasheet(keys[0], tiny), unchecked);
assert.equal((await listDatasheets(key)).length, 34);
await setDatasheetAccess(key, seed.id, true);
await deleteDatasheet(key, 'legacy-4');
(globalThis as any).eda.sys_Storage = { ...storage, getExtensionAllUserConfigs: () => { throw new Error('offline'); } };
const inaccessibleSnapshot = new Map(store);
await assert.rejects(saveDatasheet(keys[0], tiny), unchecked);
assert.deepEqual(store, inaccessibleSnapshot);
(globalThis as any).eda.sys_Storage = { ...storage, getExtensionUserConfig: () => undefined };
await assert.rejects(saveDatasheet(key, tiny), unchecked);
assert.deepEqual(store, inaccessibleSnapshot, '单键读取与全量配置冲突时，不以空目录覆盖旧手册');
(globalThis as any).eda.sys_Storage = storage;
const legacyRaw = store.get(legacyKey)!;
store.set(legacyKey, '目录损坏');
await assert.rejects(saveDatasheet(keys[0], tiny), unchecked);
assert.equal(store.get(legacyKey), '目录损坏');
store.set(legacyKey, legacyRaw);

// 只有显式开启自动缓存的新条目可以淘汰；容量满时保护旧版和人工导入，即使它们更早。
store.clear();
const automatic = { ...tiny, autoCache: true };
const manualDocs = await Promise.all(keys.slice(0, 35).map(k => saveDatasheet(k, tiny)));
const manualSnapshot = new Map(store);
await assert.rejects(saveDatasheet(keys[35], automatic), limit);
assert.deepEqual(store, manualSnapshot);
assert.ok(manualDocs.every(meta => meta.cachedAt === undefined));
store.clear();

// 模拟同一毫秒批量导入 35 份自动缓存，最旧持久化缓存（含另一个工程）在成功导入后淘汰；授权与读图不会改变 FIFO。
try {
	Date.now = () => 1700000000000;
	const cached = await Promise.all(keys.slice(0, 35).map(k => saveDatasheet(k, automatic)));
	assert.ok(cached.every((meta, i) => meta.cachedAt && (!i || meta.cachedAt > cached[i - 1].cachedAt!)));
	const oldest = cached[0];
	await setDatasheetAccess(keys[0], oldest.id, true);
	const refreshed = await saveDatasheetFigure(keys[0], oldest.id, 1, '不延长缓存寿命');
	assert.equal(refreshed.cachedAt, oldest.cachedAt);
	const fullSnapshot = new Map(store);
	await assert.rejects(saveDatasheet(keys[35], { ...automatic, base64: 'QUJDRA==' }), /PDF/);
	assert.deepEqual(store, fullSnapshot);
	await assert.rejects(saveDatasheet(keys[35], automatic, async () => { throw new Error('工程已切换'); }), /工程已切换/);
	assert.deepEqual(store, fullSnapshot, '排到队首后核对失败时不写入或淘汰');

	const oldChunk = [...store.keys()].find(k => k.includes(`${oldest.id}.pdf.`))!;
	blockedDirectory = oldChunk.slice(0, oldChunk.indexOf(`.${oldest.id}.pdf.`));
	await assert.rejects(saveDatasheet(keys[35], automatic), /本次未保存新手册/);
	assert.deepEqual(store, fullSnapshot, '跨目录淘汰失败时恢复新目录及分块');
	await assert.rejects(saveDatasheet(keys[3], automatic), /本次未保存新手册/);
	assert.deepEqual(store, fullSnapshot, '目标目录已有手册时也恢复原目录');
	writesBeforeFailure = 1;
	await assert.rejects(saveDatasheet(keys[35], automatic), /本次未保存新手册/);
	assert.deepEqual(store, fullSnapshot, '落盘失败且无法安全淘汰旧资料时不新增会话缓存');
	assert.equal((await listDatasheets(keys[35])).length, 0);
	writesBeforeFailure = Infinity;
	blockedDirectory = undefined;

	const imported = await saveDatasheet(keys[35], automatic);
	assert.deepEqual(imported.evicted, { ...keys[0], id: oldest.id, title: oldest.title });
	assert.deepEqual(await listDatasheets(keys[0]), []);
	assert.equal((await listDatasheets(keys[35]))[0].evicted, undefined, '淘汰状态不是持久化元数据');
	assert.ok(![...store.keys()].some(k => k.includes(`.${oldest.id}.`)));

	// 同一目录用一次目录切换完成新增和淘汰；人工替换自动缓存后不再自动淘汰。
	const fromSameDirectory = await saveDatasheet(keys[1], automatic);
	assert.equal(fromSameDirectory.evicted?.id, cached[1].id);
	assert.deepEqual((await listDatasheets(keys[1])).map(meta => meta.id), [fromSameDirectory.id]);
	const pinned = await saveDatasheet(keys[2], { ...automatic, id: cached[2].id });
	assert.equal(pinned.cachedAt, undefined);
	assert.equal((await saveDatasheet(keys[35], automatic)).evicted?.id, cached[3].id);
	assert.equal((await listDatasheets(keys[2]))[0].id, pinned.id);
}
finally {
	Date.now = originalNow;
	writesBeforeFailure = Infinity;
	blockedDirectory = undefined;
}
store.clear();

// 会话缓存与持久缓存共用顺序和容量；成功的会话缓存回退可替换更早的会话缓存。
writesBeforeFailure = 0;
const temporaryOldest = await saveDatasheet(keys[0], automatic);
assert.equal(temporaryOldest.temporary, true);
writesBeforeFailure = Infinity;
await Promise.all(keys.slice(1, 35).map(k => saveDatasheet(k, automatic)));
const temporarySnapshot = new Map(store);
writesBeforeFailure = 1;
const temporaryReplacement = await saveDatasheet(keys[35], automatic);
assert.equal(temporaryReplacement.temporary, true);
assert.equal(temporaryReplacement.evicted?.id, temporaryOldest.id);
assert.deepEqual(store, temporarySnapshot);
assert.deepEqual(await listDatasheets(keys[0]), []);
assert.equal(await getDatasheetPdf(keys[35], temporaryReplacement.id), tiny.base64);
await deleteDatasheet(keys[35], temporaryReplacement.id);
writesBeforeFailure = Infinity;

// 回退仍是成功导入：先确认会话缓存可容纳，再淘汰最早的持久化文档。
await saveDatasheet(keys[0], automatic);
const persistedOldest = (await listDatasheets(keys[1]))[0];
writesBeforeFailure = 0;
const fellBack = await saveDatasheet(keys[35], automatic);
assert.equal(fellBack.temporary, true);
assert.equal(fellBack.evicted?.id, persistedOldest.id);
assert.deepEqual(await listDatasheets(keys[1]), []);
assert.ok(![...store.keys()].some(k => k.includes(`.${persistedOldest.id}.`)));
await deleteDatasheet(keys[35], fellBack.id);
writesBeforeFailure = Infinity;

// 缓存标记损坏时，拒绝猜测该淘汰谁。
const cacheDir = [...store.keys()].find(k => k.endsWith('%5D'))!;
const cacheRaw = store.get(cacheDir)!;
const corruptCache = JSON.parse(cacheRaw);
corruptCache[0].meta.cachedAt = 'not an ISO date';
store.set(cacheDir, JSON.stringify(corruptCache));
const corruptSnapshot = new Map(store);
await assert.rejects(saveDatasheet(keys[35], automatic), unchecked);
assert.deepEqual(store, corruptSnapshot);

delete (globalThis as any).eda;
await assert.rejects(saveDatasheet(key, tiny), unchecked);
console.log('datasheets-selftest OK: exact scope, AI consent, isolated evidence, chunk lifecycle, rollback, shared 35-document capacity, legacy preservation, safe storage fallback, global auto-cache FIFO');
