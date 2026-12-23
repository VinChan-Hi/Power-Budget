import type { NodeCircuitPlan } from './node-circuit';
import type { FlowGraph } from './types';
import { buildPowerTreeIR } from './semantic';

/** Same required positive ports in proposal preflight and write validation. Never map aliases or bridge nets. */
function missingPositivePorts(ports: Array<{ net: string | null; label: string }>, nets: NodeCircuitPlan['nets'] = []): string[] {
	return ports.flatMap(({ net, label }) => net && !nets.some(n => n?.kind === 'power' && typeof n.name === 'string'
		&& n.name.trim().toUpperCase() === net && Array.isArray(n.pins) && n.pins.length)
		? [`未连接${label}端口 ${net}`]
		: []);
}

export function checkCircuitProposalPorts(content: string, graph: FlowGraph): { content: string; issues: string[] } {
	const issues: string[] = [];
	const visible = content.replace(/```([^\r\n`]*)\r?\n([\s\S]*?)```/g, (block, language: string, body: string) => {
		let action;
		try {
			action = JSON.parse(body);
		}
		catch {
			return block;
		}
		if (action?.action !== 'circuit' || (action.format !== 'power-budget-schematic-action' && !/^power-?budget-schematic-action$/i.test(language.trim())))
			return block;
		if (!Array.isArray(action.modules) || !action.modules.length || action.modules.length > 40)
			return block;
		const ids = action.modules.map((m: any) => m?.nodeId).filter((id: unknown) => typeof id === 'string');
		const ir = buildPowerTreeIR(graph, ids);
		const failures = ir.tasks.flatMap((task) => {
			const candidate = action.modules.find((m: any) => m?.nodeId === task.nodeId);
			const { inputs, outputs, inputReturn } = task.ports;
			const nets: NonNullable<NodeCircuitPlan['nets']> = Array.isArray(candidate?.nets) ? candidate.nets : [];
			const portErrors = missingPositivePorts([
				...inputs.map(p => ({ net: p.net, label: '电源输入' })),
				...outputs.map(p => ({ net: p.net, label: '电源输出' })),
			], nets);
			if ([...inputs, ...outputs].some(p => !p.net))
				portErrors.push('电源接口未决');
			if (inputReturn && !nets.some(n => n?.kind === 'return' && String(n.name).trim().toUpperCase() === inputReturn.net && n.pins?.length))
				portErrors.push(`未连接输入回流端口 ${inputReturn.net}`);
			return portErrors.map(error => `${task.node.title}：${error}`);
		});
		issues.push(...failures);
		return failures.length ? '' : block;
	});
	return { content: visible.trim(), issues };
}

/** 与属性面板预览共用；只拒绝显式配置冲突，不把旧图的预算提示当成错误。 */
export function validatePortBindings(graph: FlowGraph): void {
	checkPortIssues(buildPowerTreeIR(graph).portIssues);
}

function checkPortIssues(issues: string[]) {
	if (issues.length)
		throw new Error(issues.join('；'));
}

/**
 * Validate against the live graph, not ports invented by a model or an old conversation.
 * allowIncomplete is reserved for automatic drafting: it accepts a structurally safe plan
 * whose electrical completeness will be checked on the generated schematic and reported.
 */
export function validateDesignPlan(graph: FlowGraph, plans: NodeCircuitPlan[], phase: 'cores' | 'circuit', selectedNodeIds?: string[], options: { allowIncomplete?: boolean } = {}) {
	const draft = options.allowIncomplete === true && phase === 'circuit';
	if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges) || !Array.isArray(plans) || !plans.length || plans.length > 40)
		throw new Error('需要有效流程图和 1–40 个节点模块');
	const ids = plans.map(m => m.nodeId);
	if (selectedNodeIds !== undefined && (!Array.isArray(selectedNodeIds) || ids.some(id => !selectedNodeIds.includes(id))))
		throw new Error('方案超出所选节点范围，未选中节点只读');
	if (new Set(ids).size !== plans.length || new Set(graph.nodes.map(n => n.id)).size !== graph.nodes.length)
		throw new Error('请将同一节点的器件合并成一个模块，节点 ID 不得重复');
	const ir = buildPowerTreeIR(graph, ids);
	if (!draft)
		checkPortIssues(ir.portIssues);
	const returnNets = new Set(ir.nodes.map(n => n.binding?.returnNet?.trim().toUpperCase()).filter(Boolean));
	const plansByNode = new Map(plans.map(m => [m.nodeId, m]));
	const signalNames = new Map<string, Set<string>>();
	for (const m of plans) {
		const task = ir.tasks.find(t => t.nodeId === m.nodeId);
		if (!task || task.node.role === 'ground' || task.node.role === 'negative')
			throw new Error(`节点 ${m.nodeId} 不存在或不是可设计的功能节点`);
		const binding = task.node.binding;
		if (binding?.portOnly)
			throw new Error(`${task.node.title}：仅端口，不允许自动放置器件`);
		if (!Array.isArray(m.parts) || !m.parts.length || m.parts.length > 80 || m.parts.filter(p => p.role === 'primary').length !== 1)
			throw new Error(`${task.node.title}：需要一个主件，每个模块最多 80 件`);
		const primary = m.parts.find(p => p.role === 'primary')!;
		if (new Set(m.parts.map(p => p.id)).size !== m.parts.length || m.parts.some(p => typeof p.id !== 'string' || !/^[\w-]{1,48}$/.test(p.id)))
			throw new Error(`${task.node.title}：器件实例 ID 必须唯一且仅含字母、数字、下划线或短横线`);
		if (phase === 'cores') {
			if (task.placed?.moduleComplete || task.placed?.moduleNets?.length)
				throw new Error(`${task.node.title}：已布线，请使用补绘电路，不能重复放置核心件`);
			if (m.nets?.length)
				throw new Error('核心件确认阶段不能提交布线');
			continue;
		}
		if (!Array.isArray(m.nets) || !m.nets.length)
			throw new Error(`${task.node.title}：电路缺少网络`);
		if (task.parts.length && !task.parts.some(p => p.supplierId
			? p.supplierId.trim().toUpperCase() === String(primary.supplierId || '').trim().toUpperCase()
			: !p.name || p.name.trim().toUpperCase() === String(primary.name || '').trim().toUpperCase())) {
			throw new Error(`${task.node.title}：方案主件与已选核心器件不符，请重新核对选型`);
		}
		const { inputs, outputs, signals, ground, inputReturn } = task.ports;
		if (!draft && signals.some(s => !s.netPrefix))
			throw new Error(`${task.node.title}：存在无法区分的信号接口`);
		const signalPrefixes = signals.map(s => `${s.netPrefix}_`).filter(prefix => prefix.length > 1);
		const rails = [...inputs, ...outputs];
		if (!draft && rails.some(port => !port.net))
			throw new Error(`${task.node.title}：电源接口未决，请先核对多路输入、地与网络冲突，禁止直接并联`);
		const power = new Set(rails.map(port => port.net).filter((net): net is string => Boolean(net)));
		if (!inputs.length && binding?.vin && task.node.role !== 'positive')
			power.add(binding.vin.trim().toUpperCase());
		const outputName = binding?.vout || (task.node.role === 'positive' ? binding?.vin : undefined);
		if (!outputs.length && outputName)
			power.add(outputName.trim().toUpperCase());
		if (!draft && [...power].some(n => /^(?:PB_SIG_|PBLOCAL_)|^(?:GND|AGND|DGND|PGND|VSS|0V)$/.test(n) || ir.nodes.some(node => node.ground.net === n)))
			throw new Error(`${task.node.title}：电源轨与信号、局部网络或参考地重名`);
		if (!draft && task.node.role !== 'positive' && !inputs.length && !task.node.binding?.vin)
			throw new Error(`${task.node.title}：请先明确供电来源`);
		const used = new Set<string>();
		const pins = new Set<string>();
		const partIds = new Set(m.parts.map(p => p.id));
		for (const net of m.nets) {
			const name = net.name.trim().toUpperCase();
			if (!Array.isArray(net.pins) || !net.pins.length || used.has(name))
				throw new Error(`${task.node.title}：网络 ${name} 重复或没有引脚`);
			for (const pin of net.pins) {
				if (typeof pin !== 'string' || !/^[\w-]+\.[A-Z0-9]+$/i.test(pin) || !partIds.has(pin.split('.')[0]) || pins.has(pin))
					throw new Error(`${task.node.title}：引脚 ${pin} 不属于方案器件、格式错误或重复分配`);
				pins.add(pin);
			}
			if (!net.kind || !['power', 'ground', 'return', 'signal', 'local'].includes(net.kind))
				throw new Error(`${task.node.title}：${name} 需要正确的网络类型`);
			if (draft) {
				used.add(name);
				continue;
			}
			if (net.kind === 'power' && !power.has(name))
				throw new Error(`${task.node.title}：电源 ${name} 与电源树不一致`);
			if (net.kind === 'ground' && (!ground.net || ground.net !== name || power.has(name)))
				throw new Error(`${task.node.title}：参考地 ${name} 未确认或与电源冲突`);
			if (net.kind === 'return' && name !== inputReturn?.net)
				throw new Error(`${task.node.title}：输入回流 ${name} 未声明或与上游不一致`);
			if (net.kind === 'signal') {
				const port = signals.find(s => name.startsWith(`${s.netPrefix}_`) && name.length > s.netPrefix.length + 1);
				if (!port)
					throw new Error(`${task.node.title}：${name} 未对应已知信号接口与具体线名`);
				const nodes = signalNames.get(name) ?? new Set<string>();
				nodes.add(m.nodeId);
				signalNames.set(name, nodes);
			}
			if (net.kind === 'local' && (power.has(name) || name === ground.net || returnNets.has(name) || name.startsWith('PB_SIG_') || signalPrefixes.some(prefix => name.startsWith(prefix)))) {
				throw new Error(`${task.node.title}：${name} 需要正确的网络类型`);
			}
			used.add(name);
		}
		if (draft)
			continue;
		const missing = missingPositivePorts([...power].map(net => ({ net, label: outputs.some(p => p.net === net) ? '电源输出' : '电源' })), m.nets);
		if (missing.length)
			throw new Error(`${task.node.title}：${missing.join('；')}。不要用局部网代替端口或旁路保护/滤波器件`);
		if (!m.nets.some(net => net.kind === 'ground'))
			throw new Error(`${task.node.title}：缺少参考地连接`);
		if (inputReturn && !m.nets.some(net => net.kind === 'return'))
			throw new Error(`${task.node.title}：未连接输入回流端口 ${inputReturn.net}`);
		if (binding?.pairedNegativeId) {
			const plus = `${primary.id}.${binding.pinOut!.trim()}`;
			const minus = `${primary.id}.${binding.pinGnd!.trim()}`;
			if (!m.nets.some(net => net.kind === 'power' && net.pins.includes(plus))
				|| !m.nets.some(net => net.kind === 'ground' && net.pins.includes(minus))) {
				throw new Error(`${task.node.title}：共享连接器主件 ${plus} 须接电源，${minus} 须接 ${ground.net}`);
			}
		}
		for (const part of m.parts) {
			if (!m.nets.some(net => net.pins.some(pin => pin.startsWith(`${part.id}.`))))
				throw new Error(`${task.node.title}：${part.name} 没有任何引脚连接`);
		}
	}
	const signalErrors: string[] = [];
	for (const s of ir.signals) {
		if (phase !== 'circuit' || (!plansByNode.has(s.from) && !plansByNode.has(s.to)))
			continue;
		const prefix = `${s.netPrefix}_`;
		const lines = (id: string) => plansByNode.has(id)
			? [...signalNames].filter(([name, set]) => name.startsWith(prefix) && set.has(id)).map(([name]) => name).sort()
			: graph.nodes.find(n => n.id === id)?.binding?.circuit?.moduleNets?.filter(n => n.kind === 'signal' && n.name.startsWith(prefix)).map(n => n.name).sort();
		const from = lines(s.from);
		const to = lines(s.to);
		if ((plansByNode.has(s.from) && !from?.length) || (plansByNode.has(s.to) && !to?.length)
			|| (from?.length && to?.length && from.join('|') !== to.join('|'))) {
			const describe = (id: string, lineNames?: string[]) => `${id} ${lineNames?.length ? `已有 ${lineNames.join('、')}` : '未给出匹配的 signal 网'}`;
			signalErrors.push(`信号接口 ${s.from} → ${s.to} 缺少具体线网或两端命名不一致（要求 kind:"signal"、名称严格为 ${prefix}<线名>，如 ${prefix}ENABLE；${describe(s.from, from)}；${describe(s.to, to)}）。若对端本轮未纳入方案，也必须为本端补上该接口的 signal 线网；若两端都在本方案中，两端必须使用完全相同的线名。不要用 local/power/ground 代替信号网。`);
		}
	}
	if (!draft && signalErrors.length)
		throw new Error(signalErrors.join('\n'));
}
