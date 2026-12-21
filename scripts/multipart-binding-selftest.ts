import assert from 'node:assert/strict';
import { validateCircuitBindings } from '../src/flow/engine';

const entries = new Map([
	['id-a', { primitiveId: 'id-a', designator: 'U7', subPartName: 'OPA2320AID.1' }],
	['id-b', { primitiveId: 'id-b', designator: 'U7', subPartName: 'OPA2320AID.2' }],
]);
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'proj', name: 'Example', data: [{ itemType: 'Schematic', uuid: 's', name: 'Schematic2_1', page: [{ uuid: 'p', name: 'P1' }] }] }) },
	sch_SourcePrimitiveComponent: { get: ({ primitiveId, designator }: any) => {
		if (designator === 'U7')
			return { ok: false, error: { code: 'DUPLICATE_DESIGNATOR' } };
		return entries.has(primitiveId) ? { ok: true, value: entries.get(primitiveId) } : { ok: false, error: { code: 'PRIMITIVE_NOT_FOUND' } };
	} },
};
const circuit = { projectId: 'proj', pageUuid: 'p', schematicUuid: 's', designators: ['U7', 'U7'], primitiveIds: ['wire-1', 'id-a', 'id-b'], moduleParts: [...entries.values()] };
const check = async (data: object) => (await validateCircuitBindings([{ nodeId: 'cvcc', circuit: data }])).results[0];
assert.equal((await check(circuit)).status, 'ok');
assert.equal((await check({ ...circuit, moduleParts: undefined })).matchedDesignators, 2);
assert.equal((await check({ ...circuit, moduleParts: undefined, primitiveIds: [] })).status, 'changed');
entries.delete('id-b');
assert.equal((await check(circuit)).status, 'changed');
assert.equal((await check(circuit)).matchedDesignators, 1);
entries.delete('id-a');
assert.equal((await check(circuit)).status, 'missing');
console.log('Multipart binding: same designator, two live primitives, partial removal and true missing passed');
