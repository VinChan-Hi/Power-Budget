import { applySchematicOperations } from '../src/flow/engine';

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

const added: any[] = [];
let counter = 0;
(globalThis as any).eda = {
	sch_SourcePrimitiveComponent: {
		add: async (options: any) => {
			added.push(JSON.parse(JSON.stringify(options)));
			counter++;
			return { ok: true, value: { primitiveId: `prim-new-${counter}`, designator: options.designator || `U${counter}` } };
		},
	},
	sch_SourceDocument: { waitForPersistReady: async () => true },
	sch_Document: { waitForAllDocsConsistent: async () => true },
};

const context = { projectId: 'p1', projectName: '测试工程', schematicUuid: 'sch1', schematicName: 'S1', pageUuid: 'page1', pageName: 'P1' };
const result = await applySchematicOperations([
	{
		op: 'addComponent',
		nodeId: 'mcu',
		name: 'STM32G431CBT6',
		libraryUuid: 'lib-mcu',
		designator: 'U1',
		x: 300,
		y: 620,
		properties: { Value: 'STM32G431CBT6' },
	},
	{
		op: 'addComponent',
		name: 'ME3121AM6G',
		libraryUuid: 'lib-me',
		designator: 'U2',
		x: 700,
		y: 450,
	},
	{
		op: 'addComponent',
		name: 'EXTRA',
		libraryUuid: 'lib-extra',
		designator: 'U3',
		x: 800,
		y: 500,
		properties: { PowerBudgetNodeId: 'ldo33', Value: 'EXTRA' },
	},
], context);

assert(result.ok && result.applied === 3 && result.failed === 0, 'three addComponent operations should apply');
const component1 = result.results[0]?.component;
assert(component1?.nodeId === 'mcu' && component1.designator === 'U1' && component1.primitiveId === 'prim-new-1'
	&& component1.name === 'STM32G431CBT6' && component1.libraryUuid === 'lib-mcu',
	'addComponent result should expose bound nodeId, designator and primitiveId');
assert(added[0]?.properties?.PowerBudgetNodeId === 'mcu' && added[0]?.properties?.Value === 'STM32G431CBT6',
	'addComponent with nodeId should write the reserved PowerBudgetNodeId property while keeping user properties');
const component2 = result.results[1]?.component;
assert(component2 && !('nodeId' in component2) && component2.designator === 'U2' && component2.primitiveId === 'prim-new-2',
	'addComponent without nodeId should not claim a flowchart node');
assert(!added[1]?.properties, 'addComponent without properties/nodeId should not add empty properties');
const component3 = result.results[2]?.component;
assert(component3?.nodeId === 'ldo33' && component3.primitiveId === 'prim-new-3'
	&& added[2]?.properties?.PowerBudgetNodeId === 'ldo33',
	'addComponent should derive nodeId from PowerBudgetNodeId property when nodeId is absent');

console.log('schematic action selftest ok');
