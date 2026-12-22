import assert from 'node:assert/strict';
import { renameSchematicNets } from '../src/flow/net-rename';
import { applySchematicOperations } from '../src/flow/engine';

const ctx = { projectId: 'pr', projectName: 'test', schematicUuid: 's', schematicName: 'S', pageUuid: 'pg', pageName: 'P1', boardName: 'B' };
const from = 'PB_PWR_AUX_BUCK_472A4C8D';
const to = 'BUCK';
const groups = [{ from, to }];
const snapshot = Array.from({ length: 13 }, (_, i) => ({ primitiveId: `w${i}`, net: from,
	line: i === 12 ? [[0, 0], [0, 1], [1, 1], [1, 3], [4, 3], [4, 6], [7, 9]] : [[i, 0], [i, 4]] }));
let active = 'pg';
let data = structuredClone(snapshot);
let calls = 0;
let remove = 0;
let propagate = false;
let failing = false;
let drcs = 0;
let stale = false;
const eda = {
	dmt_Schematic: { getCurrentSchematicInfo: () => ({ uuid: 's', parentProjectUuid: 'pr', parentBoardName: 'B' }), getCurrentSchematicPageInfo: () => ({ uuid: active }) },
	sch_Document: { waitForAllDocsConsistent: () => ({ ok: true }) },
	sch_PrimitiveComponent: { getAll: (kind: string) => kind === 'part' ? [{ getState_Designator: () => 'U1' }] : [] },
	sch_PrimitiveWire: {
		getAll: () => data.map(w => ({ getState_PrimitiveId: () => w.primitiveId, getState_Line: () => w.line, getState_Net: () => w.net })),
		modify: (id: string, options: { net: string }) => {
			assert.deepEqual(Object.keys(options), ['net']);
			calls++;
			if (failing && id === 'w12' && options.net === to)
				throw new Error('host failure');
			for (const wire of data.filter(w => propagate || w.primitiveId === id))
				wire.net = options.net;
		},
	},
	sch_SourcePrimitiveWire: { remove: () => { remove++; } },
	sch_Netlist: { getNetlist: () => JSON.stringify({ projectId: 'pr', components: [{ designator: 'U1', pins: [{ number: 1, net: stale ? from : data[0].net }] }] }) },
	sch_Drc: { check: () => { drcs++; return []; } },
};
(globalThis as any).eda = eda;
const run = () => renameSchematicNets(ctx, groups, snapshot);
const result = await run();
assert.deepEqual(result.applied, groups);
assert.equal(calls, 13);
assert.equal(drcs, 1);
assert.match(result.summary, /DRC：0/);
assert.deepEqual(data.map(w => w.line), snapshot.map(w => w.line));
data = structuredClone(snapshot);
propagate = true;
assert.equal((await run()).changed, 13);
assert.equal(calls, 14, 'automatic network propagation must not be replayed');
data = structuredClone(snapshot);
propagate = false;
failing = true;
const failed = await run();
assert.deepEqual(failed.applied, []);
assert.deepEqual(data, snapshot);
assert.match(failed.warnings.join(), /恢复原名/);
failing = false;
stale = true;
assert.equal((await run()).changed, 0);
assert.deepEqual(data, snapshot);
stale = false;
const count = calls;
data[1].net = to;
await assert.rejects(renameSchematicNets(ctx, groups, data), /已存在/);
await assert.rejects(run(), /已变化/);
active = 'other';
await assert.rejects(run(), /图页/);
assert.equal(calls, count);
await assert.rejects(applySchematicOperations([{ op: 'removeWire', primitiveId: 'w0' }, ...snapshot.map(w => ({ op: 'addWire', line: w.line, net: to }))], ctx), /第 14 项导线第 6 段/);
assert.equal(remove, 0);
console.log('In-place net rename: 13 wires, propagated updates, rollback, stale netlist, page switch and legacy delete guard passed');
