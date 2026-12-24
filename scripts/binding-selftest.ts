import { captureSelection, flowchartSchematicState, focusCircuit, getContext, openFlowchartBoardSchematic, validateCircuitBindings } from '../src/flow/engine';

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
				page: [{ uuid: 'page-a', name: 'P1' }, { uuid: 'page-a2', name: 'P2' }],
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
			activeDocumentUuid = uuid;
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

	// AI 读取原理图前：当前在另一块板的原理图时，应打开流程图绑定板子的页面。
	activeDocumentUuid = 'page-b';
	opened.length = 0;
	const switchedToBound = await openFlowchartBoardSchematic({
		scope: scopeA,
		refs: [{ nodeId: 'a', circuit: okCircuit }, { nodeId: 'a2', circuit: { ...okCircuit, pageUuid: 'page-a2', pageName: 'P2' } }],
	});
	assert(switchedToBound.opened && switchedToBound.switched && switchedToBound.context?.boardName === 'A板'
		&& switchedToBound.target?.pageUuid === 'page-a' && opened[opened.length - 1] === 'page-a',
		'opening AI context should switch from another board to the flowchart bound board/page');

	// 同一板子内当前页没有节点电路绑定时，切到节点绑定的目标页。
	activeDocumentUuid = 'page-a';
	opened.length = 0;
	const switchedWithinBoundBoard = await openFlowchartBoardSchematic({
		scope: scopeA,
		refs: [{ nodeId: 'a2', circuit: { ...okCircuit, pageUuid: 'page-a2', pageName: 'P2' } }],
	});
	assert(switchedWithinBoundBoard.opened && switchedWithinBoundBoard.switched
		&& switchedWithinBoundBoard.target?.pageUuid === 'page-a2' && opened[opened.length - 1] === 'page-a2',
		'switch to the node-bound page when the current page is in the bound board but has no bound nodes');

	// 当前页已在绑定板子且有节点绑定：保留当前页，不重复打开。
	activeDocumentUuid = 'page-a2';
	opened.length = 0;
	const keptCurrentBoundPage = await openFlowchartBoardSchematic({
		scope: scopeA,
		refs: [{ nodeId: 'a2', circuit: { ...okCircuit, pageUuid: 'page-a2', pageName: 'P2' } }],
	});
	assert(keptCurrentBoundPage.opened && !keptCurrentBoundPage.switched
		&& keptCurrentBoundPage.context?.pageUuid === 'page-a2' && opened.length === 0,
		'keep the current page when it already belongs to the bound board and has bound nodes');

	// 没有节点电路绑定信息：从另一块板切到绑定板子的第一个可用页。
	activeDocumentUuid = 'page-b';
	opened.length = 0;
	const fallbackBoundPage = await openFlowchartBoardSchematic({ scope: scopeA, refs: [] });
	assert(fallbackBoundPage.opened && fallbackBoundPage.switched && fallbackBoundPage.target?.pageUuid === 'page-a'
		&& opened[opened.length - 1] === 'page-a', 'fallback to the first page of the bound board when no node page is known');

	// AI 回复记录的目标页优先：即使当前页已有节点绑定，也切回该回复对应的页。
	activeDocumentUuid = 'page-a';
	opened.length = 0;
	const explicitReplyTarget = await openFlowchartBoardSchematic({
		scope: scopeA,
		refs: [{ nodeId: 'a', circuit: okCircuit }],
		targetPageUuid: 'page-a2',
	});
	assert(explicitReplyTarget.opened && explicitReplyTarget.switched && explicitReplyTarget.target?.pageUuid === 'page-a2'
		&& opened[opened.length - 1] === 'page-a2', 'explicit reply target page must take priority over current/auto target');

	opened.length = 0;
	const outOfScopeTarget = await openFlowchartBoardSchematic({ scope: scopeA, targetPageUuid: 'page-b', refs: [] });
	assert(!outOfScopeTarget.opened && !outOfScopeTarget.switched && opened.length === 0 && Boolean(outOfScopeTarget.reason),
		'an explicit target outside the bound board scope must not open another board');

	// 独立原理图绑定（无 boardName）也可以按 schematicUuid 切换。
	activeDocumentUuid = 'page-b';
	opened.length = 0;
	const standalone = await openFlowchartBoardSchematic({ scope: { projectId, schematicUuid: 'sch-s' }, refs: [] });
	assert(standalone.opened && standalone.switched && standalone.target?.pageUuid === 'page-s'
		&& opened[opened.length - 1] === 'page-s', 'switch to an independent schematic binding by schematicUuid');

	opened.length = 0;
	const mismatchedProjectScope = await openFlowchartBoardSchematic({ scope: { projectId: 'other-project', boardName: 'A板' }, refs: [] });
	assert(!mismatchedProjectScope.opened && !mismatchedProjectScope.switched && opened.length === 0 && Boolean(mismatchedProjectScope.reason),
		'project mismatch must not switch schematics');
	const missingBoard = await openFlowchartBoardSchematic({ scope: { projectId, boardName: '不存在的板' }, refs: [] });
	assert(!missingBoard.opened && opened.length === 0 && Boolean(missingBoard.reason),
		'missing bound board must report a reason without opening another page');

	// PCB 上 getContext 会回退到 A/P1，但实际并未激活该页。状态查询不可切页。
	const host = (globalThis as any).eda;
	activeDocumentUuid = 'pcb';
	host.dmt_SelectControl.getCurrentDocumentInfo = async () => activeDocumentUuid
		? { uuid: activeDocumentUuid, documentType: activeDocumentUuid === 'pcb' ? 3 : 1, parentProjectUuid: projectId }
		: undefined;
	assert((await getContext()).pageUuid === 'page-a', 'fixture must exercise fallback');
	const onPcb = await flowchartSchematicState({ scope: scopeA });
	assert(!onPcb.opened && onPcb.target?.pageUuid === 'page-a' && !opened.length, 'PCB must offer locate without switching');
	assert((await openFlowchartBoardSchematic({ scope: scopeA })).switched && opened.at(-1) === 'page-a', 'locate from PCB');
	const locate = { scope: scopeA, refs: [okCircuit, { schematicName: 'SchematicA', pageName: 'P2' }, { pageUuid: 'page-a2' }] };
	assert((await flowchartSchematicState(locate)).opened, 'keep any active bound page');
	activeDocumentUuid = '';
	host.dmt_Schematic = { getCurrentSchematicPageInfo: () => ({ uuid: 'page-a2' }) };
	const absent = await flowchartSchematicState(locate);
	assert(!absent.opened && absent.target?.pageUuid === 'page-a2', 'ignore stale schematic info, prefer most bound page');
	assert(!(await flowchartSchematicState({ scope: { ...scopeA, projectId: 'other' } })).target, 'do not offer a cross-project jump');
	host.dmt_EditorControl.openDocument = async () => 'existing-tab';
	const failed = await openFlowchartBoardSchematic(locate);
	assert(!failed.opened && !!failed.reason, 'an inactive tab must not be reported as opened');
	host.dmt_EditorControl.activateDocument = async (tab: string) => {
		assert(tab === 'existing-tab', 'activate by tab id');
		activeDocumentUuid = 'page-a2';
		return true;
	};
	const activated = await openFlowchartBoardSchematic(locate);
	assert(activated.opened && activated.context?.pageUuid === 'page-a2', 'activate a background schematic tab');

	console.log('binding selftest ok');
})().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
