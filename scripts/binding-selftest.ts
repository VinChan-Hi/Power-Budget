import { captureSelection, focusCircuit, getContext, validateCircuitBindings } from '../src/flow/engine';

const projectId = 'project-a';
const project = {
	uuid: projectId,
	friendlyName: '板级绑定测试工程',
	data: [
		{
			itemType: 'Board',
			name: 'A板',
			schematic: {
				uuid: 'sch-a',
				name: 'SchematicA',
				parentBoardName: 'A板',
				page: [{ uuid: 'page-a', name: 'P1' }],
			},
		},
		{
			itemType: 'Board',
			name: 'B板',
			schematic: {
				uuid: 'sch-b',
				name: 'SchematicB',
				parentBoardName: 'B板',
				page: [{ uuid: 'page-b', name: 'P1' }],
			},
		},
		{
			itemType: 'Schematic',
			name: 'Standalone',
			uuid: 'sch-s',
			page: [{ uuid: 'page-s', name: 'P1' }],
		},
	],
};

const pageComponents: Record<string, Record<string, string>> = {
	'SchematicA|P1': { U1: 'prim-a1', R1: 'prim-a2', R2: 'prim-a3' },
	'SchematicB|P1': { U1: 'prim-b1', R1: 'prim-b2' },
	'Standalone|P1': { U1: 'prim-s1' },
};
const opened: string[] = [];
let activeDocumentUuid = 'page-a';
const selectedPrimitiveIds = ['prim-a1', 'prim-a2'];
const selectedDesignators = ['U1', 'R1'];

(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: async () => project },
	dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 1, uuid: activeDocumentUuid }) },
	dmt_EditorControl: {
		openDocument: async (uuid: string) => {
			opened.push(uuid);
			return `tab-${uuid}`;
		},
		waitForDocumentReady: async () => true,
		zoomToRegion: async () => true,
		zoomToSelectedPrimitives: async () => true,
	},
	sch_SelectControl: {
		getAllSelectedPrimitives_PrimitiveId: async () => selectedPrimitiveIds,
		getAllSelectedPrimitives: async () => selectedDesignators.map(designator => ({
			getState_Designator: () => designator,
		})),
		clearSelected: async () => true,
		doSelectPrimitives: async (ids: string[]) => ids.every(id => Object.values(pageComponents[Object.keys(pageComponents)[0]]).includes(id) || id.startsWith('prim-')),
	},
	sch_PrimitiveRectangle: { getAll: async () => [] },
	sch_SourcePrimitiveComponent: {
		get: async (options: any) => {
			const primitiveId = pageComponents[`${options.schematicName}|${options.pageName}`]?.[options.designator];
			return primitiveId
				? { ok: true, value: { primitiveId, designator: options.designator } }
				: { ok: false, error: { code: 'PRIMITIVE_NOT_FOUND', message: `missing ${options.designator}` } };
		},
	},
};

function assert(condition: unknown, message: string): asserts condition {
	if (!condition)
		throw new Error(message);
}

(async () => {
	const context = await getContext();
	assert(context.boardName === 'A板' && context.schematicUuid === 'sch-a' && context.pageUuid === 'page-a', 'context should carry the active board');

	const selection = await captureSelection();
	assert(selection.projectId === projectId && selection.boardName === 'A板', 'captured selection should carry project and board identity');
	assert(selection.schematicUuid === 'sch-a' && selection.pageUuid === 'page-a', 'captured selection should keep schematic/page UUIDs');

	const scopeA = { projectId, boardName: 'A板' };
	const scopeB = { projectId, boardName: 'B板' };
	const okCircuit = {
		pageUuid: 'page-a',
		schematicUuid: 'sch-a',
		schematicName: 'SchematicA',
		pageName: 'P1',
		designators: ['U1', 'R1'],
		primitiveIds: ['prim-a1', 'prim-a2'],
	};
	const partialCircuit = { ...okCircuit, designators: ['U1', 'R9'], primitiveIds: ['prim-a1', 'missing'] };
	const missingCircuit = { ...okCircuit, designators: ['U9'], primitiveIds: ['missing'] };
	const foreignCircuit = {
		pageUuid: 'page-b',
		schematicUuid: 'sch-b',
		schematicName: 'SchematicB',
		pageName: 'P1',
		designators: ['U1', 'R1'],
		primitiveIds: ['prim-b1', 'prim-b2'],
	};
	const staleSchematicCircuit = {
		pageUuid: 'page-old',
		schematicUuid: 'sch-old',
		schematicName: 'SchematicB',
		pageName: 'P1',
		designators: ['U1'],
		primitiveIds: ['prim-b1'],
	};
	const legacyNameOnlyCircuit = {
		schematicName: 'SchematicA',
		pageName: 'P1',
		designators: ['U1', 'R1'],
		primitiveIds: ['prim-a1', 'prim-a2'],
	};

	const refs = [
		{ nodeId: 'ok', circuit: okCircuit },
		{ nodeId: 'partial', circuit: partialCircuit },
		{ nodeId: 'missing', circuit: missingCircuit },
		{ nodeId: 'foreign', circuit: foreignCircuit },
	];
	const checked = await validateCircuitBindings(refs, scopeA);
	const byId = new Map(checked.results.map(result => [result.nodeId, result]));
	assert(byId.get('ok')?.status === 'ok' && byId.get('ok')?.matchedDesignators === 2, 'complete binding should validate as ok');
	assert(byId.get('partial')?.status === 'changed' && byId.get('partial')?.missingDesignators?.includes('R9'), 'partially missing components should be changed');
	assert(byId.get('missing')?.status === 'missing', 'fully missing components should be missing');
	assert(byId.get('foreign')?.status === 'foreign' && byId.get('foreign')?.boardName === 'B板', 'other-board binding should be foreign in the current board scope');

	const missingPage = await validateCircuitBindings([{ nodeId: 'stale', circuit: staleSchematicCircuit }], scopeA);
	assert(missingPage.results[0]?.status === 'missing', 'deleted schematic must not fall back to a same-named schematic on another board');

	const unscoped = await validateCircuitBindings([{ nodeId: 'legacy', circuit: legacyNameOnlyCircuit }]);
	assert(unscoped.results[0]?.status === 'ok' && unscoped.results[0]?.boardName === 'A板', 'legacy name-only binding should resolve within its board for migration');

	const wrongProject = await validateCircuitBindings([{ nodeId: 'ok', circuit: okCircuit }], { projectId: 'other-project', boardName: 'A板' });
	assert(wrongProject.projectMismatch === true, 'project mismatch should be reported');

	opened.length = 0;
	let staleRejected = false;
	try {
		await focusCircuit(['prim-b1'], {
			pageUuid: 'page-old',
			schematicUuid: 'sch-old',
			schematicName: 'SchematicB',
			pageName: 'P1',
			scope: scopeA,
		});
	}
	catch {
		staleRejected = true;
	}
	assert(staleRejected && opened.length === 0, 'focusing a deleted schematic must fail without opening another board');

	let crossBoardRejected = false;
	try {
		await focusCircuit(['prim-b1'], { ...foreignCircuit, scope: scopeA });
	}
	catch {
		crossBoardRejected = true;
	}
	assert(crossBoardRejected && opened.length === 0, 'focus must reject a cross-board page reference');

	const focusedLegacy = await focusCircuit(['prim-a1'], {
		schematicName: 'SchematicA',
		pageName: 'P1',
		scope: scopeA,
	});
	assert(focusedLegacy === true && opened[opened.length - 1] === 'page-a', 'legacy name-only binding should resolve inside its allowed board');

	let crossBoardLegacyRejected = false;
	try {
		await focusCircuit(['prim-a1'], { schematicName: 'SchematicA', pageName: 'P1', scope: scopeB });
	}
	catch {
		crossBoardLegacyRejected = true;
	}
	assert(crossBoardLegacyRejected, 'legacy name-only fallback must not cross the board boundary');

	const focusedB = await focusCircuit(['prim-b1'], { ...foreignCircuit, scope: scopeB });
	assert(focusedB === true && opened[opened.length - 1] === 'page-b', 'focus should open a page inside the bound board');

	console.log('binding selftest ok');
})().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
