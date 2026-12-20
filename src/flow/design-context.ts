import type { FlowGraph } from './types';
import { buildPowerTreeIR } from './semantic';

// 未选中的节点也要读到预算结果；只取数值，不从 calc 透传场景或其他扩展字段。
function projectedCalc(values: any) {
	if (!values)
		return undefined;
	const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v : undefined;
	return {
		delivered: Number.isFinite(values.delivered) ? values.delivered : undefined,
		required: Number.isFinite(values.required) ? values.required : undefined,
		voltage: pair(values.voltage),
		current: pair(values.current),
		power: pair(values.power),
		efficiency: pair(values.efficiency),
	};
}

function projectedBudget(budget: any) {
	if (!Array.isArray(budget))
		return undefined;
	return budget.filter(item => typeof item?.sourceId === 'string').map(item => ({
		sourceId: item.sourceId,
		sourceTitle: typeof item.sourceTitle === 'string' ? item.sourceTitle : undefined,
		messages: Array.isArray(item.messages) ? item.messages.filter((s: unknown) => typeof s === 'string') : [],
	}));
}

function reselectionEntry(entry: any) {
	const text = (value: unknown) => typeof value === 'string' ? value : undefined;
	return {
		nodeId: entry.nodeId,
		id: text(entry.id),
		label: text(entry.label),
		mode: text(entry.mode),
		query: text(entry.query),
		previous: Array.isArray(entry.previous) ? entry.previous.filter((s: unknown) => typeof s === 'string') : undefined,
		matches: Array.isArray(entry.matches)
			? entry.matches.map((m: any) => ({
					name: text(m?.name),
					supplierId: text(m?.supplierId),
					footprint: text(m?.footprint),
					description: text(m?.description),
				}))
			: undefined,
	};
}

/** Runs on the host, before serialization. Never send a scene, raw circuit binding or EDA selection with a node brief. */
export function projectDesignContext(raw: any) {
	if (!raw || typeof raw !== 'object')
		return raw;
	const flow = raw.flowchart ?? raw;
	const reselect = Array.isArray(raw.coreReselection) && raw.coreReselection.length > 0;
	const scoped = raw.designScope === 'selected' || reselect;
	const readTree = raw.contextType === 'fullAccess' || reselect;
	if (!Array.isArray(flow.nodes) || flow.format === 'power-tree-ir') {
		if (scoped && readTree)
			throw new Error('所选任务缺少原始流程图，请重新选择后再发送。');
		return raw;
	}
	const selected: string[] = Array.isArray(raw.selectedNodeIds) ? raw.selectedNodeIds : [];
	const graph: FlowGraph = {
		nodes: flow.nodes.map((node: any) => ({ ...node, ...(node.position ?? {}) })),
		edges: Array.isArray(flow.edges) ? flow.edges : [],
	};
	const calc = Object.fromEntries(flow.nodes.filter((n: any) => n.calc).map((n: any) => [n.id, n.calc]));
	const ir = buildPowerTreeIR(graph, selected, calc);
	const { nodes: _nodes, edges: _edges, budget: _budget, flowchart, schematic, ...envelope } = raw;
	const selectedIds = new Set(selected);
	const summaryNodes = ir.nodes.map((node, i) => {
		const values = calc[node.id];
		if (readTree) {
			const original = graph.nodes[i];
			const selected = selectedIds.has(node.id);
			const bound = Boolean(original.primitiveId || original.binding?.primitiveId || node.placed?.associated
				|| node.placed?.moduleParts?.length || node.placed?.coreImports?.length);
			return { ...node, selected, bound, readOnly: scoped && !selected, calc: projectedCalc(values) };
		}
		if (!values)
			return node;
		const { delivered, required, voltage, current, power, efficiency } = values;
		return { ...node, calc: { delivered, required, voltage, current, power, efficiency } };
	});
	const budget = readTree ? projectedBudget(flow.budget) : flow.budget;
	const semantic = { ...ir, nodes: summaryNodes, budget, nodeCount: ir.nodes.length, edgeCount: ir.edges.length };
	if (scoped) {
		if (!ir.tasks.length || ir.tasks.length !== selectedIds.size || new Set(ir.nodes.map(n => n.id)).size !== ir.nodes.length)
			throw new Error('所选节点已变化，请重新选择后再发送。');
		if (reselect && raw.coreReselection.some((entry: any) => !selectedIds.has(entry?.nodeId)))
			throw new Error('重新选型超出所选节点范围，请重新选择。');
		return {
			contextType: raw.contextType,
			flowchartTitle: raw.flowchartTitle,
			selectedNodeIds: selected,
			designScope: 'selected',
			...(Array.isArray(raw.coreReselection)
				? { coreReselection: raw.coreReselection.map(reselectionEntry) }
				: {}),
			project: raw.project && { projectName: raw.project.projectName, boardName: raw.project.boardName, schematicName: raw.project.schematicName, pageName: raw.project.pageName },
			flowchart: readTree ? semantic : { format: ir.format, version: ir.version, tasks: ir.tasks },
			...(schematic?.schematicTargetError ? { targetError: schematic.schematicTargetError } : {}),
		};
	}
	if (!flowchart)
		return { ...envelope, ...semantic };
	const result: any = { ...envelope, flowchart: semantic };
	if (schematic) {
		// Bound nodes already appear in the electrical tree. Geometry belongs only to explicit page read/edit tasks.
		const { nodes: bound, edges: _edges, budget: _budget, ...page } = schematic;
		result.schematic = { ...page, boundNodeIds: bound?.map((n: any) => n.id) };
	}
	return result;
}
