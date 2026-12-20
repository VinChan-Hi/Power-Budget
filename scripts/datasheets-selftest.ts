import type { DatasheetInput, DatasheetKey, DatasheetRequest } from '../src/flow/datasheets';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
	deleteDatasheet,
	getDatasheetPdf,
	listDatasheets,
	queryDatasheet,
	saveDatasheet,
	saveDatasheetFigure,
	setDatasheetAccess,
} from '../src/flow/datasheets';

// 没有真实 EDA、网络或文件依赖。构造 PDF 头及足以跨块的载荷；实际解析由 PDF.js 的自测覆盖。
const store = new Map<string, string>();
const reads: string[] = [];
let writesBeforeFailure = Infinity;
const storage = {
	getExtensionUserConfig(key: string) {
		reads.push(key);
		return store.get(key);
	},
	async setExtensionUserConfig(key: string, value: string) {
		if (writesBeforeFailure-- <= 0)
			return false;
		store.set(key, value);
		return true;
	},
	async deleteExtensionUserConfig(key: string) {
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
assert.equal(replaced.allowAi, false);
assert.ok(replaced.updatedAt > meta.updatedAt);
assert.deepEqual(replaced.figurePages, []);
await assert.rejects(ask(overview), /授权/);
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
delete (globalThis as any).eda;
const unavailable = await saveDatasheet(key, input);
assert.ok(unavailable.temporary);
assert.equal((await listDatasheets(key))[0].id, unavailable.id);
await deleteDatasheet(key, unavailable.id);
console.log('datasheets-selftest OK: exact scope, AI consent, isolated evidence, chunk lifecycle, rollback, session fallback');
