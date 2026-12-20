import type { FlowBinding, FlowCircuitBinding, FlowCoreImport, FlowGraph, FlowModulePart, FlowNode, SchematicContext } from './types';
import { coreSeedsFromNode, getProjectSchematicEntries } from './engine';
import { PROP } from './types';

export interface BindingCandidate {
	primitiveId: string;
	designator: string;
	name: string;
	supplierId: string;
	projectId: string;
	schematicUuid: string;
	pageUuid: string;
	/** 仅用于检查预览是否仍有效，不作为器件或绑定数据来源。 */
	fingerprint: string;
}

export interface BindingReconciliation {
	candidates: BindingCandidate[];
	note: string;
	binding?: FlowBinding;
	coreImports?: FlowCoreImport[];
}

const text = (value: unknown) => String(value ?? '').trim();
const key = (value: unknown) => text(value).toUpperCase();
const unique = (items: unknown[]) => [...new Set(items.map(text).filter(Boolean))];

function check(ok: unknown, message: string): asserts ok {
	if (!ok)
		throw new Error(message);
}

function samePage(ref: Partial<FlowCircuitBinding>, ctx: SchematicContext) {
	return (!ref.projectId || ref.projectId === ctx.projectId)
		&& (!ref.boardName || ref.boardName === ctx.boardName)
		&& (ref.schematicUuid ? ref.schematicUuid === ctx.schematicUuid : !ref.schematicName || ref.schematicName === ctx.schematicName)
		&& (ref.pageUuid ? ref.pageUuid === ctx.pageUuid : !ref.pageName || ref.pageName === ctx.pageName);
}

/** Source 以名称寻址，画布以激活页寻址；不能用 getContext 的首张图页回退。 */
async function assertPage(ctx: SchematicContext) {
	const project = await getProjectSchematicEntries();
	const matches = project.entries.filter(entry => entry.name === ctx.schematicName);
	const pages = matches[0]?.pages.filter(page => page.name === ctx.pageName);
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	const page = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
	check(ctx.projectId && ctx.schematicUuid && ctx.pageUuid && ctx.schematicName && ctx.pageName
		&& project.projectId === ctx.projectId && matches.length === 1 && matches[0].uuid === ctx.schematicUuid
		&& text(matches[0].boardName) === text(ctx.boardName) && pages?.length === 1 && pages[0].uuid === ctx.pageUuid
		&& Number(doc?.documentType) === 1 && doc?.uuid === ctx.pageUuid && (!doc.parentProjectUuid || doc.parentProjectUuid === ctx.projectId)
		&& page?.uuid === ctx.pageUuid && page.parentSchematicUuid === ctx.schematicUuid && page.name === ctx.pageName,	'请激活原绑定所在工程、原理图和图页，再重新核对');
}

function original(node: FlowNode, ctx: SchematicContext) {
	const binding = node.binding ?? {};
	const circuit = binding.circuit;
	check(!circuit || samePage(circuit, ctx), '旧绑定不在当前工程、板子或图页，不能跨页重新关联');
	const parts = circuit?.moduleParts ?? [];
	const primaries = parts.filter(p => p.role === 'primary');
	check(!parts.length || primaries.length === 1, '旧模块缺少唯一主件，不能替换外围器件');
	const primary = primaries[0] as FlowModulePart | undefined;
	const seeds = coreSeedsFromNode(node);
	const seed = seeds.length === 1 ? seeds[0] : undefined;
	const partId = primary?.id || binding.coreSelections?.[0]?.id;
	const selection = binding.coreSelections?.find(p => p.id === partId);
	const expected = circuit?.expectedParts?.find(p => p.id === partId);
	const models = unique([binding.name, primary?.name, selection?.name, expected?.name].map(key));
	const suppliers = unique([binding.supplierId, primary?.supplierId, selection?.supplierId, expected?.supplierId, seed?.supplierId].map(key));
	check(models.length <= 1 && suppliers.length <= 1, '旧绑定的型号或 C 号与已选主件不一致，请先核实选型');
	const name = binding.name || primary?.name || selection?.name || expected?.name || seed?.name || '';
	const supplierId = suppliers[0] || '';
	check((name || supplierId) && (!supplierId || /^C\d+$/.test(supplierId)), '缺少可核实的主件型号或有效 C 号');
	const ids = unique([binding.primitiveId, node.primitiveId, primary?.primitiveId]);
	const refs = unique([binding.designator, primary?.designator].filter(d => !d?.includes('?')).map(key));
	const imports = node.coreImports ?? [];
	const linked = imports.filter(entry => (entry.primitiveId && ids.includes(entry.primitiveId)) || (entry.designator && refs.includes(key(entry.designator))));
	if (!ids.length && !refs.length) {
		linked.push(...imports.filter(entry => key(entry.name) === key(name) && (!supplierId || key(entry.supplierId) === supplierId)));
	}
	check(linked.length <= 1, '主件对应多条核心导入记录，请先核实实例');
	const record = linked[0] as FlowCoreImport | undefined;
	if (record) {
		check(samePage(record, ctx) && (!record.name || !name || key(record.name) === key(name))
			&& (!record.supplierId || !supplierId || key(record.supplierId) === supplierId), '核心导入记录的图页、型号或 C 号不一致');
	}
	const oldIds = unique([...ids, record?.primitiveId]);
	const oldRefs = unique([...refs, key(record?.designator)]);
	check(oldIds.length <= 1 && oldRefs.length <= 1 && (oldIds.length || oldRefs.length), '缺少唯一的旧主件图元 ID 或位号，请先核实绑定');
	const oldId = oldIds[0] || '';
	const oldRef = oldRefs[0] || '';
	check(!parts.some(p => p !== primary && (p.id === partId || p.primitiveId === oldId || key(p.designator) === oldRef)), '旧主件与外围器件身份冲突');
	return { name, supplierId: supplierId || key(record?.supplierId), primary, partId, oldId, oldRef, record };
}

type Original = ReturnType<typeof original>;
type Props = Record<string, unknown>;

function occupied(graph: FlowGraph, node: FlowNode, ctx: SchematicContext, old: Original) {
	const ids = new Set<string>();
	const refs = new Set<string>();
	function add(id?: string, ref?: string) {
		if (id)
			ids.add(id);
		if (ref)
			refs.add(key(ref));
	}
	for (const other of graph.nodes) {
		const binding = other.binding;
		const c = binding?.circuit;
		for (const entry of other.coreImports ?? []) {
			if (entry !== old.record && samePage(entry, ctx))
				add(entry.primitiveId, entry.designator);
		}
		if (c && !samePage(c, ctx))
			continue;
		if (other !== node) {
			add(other.primitiveId);
			add(binding?.primitiveId, binding?.designator);
			for (const id of c?.primitiveIds ?? [])
				add(id);
			for (const ref of c?.designators ?? [])
				add(undefined, ref);
		}
		for (const part of c?.moduleParts ?? []) {
			if (part !== old.primary)
				add(part.primitiveId, part.designator);
		}
	}
	return { ids, refs };
}

function compatibleTags(props: Props, node: FlowNode, old: Original) {
	return [props[PROP.nodeId], props[PROP.moduleId], props.PowerBudgetCoreImportNodeId].every(v => !v || v === node.id)
		&& (!props[PROP.partRole] || props[PROP.partRole] === 'primary')
		&& (!props[PROP.partId] || props[PROP.partId] === old.partId)
		&& (!props[PROP.role] || props[PROP.role] === node.role);
}

/** 未填写的显示名可用库型号替代；绝不把显示表达式、模糊前缀或相同的位号当成型号证据。 */
function identify(component: ISCH_PrimitiveComponent, source: ISCH_SourcePrimitiveComponentDetail, node: FlowNode, old: Original) {
	const props: Props[] = [component.getState_OtherProperty() ?? {}, source.properties ?? {}];
	if (!props.every(p => compatibleTags(p, node, old)))
		return;
	const device = component.getState_Component?.();
	const symbol = component.getState_Symbol?.();
	const models = unique([device?.name, ...props.flatMap(p => [p[PROP.partName], p.PowerBudgetCoreImportName, p.DeviceName, p['Manufacturer Part']])]);
	if (!models.length) {
		const name = text(component.getState_Name?.());
		if (name && !name.startsWith('='))
			models.push(name);
	}
	const suppliers = unique([component.getState_SupplierId?.(), ...props.flatMap(p => [p[PROP.supplierId], p.PowerBudgetCoreImportSupplier, p['Supplier Part']])].map(key));
	const libraries = unique([node.binding?.libraryUuid, old.primary?.libraryUuid, old.record?.libraryUuid, device?.libraryUuid, ...props.map(p => p[PROP.libraryUuid])]);
	const symbols = unique([node.binding?.symbolUuid, old.primary?.symbolUuid, old.record?.symbolUuid, symbol?.uuid]);
	const symbolLibraries = unique([node.binding?.symbolLibraryUuid, old.primary?.symbolLibraryUuid, old.record?.symbolLibraryUuid, symbol?.libraryUuid]);
	if ((old.name && !models.length) || unique(models.map(key)).length > 1 || (old.name && key(models[0]) !== key(old.name))
		|| suppliers.length > 1 || (old.supplierId && suppliers[0] !== old.supplierId) || (suppliers[0] && !/^C\d+$/.test(suppliers[0]))
		|| libraries.length > 1 || symbols.length > 1 || symbolLibraries.length > 1) {
		return;
	}
	if (node.binding?.pairedNegativeId) {
		const pins = [text(node.binding.pinOut), text(node.binding.pinGnd)];
		if (pins[0] === pins[1] || !pins.every(pin => pin && source.pins?.filter(p => p.pinNumber === pin).length === 1))
			return;
	}
	const tags = props.map(p => [p[PROP.nodeId], p[PROP.moduleId], p[PROP.partId], p[PROP.partRole], p.PowerBudgetCoreImportNodeId]);
	return {
		name: models[0] || '',
		supplierId: suppliers[0] || '',
		libraryUuid: libraries[0],
		symbolUuid: symbols[0],
		symbolLibraryUuid: symbolLibraries[0],
		fingerprint: JSON.stringify([node.id, node.role, old.oldRef, old.oldId, old.partId, node.binding?.circuit?.primitiveIds, tags, device?.uuid, libraries, symbols, symbolLibraries, source.subPartName, source.x, source.y, source.rotation, source.mirror]),
	};
}

function updateCircuit(old: Original, circuit: FlowCircuitBinding | undefined, ctx: SchematicContext, selected: BindingCandidate): FlowCircuitBinding {
	const { primitiveId, designator } = selected;
	// 选区 ID 与位号不是平行数组，不能按下标替换或重建选区。
	const primitiveIds = unique([...(circuit?.primitiveIds ?? []).map(id => id === old.oldId ? primitiveId : id), primitiveId]);
	const designators = unique([...(circuit?.designators ?? []).map(ref => key(ref) === old.oldRef ? designator : ref), designator]);
	const result: FlowCircuitBinding = {
		...circuit,
		projectId: ctx.projectId,
		boardName: ctx.boardName,
		schematicUuid: ctx.schematicUuid,
		schematicName: ctx.schematicName,
		pageUuid: ctx.pageUuid,
		pageName: ctx.pageName,
		primitiveIds,
		designators,
		count: primitiveIds.length,
	};
	if (circuit?.moduleParts) {
		result.moduleParts = circuit.moduleParts.map(part => part === old.primary ? { ...part, primitiveId, designator } : part);
		if (primitiveId !== old.oldId)
			result.moduleComplete = false;
	}
	delete result.lastCheck;
	delete result.drawingReview;
	if (result.acceptedMissingDesignators)
		result.acceptedMissingDesignators = result.acceptedMissingDesignators.filter(ref => ![old.oldRef, key(designator)].includes(key(ref)));
	return result;
}

/** 仅返回预览或确认后的流程图补丁；不切图、不写 EDA、不改传入图、不保存。 */
export async function reconcileBinding(graph: FlowGraph, nodeId: string, context: SchematicContext, choice?: BindingCandidate): Promise<BindingReconciliation> {
	const nodes = graph.nodes.filter(n => n.id === nodeId);
	check(nodeId && nodes.length === 1, '找不到唯一的流程图节点');
	const node = nodes[0];
	check(!node.binding?.portOnly && !graph.nodes.some(n => n.binding?.pairedNegativeId === nodeId), '仅端口或共用负极不单独关联器件');
	check(!graph.meta?.projectId || graph.meta.projectId === context.projectId, '当前流程图与工程不一致');
	const old = original(node, context);
	const busy = occupied(graph, node, context, old);
	await assertPage(context);
	// 官方 4.1.118 起提供，所用 pro-api-types 尚未包含该一致性屏障。
	const documentApi = eda.sch_Document as SCH_Document & {
		waitForAllDocsConsistent: (options: { timeoutMs: number }) => Promise<{ ok: boolean; timeout: boolean }>;
	};
	check(typeof documentApi.waitForAllDocsConsistent === 'function', '请升级 EDA 至支持原理图一致性校验的版本');
	const sync = await documentApi.waitForAllDocsConsistent({ timeoutMs: 60000 });
	check(sync?.ok && !sync.timeout, '画布与源图尚未同步，请重新核对');
	const parts = await eda.sch_PrimitiveComponent.getAll('part' as ESCH_PrimitiveComponentType, false);
	const seen = new Set<string>();
	const refs = new Map<string, number>();
	const primaryIds = new Set<string>();
	for (const part of parts) {
		const id = text(part.getState_PrimitiveId());
		const ref = key(part.getState_Designator());
		check(id && !seen.has(id), '图页包含空或重复图元 ID');
		seen.add(id);
		refs.set(ref, (refs.get(ref) || 0) + 1);
		const props = part.getState_OtherProperty() ?? {};
		if (props[PROP.nodeId] === nodeId || (props[PROP.moduleId] === nodeId && (props[PROP.partRole] === 'primary' || (old.partId && props[PROP.partId] === old.partId))))
			primaryIds.add(id);
	}
	const { projectId, schematicName, pageName, schematicUuid, pageUuid } = context;
	const source = (primitiveId: string) => eda.sch_SourcePrimitiveComponent.get({ projectId, schematicName, pageName, primitiveId });
	if (old.oldId && !seen.has(old.oldId)) {
		const previous = await source(old.oldId);
		check(previous?.ok === false && previous.error.code === 'PRIMITIVE_NOT_FOUND', '无法确认旧图元已失效，不能移除原选区中的图元');
	}
	if (seen.has(old.oldId))
		primaryIds.add(old.oldId);
	const candidates: BindingCandidate[] = [];
	let binding: FlowBinding | undefined;
	for (const part of parts) {
		const primitiveId = text(part.getState_PrimitiveId());
		const designator = text(part.getState_Designator());
		if (!designator || designator.includes('?') || refs.get(key(designator)) !== 1 || busy.ids.has(primitiveId) || busy.refs.has(key(designator))
			|| (primaryIds.size && (primaryIds.size !== 1 || !primaryIds.has(primitiveId)))) {
			continue;
		}
		const props = part.getState_OtherProperty() ?? {};
		if (!compatibleTags(props, node, old))
			continue;
		const supplierId = key(part.getState_SupplierId?.() || props[PROP.supplierId] || props['Supplier Part']);
		if (supplierId && old.supplierId && supplierId !== old.supplierId)
			continue;
		const detail = await source(primitiveId);
		if (!detail?.ok || detail.value?.primitiveId !== primitiveId || detail.value.designator !== designator)
			continue;
		const identity = identify(part, detail.value, node, old);
		if (!identity)
			continue;
		const { name, supplierId: actualSupplier, fingerprint, libraryUuid, symbolUuid, symbolLibraryUuid } = identity;
		const candidate = { primitiveId, designator, name, supplierId: actualSupplier, projectId, schematicUuid, pageUuid, fingerprint };
		candidates.push(candidate);
		if (!choice || !Object.entries(candidate).every(([k, v]) => choice[k as keyof BindingCandidate] === v))
			continue;
		binding = {
			...node.binding,
			primitiveId,
			designator,
			...(libraryUuid && name ? { name, libraryUuid } : {}),
			...(actualSupplier ? { supplierId: actualSupplier } : {}),
			...(symbolUuid ? { symbolUuid } : {}),
			...(symbolLibraryUuid ? { symbolLibraryUuid } : {}),
			circuit: updateCircuit(old, node.binding?.circuit, context, candidate),
		};
	}
	await assertPage(context);
	const before = old.oldRef || old.oldId;
	if (!choice) {
		const note = candidates.length
			? `${schematicName} / ${pageName}：旧主件 ${before}，有 ${candidates.length} 个可用实例。请按位号和图元 ID 确认；仅更新流程图关联，不修改原理图。`
			: `${before}：当前图页没有可安全关联的实例，请核对型号、C 号、图元 ID、模块身份和占用情况。`;
		return { candidates, note };
	}
	check(binding, '所选图元已变化、被占用或身份不一致，请重新核对后确认');
	const { primitiveId, designator } = binding;
	const coreImports = node.coreImports?.map(entry => entry !== old.record
		? entry
		: {
				...entry,
				primitiveId,
				designator,
				schematicUuid,
				schematicName,
				pageUuid,
				pageName,
			});
	return { candidates, binding, coreImports, note: `${before} → ${designator}：仅更新流程图关联，原理图未改动，请重新检查实际接线。` };
}
