import type { FlowGraph } from './types';
import { buildPowerTreeIR } from './semantic';

/** Runs on the host, before serialization. Never send a scene, raw circuit binding or EDA selection with a node brief. */
export function projectDesignContext(raw: any) {
	if (!raw || typeof raw !== 'object')
		return raw;
	const flow = raw.flowchart ?? raw;
	if (!Array.isArray(flow.nodes) || flow.format === 'power-tree-ir')
		return raw;
	const selected: string[] = Array.isArray(raw.selectedNodeIds) ? raw.selectedNodeIds : [];
	const graph: FlowGraph = {
		nodes: flow.nodes.map((node: any) => ({ ...node, ...(node.position ?? {}) })),
		edges: Array.isArray(flow.edges) ? flow.edges : [],
	};
	const calc = Object.fromEntries(flow.nodes.filter((n: any) => n.calc).map((n: any) => [n.id, n.calc]));
	const ir = buildPowerTreeIR(graph, selected, calc);
	const { nodes: _nodes, edges: _edges, budget: _budget, flowchart, schematic, ...envelope } = raw;
	if (raw.designScope === 'selected') {
		if (!ir.tasks.length || ir.tasks.length !== new Set(selected).size)
			throw new Error('所选节点已变化，请重新选择后再发送。');
		return {
			contextType: raw.contextType,
			flowchartTitle: raw.flowchartTitle,
			selectedNodeIds: selected,
			designScope: 'selected',
			...(Array.isArray(raw.coreReselection)
				? { coreReselection: raw.coreReselection.map(({ original: _original, ...entry }: any) => entry) }
				: {}),
			project: raw.project && { projectName: raw.project.projectName, boardName: raw.project.boardName, schematicName: raw.project.schematicName, pageName: raw.project.pageName },
			flowchart: { format: ir.format, version: ir.version, tasks: ir.tasks },
			...(schematic?.schematicTargetError ? { targetError: schematic.schematicTargetError } : {}),
		};
	}
	const summaryNodes = ir.nodes.map((node) => {
		const values = calc[node.id];
		if (!values)
			return node;
		const { delivered, required, voltage, current, power, efficiency } = values;
		return { ...node, calc: { delivered, required, voltage, current, power, efficiency } };
	});
	const semantic = { ...ir, nodes: summaryNodes, budget: flow.budget, nodeCount: ir.nodes.length, edgeCount: ir.edges.length };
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
