/** 面向设计的电气投影。工程仍保存完整图形；这里只读几何以确定地容器成员。 */
import type { FlowEdge, FlowEdgeSignal, FlowGraph, FlowNode, FlowNodePower } from './types';
import { shortNodeNames } from './net-names';

export interface Rail {
	id: string;
	sourceId: string;
	sinkIds: string[];
	net: string | null;
	source: 'explicit' | 'generated' | 'unresolved';
	issues: string[];
}

export interface GroundPort {
	net: string | null;
	candidates: string[];
	source: 'explicit' | 'container' | 'paired' | 'unresolved';
}

const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort();

/** 只传播已知字符串字段。不能直接传递 binding、circuit、calc 或边的扩展字段。 */
function strings<T extends object, K extends keyof T>(data: T | undefined, keys: K[]): Partial<Pick<T, K>> {
	const result: Partial<Pick<T, K>> = {};
	for (const key of keys) {
		if (data && text(data[key]))
			result[key] = data[key];
	}
	return result;
}

function selectedParts(node: FlowNode) {
	// 先按原位置配对再过滤，不能在分隔后单独过滤空元素而错配编号。
	const split = (s?: string) => text(s).split(/[;；\n]/).slice(0, 40).map(text);
	const names = split(node.coreComponent);
	const ids = split(node.supplierId);
	const parts: { name?: string; supplierId?: string }[] = [];
	for (let i = 0; i < Math.max(names.length, ids.length); i++) {
		if (names[i] || ids[i])
			parts.push({ name: names[i] || undefined, supplierId: ids[i]?.toUpperCase() || undefined });
	}
	if (!parts.length && node.binding?.coreSelections?.length)
		parts.push(...node.binding.coreSelections.map(part => strings(part, ['name', 'supplierId'])));
	if (!parts.length && (node.binding?.name || node.binding?.supplierId))
		parts.push(strings(node.binding, ['name', 'supplierId']));
	return parts;
}

function placementSummary(node: FlowNode) {
	const circuit = node.binding?.circuit;
	const moduleParts = circuit?.moduleParts?.map(part => ({
		...strings(part, ['id', 'name', 'supplierId', 'role', 'designator', 'subPartName']),
		prefix: text(part.prefix) || text(part.designator).match(/^[A-Z]{1,6}(?=\d)/i)?.[0],
	}));
	const moduleNets = circuit?.moduleNets?.map(net => ({ ...strings(net, ['name', 'kind']), pins: net.pins.map(text).filter(Boolean) }));
	const coreImports = node.coreImports?.filter(part => part.primitiveId).map(part => strings(part, ['name', 'supplierId', 'designator']));
	const designators = unique((circuit?.designators || []).map(text));
	const selectedDevices = circuit?.selectedDevices?.map(p => strings(p, ['name', 'supplierId', 'designator']));
	if (!selectedDevices?.length && !moduleParts?.length && !moduleNets?.length && !designators.length && !coreImports?.length && !circuit?.primitiveIds?.length)
		return null;
	return {
		...(selectedDevices?.length ? { selectedDevices, selectedDevicesSource: 'saved-selection' } : {}),
		...(designators.length ? { designators } : {}),
		...(moduleParts?.length ? { moduleParts } : {}),
		...(moduleNets?.length ? { moduleNets } : {}),
		...(circuit?.layoutTemplate ? { layoutTemplate: circuit.layoutTemplate } : {}),
		...(circuit?.moduleComplete === false && circuit.expectedNets?.length
			? {
					plannedNets: circuit.expectedNets.map(net => ({ ...strings(net, ['name', 'kind']), pins: net.pins.map(text).filter(Boolean) })),
					plannedParts: circuit.expectedParts?.map(part => strings(part, ['id', 'name', 'supplierId'])),
				}
			: {}),
		...(typeof circuit?.moduleComplete === 'boolean' ? { moduleComplete: circuit.moduleComplete } : {}),
		...(coreImports?.length ? { coreImports } : {}),
		...(circuit?.primitiveIds?.length ? { associated: true } : {}),
	};
}

/** 编辑器 pbPowerOf 会填入全角色缺省值；不把这些值包装为器件设计指标。 */
function electricalPower({ role, power: p = {} }: FlowNode): FlowNodePower {
	const result: FlowNodePower = {};
	if (role === 'ground' || role === 'negative') {
		const pairs = Object.entries(p.groundResistances || {}).filter(([, v]) => finite(v));
		return pairs.length ? { groundResistances: Object.fromEntries(pairs) } : {};
	}
	if (role === 'process') {
		if (p.processLoad === false)
			return { processLoad: false, ...(finite(p.filterRipple) && p.filterRipple !== 1 ? { filterRipple: p.filterRipple } : {}) };
		if (p.processLoad === true)
			result.processLoad = true;
		if (typeof p.processOutputEnabled === 'boolean')
			result.processOutputEnabled = p.processOutputEnabled;
		if (p.processOutputEnabled && finite(p.processOutputPower))
			result.processOutputPower = p.processOutputPower;
	}
	else {
		if (p.outputConstant === false)
			result.outputConstant = false;
		for (const key of ['outputVoltage', 'outputCurrent', 'outputRipple', 'outputVoltageMax', 'outputCurrentMax', 'outputRippleMax'] as const) {
			if (finite(p[key]) && !(key.endsWith('Max') && p.outputConstant === true) && !(key.startsWith('outputRipple') && p[key] === 1))
				result[key] = p[key];
		}
		if (role === 'convert') {
			if (p.conductionResistanceEnabled) {
				result.conductionResistanceEnabled = true;
				if (finite(p.conductionResistanceOhms) && p.conductionResistanceOhms > 0)
					result.conductionResistanceOhms = p.conductionResistanceOhms;
				return result;
			}
			if (p.manualLossPowerMode) {
				result.manualLossPowerMode = true;
			}
			else {
				if (finite(p.outputEfficiency) && p.outputEfficiency !== 100)
					result.outputEfficiency = p.outputEfficiency;
				if (p.outputConstant !== true && finite(p.outputEfficiencyMax) && p.outputEfficiencyMax !== 100)
					result.outputEfficiencyMax = p.outputEfficiencyMax;
			}
			if (finite(p.lossPower) && p.lossPower > 0)
				result.lossPower = p.lossPower;
		}
	}
	if (finite(p.ratedPower))
		result.ratedPower = p.ratedPower;
	if (finite(p.maxPower))
		result.maxPower = p.maxPower;
	return result;
}

function semanticEdge(edge: FlowEdge) {
	const layer = edge.layer === 'signal' ? 'signal' : 'power';
	const direction = layer === 'signal' && edge.direction === 'two-way' ? 'two-way' : 'one-way';
	const signal: FlowEdgeSignal = strings(edge.signal, ['protocol', 'protocolCustom', 'control', 'controlCustom', 'acquisition', 'acquisitionCustom']);
	if (finite(edge.signal?.level))
		signal.level = edge.signal.level;
	return { ...strings(edge, ['id']), from: edge.from, to: edge.to, layer, direction, ...(layer === 'signal' ? { signal } : {}) } as const;
}

// 保留可读前缀，用原始标识的稳定校验值区分大小写、中文、截断和替换后的同名项。
function safeId(prefix: string, key: string) {
	let value = 2166136261;
	for (let i = 0; i < key.length; i++)
		value = Math.imul(value ^ key.charCodeAt(i), 16777619);
	const label = key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 22);
	return `${prefix}_${label}_${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function validNet(value: string): string | null {
	const name = value.toUpperCase();
	return /^[A-Z0-9_+./-]{1,64}$/.test(name) && !/^(?:PBLOCAL_|PB_SIG_)/.test(name) ? name : null;
}

function overlaps(a: FlowNode, b: FlowNode) {
	const width = (n: FlowNode) => n.width ?? ({ positive: 105, negative: 105, convert: 135, process: 135, ground: 165 })[n.role];
	const height = (n: FlowNode) => n.height ?? ({ positive: 30, negative: 30, convert: 45, process: 60, ground: 90 })[n.role];
	return Math.min(a.x + width(a), b.x + width(b)) - Math.max(a.x, b.x) > 0.5
		&& Math.min(a.y + height(a), b.y + height(b)) - Math.max(a.y, b.y) > 0.5;
}

function groundDomains(graph: FlowGraph) {
	return graph.nodes.filter(n => n.role === 'ground').map((g) => {
		const label = text(g.title).split(/[\s·（(]/)[0];
		const net = validNet(text(g.binding?.gndNet) || text(g.binding?.vout) || label);
		const members = graph.nodes.filter(n => n.role !== 'ground' && overlaps(n, g)).map(n => n.id).sort();
		return { id: g.id, title: g.title, net, members };
	});
}

function resolveGround(node: FlowNode, grounds: ReturnType<typeof groundDomains>): GroundPort {
	const domains = grounds.filter(g => g.id === node.id || g.members.includes(node.id));
	const candidates = unique(domains.map(g => g.net || g.id));
	const domainNets = unique(domains.map(g => g.net).filter((net): net is string => Boolean(net)));
	const explicit = text(node.binding?.gndNet);
	// 同一地网可以拆成多块互不重叠的同名容器（如两个 PGND 分块）：
	// 节点只落在其中一块时本来就能判定；落在同网多块的边界时也按同一参考地处理，
	// 只有不同地网容器真的叠在一起且没有显式 gndNet 时才判为未决。
	const consistentDomain = domainNets.length === 1 && domains.every(g => g.net === domainNets[0]);
	const net = explicit ? validNet(explicit) : domains.length === 1 ? domains[0].net : consistentDomain ? domainNets[0] : null;
	return { net, candidates, source: !net ? 'unresolved' : explicit ? 'explicit' : 'container' };
}

function semanticNode(n: FlowNode, grounds: ReturnType<typeof groundDomains>, owner?: FlowNode) {
	const binding = {
		...strings(n.binding, [
			'name',
			'supplierId',
			'libraryUuid',
			'symbolUuid',
			'symbolLibraryUuid',
			'designator',
			'vin',
			'vout',
			'gndNet',
			'pinIn',
			'pinOut',
			'pinGnd',
			'returnNet',
			'pairedNegativeId',
			'designNotes',
		]),
		...(typeof n.binding?.portOnly === 'boolean' ? { portOnly: n.binding.portOnly } : {}),
	};
	const parts = selectedParts(n);
	const placed = placementSummary(n);
	const ground = resolveGround(n, grounds);
	if (owner && !binding.gndNet) {
		ground.net = validNet(text(owner.binding?.gndNet));
		ground.source = ground.net ? 'paired' : 'unresolved';
	}
	return {
		id: n.id,
		role: n.role,
		title: n.title,
		...strings(n, ['description', 'coreComponent', 'supplierId', 'status']),
		power: electricalPower(n),
		ground,
		...(owner ? { pairedPositiveId: owner.id } : {}),
		...(Object.keys(binding).length ? { binding } : {}),
		...(parts.length ? { parts } : {}),
		...(placed ? { placed } : {}),
	};
}

type SemanticNode = ReturnType<typeof semanticNode>;
type SemanticEdge = ReturnType<typeof semanticEdge>;

// 只检查显式声明的新端口。旧图的预算回流边不代表两端短接，也不要求配置独立回流。
function inspectPorts(graph: FlowGraph, byId: Map<string, SemanticNode>, rails: Rail[]) {
	const issues = new Map<string, string[]>();
	const inputReturns = new Map<string, { net: string; peerId: string }>();
	// 冲突时 supplyRails 会清空 net，仍需防止显式负端冒用自动生成的供电名称。
	const power = new Set(rails.map(r => r.net || r.id));
	for (const n of byId.values()) {
		if (n.role !== 'negative' && n.role !== 'ground') {
			power.add(text(n.binding?.vin).toUpperCase());
			power.add(text(n.binding?.vout).toUpperCase());
		}
	}
	const originals = new Map(graph.nodes.map(n => [n.id, n]));
	for (const n of byId.values()) {
		const b = n.binding;
		if (!b)
			continue;
		const errors: string[] = [];
		if (b.portOnly && !['positive', 'negative', 'ground'].includes(n.role))
			errors.push('仅正极、负极或地可设为仅端口');
		if (b.pairedNegativeId) {
			const neg = byId.get(text(b.pairedNegativeId));
			const original = neg && originals.get(neg.id);
			const net = validNet(text(b.gndNet));
			if (n.role !== 'positive' || neg?.role !== 'negative' || neg.pairedPositiveId !== n.id)
				errors.push('配对要求正极关联一个存在且未被其他正极占用的负极');
			if (b.portOnly)
				errors.push('共享连接器的正极不能设为仅端口');
			if (!net || power.has(net) || (neg?.binding?.gndNet && neg.ground.net !== net))
				errors.push('配对正极须指定有效 gndNet，与负极一致且不得与电源重名');
			const plus = text(b.pinOut);
			const minus = text(b.pinGnd);
			if (!/^[A-Z0-9]+$/i.test(plus) || !/^[A-Z0-9]+$/i.test(minus) || plus.toUpperCase() === minus.toUpperCase())
				errors.push('共享连接器的 pinOut、pinGnd 必须是两个不同的真实引脚号');
			if (original?.primitiveId || original?.binding?.primitiveId || original?.binding?.circuit?.primitiveIds?.length
				|| original?.binding?.circuit?.moduleParts?.length || original?.coreImports?.some(p => p.primitiveId)) {
				errors.push('负极已有独立绑定，请核对后再配对，不能重复关联共享连接器');
			}
		}
		if (b.returnNet) {
			const net = validNet(text(b.returnNet));
			const inputs = rails.filter(r => r.sinkIds.includes(n.id));
			const peer = inputs.length === 1 && byId.get(inputs[0].sourceId);
			if (!['convert', 'process'].includes(n.role) || !peer || peer.id === n.id || !net || net !== validNet(text(peer.binding?.gndNet)))
				errors.push('输入回流 returnNet 必须与唯一上游明确指定的 gndNet 一致');
			else if (!n.ground.net || net === n.ground.net || power.has(net))
				errors.push('输入回流须与已确认的本地参考地及电源网络不同');
			else
				inputReturns.set(n.id, { net, peerId: peer.id });
		}
		if (errors.length)
			issues.set(n.id, errors);
	}
	return { issues, inputReturns };
}

/** 只把供电边按驱动端合并。多输入不是并联许可，地/负极回流也不是另一条电源轨。 */
function supplyRails(byId: Map<string, SemanticNode>, supply: SemanticEdge[], groundNames: Set<string>, shortNames: Map<string, string>) {
	const sinks = new Map<string, Set<string>>();
	const drivers = new Map<string, Set<string>>();
	for (const { from, to } of supply) {
		if (!sinks.has(from))
			sinks.set(from, new Set());
		if (!drivers.has(to))
			drivers.set(to, new Set());
		sinks.get(from)!.add(to);
		drivers.get(to)!.add(from);
	}
	const owners = new Map<string, Set<string>>();
	const existingPowerNets = new Set([...byId.values()].flatMap(node => node.placed?.moduleNets || [])
		.filter(net => net.kind === 'power')
		.map(net => text(net.name).toUpperCase())
		.filter(Boolean));
	const autoNames = new Set<string>();
	const rails: Rail[] = [];
	for (const sourceId of [...sinks.keys()].sort()) {
		const source = byId.get(sourceId)!;
		const sinkIds: string[] = [];
		for (const id of [...sinks.get(sourceId)!].sort()) {
			if (drivers.get(id)!.size === 1) {
				sinkIds.push(id);
				continue;
			}
			// 多输入只冻结接入该端口的分支，不能把其 vin 传播给同源的独立负载。
			rails.push({
				id: safeId('PB_BRANCH', JSON.stringify([sourceId, id])),
				sourceId,
				sinkIds: [id],
				net: null,
				source: 'unresolved',
				issues: [`${id} 有多路输入，需确认切换、隔离或防反灌策略，不得直接并联`],
			});
		}
		if (!sinkIds.length)
			continue;
		const names = unique([
			text(source.binding?.vout) || (source.role === 'positive' ? text(source.binding?.vin) : ''),
			...sinkIds.map(id => text(byId.get(id)?.binding?.vin)),
		].map(name => name.toUpperCase()));
		const issues: string[] = [];
		if (names.length > 1 || names.some(name => !validNet(name)))
			issues.push(`供电网络名冲突或无效：${names.join('、')}`);
		for (const id of sinkIds) {
			if (id === sourceId || byId.get(id)?.role === 'positive')
				issues.push(`供电方向异常：${sourceId} → ${id}`);
		}
		if (source.role === 'process' && source.power.processLoad !== false) {
			if (!source.power.processOutputEnabled)
				issues.push('负载未启用下游供电，需确认输出端口');
			else if (sinkIds.length > 1 && !names.length)
				issues.push('多路输出需确认各通道的端口和网络名，不得默认合并');
		}
		const id = safeId('PB_PWR', sourceId);
		const legacyNet = existingPowerNets.has(id);
		let net = names[0] || (legacyNet ? id : shortNames.get(sourceId) || 'PWR');
		if (!names.length && !legacyNet) {
			// 短名优先；只有与参考地或已有自动网碰撞时才加 _2。
			let candidate = net;
			let suffix = 2;
			while (groundNames.has(candidate) || autoNames.has(candidate))
				candidate = `${net}_${suffix++}`;
			net = candidate;
			autoNames.add(net);
		}
		for (const name of names.length ? names : [net]) {
			if (!owners.has(name))
				owners.set(name, new Set());
			owners.get(name)!.add(sourceId);
			if (groundNames.has(name))
				issues.push(`供电网络 ${name} 与参考地重名`);
		}
		rails.push({ id, sourceId, sinkIds, net, source: names.length ? 'explicit' : 'generated', issues });
	}
	for (const rail of rails) {
		if (rail.net && owners.get(rail.net)!.size > 1)
			rail.issues.push(`多个电源驱动 ${rail.net}，需确认隔离方式`);
		if (rail.issues.length) {
			rail.net = null;
			rail.source = 'unresolved';
		}
	}
	return rails;
}

function signalInterfaces(edges: SemanticEdge[], byId: Map<string, SemanticNode>, warnings: string[], shortNames: Map<string, string>) {
	// 编辑器可重建 edge.id；仅相同端点、方向和功能的并行接口需要它来消歧。
	const links = edges.map((edge) => {
		const { from, to, direction, signal } = edge;
		const ends = direction === 'two-way' ? [from, to].sort() : [from, to];
		const key = JSON.stringify([ends, direction, strings(signal, ['protocol', 'protocolCustom', 'control', 'controlCustom', 'acquisition', 'acquisitionCustom'])]);
		return { edge, key };
	});
	const counts = new Map<string, number>();
	for (const { key } of links)
		counts.set(key, (counts.get(key) || 0) + 1);
	const existingSignalNets = unique([...byId.values()].flatMap(node => node.placed?.moduleNets || [])
		.filter(net => net.kind === 'signal')
		.map(net => text(net.name).toUpperCase())
		.filter(Boolean));
	const usedPrefixes = new Set<string>();
	const prefixByIndex = new Map<number, string>();
	const ambiguousIndexes = new Set<number>();
	for (const [index, { edge, key }] of links.entries()) {
		const repeated = counts.get(key)! > 1;
		const identity = repeated ? JSON.stringify([key, edge.id]) : key;
		const legacyPrefix = safeId('PB_SIG', identity);
		const legacyExists = existingSignalNets.some(name => name.startsWith(`${legacyPrefix}_`));
		if (repeated && !edge.id) {
			ambiguousIndexes.add(index);
			continue;
		}
		const a = (shortNames.get(edge.from) || edge.from).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
		const b = (shortNames.get(edge.to) || edge.to).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
		const ends = edge.direction === 'two-way' ? [a, b].sort() : [a, b];
		const shortPrefix = `${ends[0]}_${ends[1]}`;
		const base = legacyExists ? legacyPrefix : shortPrefix;
		let prefix = base;
		let suffix = 2;
		while (usedPrefixes.has(prefix))
			prefix = `${base}_${suffix++}`;
		usedPrefixes.add(prefix);
		prefixByIndex.set(index, prefix);
	}
	return links.map(({ edge, key }, index) => {
		const { from, to, direction, signal } = edge;
		const repeated = counts.get(key)! > 1;
		const identity = repeated ? JSON.stringify([key, edge.id]) : key;
		const id = safeId('LINK', identity);
		const netPrefix = prefixByIndex.get(index) || '';
		const port = { id, from, to, direction, signal, netPrefix, kind: 'interface' as const, directWire: false as const };
		if (ambiguousIndexes.has(index)) {
			warnings.push(`信号接口无法消歧：${from} → ${to}，请确认每个接口的唯一标识，不得自动合并`);
			return { ...port, netPrefix: '', existingNets: undefined };
		}
		const known = (nodeId: string) => unique((byId.get(nodeId)?.placed?.moduleNets || [])
			.filter(n => n.kind === 'signal' && n.name?.toUpperCase().startsWith(`${netPrefix}_`))
			.map(n => text(n.name).toUpperCase()));
		const a = known(from);
		const b = known(to);
		if (a.length && b.length && a.join('|') !== b.join('|'))
			warnings.push(`信号接口 ${from} → ${to} 已有两端线名不一致，需核对`);
		const existingNets = unique([...a, ...b]);
		return { ...port, existingNets: existingNets.length ? existingNets : undefined };
	});
}

function conditions(n: SemanticNode, calc: any) {
	const p = n.power;
	const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(finite) ? [v[0], v[1]] : undefined;
	const output = n.role === 'positive' || n.role === 'convert';
	const load = n.role === 'process' && p.processLoad !== false;
	return {
		capacity: {
			...(output ? { voltageV: p.outputVoltage, voltageMaxV: p.outputVoltageMax, currentA: p.outputCurrent, currentMaxA: p.outputCurrentMax, ratedW: p.ratedPower, maxW: p.maxPower } : {}),
			...(p.processOutputEnabled ? { outputW: p.processOutputPower } : {}),
		},
		demand: {
			...(load ? { ratedW: p.ratedPower, maxW: p.maxPower } : {}),
			...(finite(calc?.delivered) ? { downstreamW: calc.delivered } : {}),
			...(finite(calc?.required) ? { requiredInputW: calc.required } : {}),
		},
		calculated: { voltageV: pair(calc?.voltage), outputCurrentA: pair(calc?.current), availableW: pair(calc?.power), efficiencyPercent: pair(calc?.efficiency) },
	};
}

/** 纯函数，供编辑器与外部 Agent 共用；不读 EDA、不修改工程、不把画布坐标发送给模型。 */
export function buildPowerTreeIR(graph: FlowGraph, selectedNodeIds: string[] = [], calcById: Record<string, any> = {}) {
	const warnings: string[] = [];
	const grounds = groundDomains(graph);
	const owners = new Map<string, FlowNode | undefined>();
	for (const n of graph.nodes) {
		const id = text(n.binding?.pairedNegativeId);
		if (n.role === 'positive' && id)
			owners.set(id, owners.has(id) ? undefined : n);
	}
	const nodes = graph.nodes.map(n => semanticNode(n, grounds, n.role === 'negative' ? owners.get(n.id) : undefined));
	const byId = new Map(nodes.map(n => [n.id, n]));
	const edges = graph.edges.map(semanticEdge);
	const supply: SemanticEdge[] = [];
	const returns: SemanticEdge[] = [];
	const signalEdges: SemanticEdge[] = [];
	const isReturn = (id: string) => ['negative', 'ground'].includes(byId.get(id)!.role);
	for (const edge of edges) {
		if (!byId.has(edge.from) || !byId.has(edge.to)) {
			warnings.push(`连线引用未知节点：${edge.from} → ${edge.to}`);
			continue;
		}
		if (edge.layer === 'signal')
			signalEdges.push(edge);
		else if (isReturn(edge.to) || isReturn(edge.from))
			returns.push(edge);
		else
			supply.push(edge);
	}
	const shortNames = shortNodeNames(graph.nodes);
	const signals = signalInterfaces(signalEdges, byId, warnings, shortNames);
	const groundNames = new Set(['GND', 'AGND', 'DGND', 'PGND', 'VSS', '0V']);
	for (const n of nodes) {
		if (n.ground.net)
			groundNames.add(n.ground.net);
		else if (n.ground.candidates.length || n.binding?.gndNet)
			warnings.push(`${n.id}：参考地不明确，候选 ${n.ground.candidates.join('、') || '无'}，不得自动短接`);
	}
	const rails = supplyRails(byId, supply, groundNames, shortNames);
	const { issues, inputReturns } = inspectPorts(graph, byId, rails);
	const portIssues = [...issues].flatMap(([id, errors]) => errors.map(error => `${id}：${error}`));
	warnings.push(...portIssues);
	for (const rail of rails)
		warnings.push(...rail.issues.map(issue => `${rail.sourceId}：${issue}`));

	const tasks = unique(selectedNodeIds).flatMap((nodeId) => {
		const target = byId.get(nodeId);
		if (!target) {
			warnings.push(`所选节点不存在：${nodeId}`);
			return [];
		}
		const { ground, parts, placed, ...node } = target;
		const incoming = rails.filter(r => r.sinkIds.includes(nodeId));
		const outgoing = rails.filter(r => r.sourceId === nodeId);
		const adjacent = (edge: SemanticEdge) => edge.from === nodeId || edge.to === nodeId;
		const peerIds = unique(edges.filter(adjacent).flatMap(e => [e.from, e.to])).filter(id => id !== nodeId && byId.has(id));
		const ports = {
			inputs: incoming.map(r => ({ railId: r.id, net: r.net, peerId: r.sourceId })),
			inputReturn: inputReturns.get(nodeId) ?? null,
			outputs: outgoing.map(r => ({ railId: r.id, net: r.net, peerIds: r.sinkIds })),
			ground,
			signals: signals.filter(s => s.from === nodeId || s.to === nodeId),
			returns: returns.filter(adjacent).map(({ from, to }) => ({ from, to })),
		};
		const peers = peerIds.map((id) => {
			const peer = byId.get(id)!;
			return { id, role: peer.role, title: peer.title, groundNet: peer.ground.net, ...conditions(peer, calcById[id]) };
		});
		const unresolved = [...incoming, ...outgoing].flatMap(r => r.issues);
		unresolved.push(...(issues.get(nodeId) || []));
		if (ports.signals.some(s => !s.netPrefix))
			unresolved.push('信号接口无法消歧，请为每个并行接口指定唯一连线标识');
		if (!ground.net)
			unresolved.push(ground.candidates.length ? `请确认参考地：${ground.candidates.join('、')}，不得自动短接` : '未指定参考地，请确认，不可默认 GND');
		if (!isReturn(nodeId) && node.role !== 'positive' && !incoming.length && !node.binding?.vin)
			unresolved.push('缺少上游供电信息');
		if (!parts?.length && ['process', 'convert'].includes(node.role))
			unresolved.push('需确认器件选型与封装');
		if (placed?.moduleComplete === false)
			unresolved.push('已有关联模块未完成，补绘前核对实际器件和网络');
		const assumptions: string[] = [];
		if ((node.role === 'convert' || node.role === 'positive') && node.power.outputRipple === undefined)
			assumptions.push('缺省纹波 1% 仅供预算，不是已确认指标');
		if (node.role === 'convert' && !node.power.manualLossPowerMode && !node.power.conductionResistanceEnabled && node.power.outputEfficiency === undefined)
			assumptions.push('缺省效率 100% 仅供预算，不是已确认指标');
		if (node.role === 'process' && node.power.processLoad === false && node.power.filterRipple === undefined)
			assumptions.push('缺省滤波纹波 1% 仅供预算，不是已确认指标');
		if (node.role === 'process' && node.power.processLoad !== false && node.power.ratedPower === undefined && node.power.maxPower === undefined)
			unresolved.push('负载功耗未知，不能按零功耗设计');
		const constraints = ['仅设计目标节点；端口与对端共享同名网络，null 表示未决，禁止短接', '计算值用于预算，不能代替器件规格或已确认的设计条件'];
		if (node.pairedPositiveId)
			constraints.push(`共享连接器归属正极 ${node.pairedPositiveId}；负极不重复放件，不得代写正极`);
		else if (isReturn(nodeId) || node.binding?.portOnly)
			constraints.push('仅作网络端口或保留原手工绑定，不自动选型、不放置独立模块');
		else if (node.binding?.pairedNegativeId)
			constraints.push('共享连接器只放置一个主件，pinOut 接电源，pinGnd 接 gndNet');
		else if (node.role === 'positive')
			constraints.push('正极核心件可选，未明确选型时可只作供电端口');
		if (ports.inputReturn)
			constraints.push('inputReturn 必须使用 return 类型单独接引脚，禁止与本地参考地短接');
		if (ports.signals.length)
			constraints.push('信号为逻辑接口而非导线；按实际信号拆分为 netPrefix_线名（例如 _SCL）');
		return [{ nodeId, node, ports, peers, parts: parts || [], placed: placed || null, ...conditions(target, calcById[nodeId]), assumptions, constraints, unresolved: unique(unresolved) }];
	});
	return { format: 'power-tree-ir' as const, version: 1 as const, nodes, edges, rails, signals, grounds, tasks, warnings: unique(warnings), portIssues };
}

export type PowerTreeIR = ReturnType<typeof buildPowerTreeIR>;
export type NodeDesignTask = PowerTreeIR['tasks'][number];
export type SignalInterface = PowerTreeIR['signals'][number];
