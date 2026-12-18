/**
 * sample/*.powerbudget.json 示例的纯数据自检：
 * - 导出格式、节点/边引用、图层方向、画布边界、地容器几何等。
 * 运行：node scripts/sample-selftest.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const dir = path.join(root, 'sample');
const allowedRoles = new Set(['positive', 'convert', 'process', 'ground', 'negative']);
const failures = [];
if (!fs.existsSync(dir)) {
	console.error('sample folder is missing');
	process.exit(1);
}
const files = fs.readdirSync(dir).filter(name => name.endsWith('.powerbudget.json')).sort();
const expectedFiles = [
	'01-5V电机与单片机.powerbudget.json',
	'02-STM32-5V转3.3V.powerbudget.json',
	'03-2400W-ACDC电源树.powerbudget.json',
	'04-PMIC多路供电.powerbudget.json',
	'05-小车电源树.powerbudget.json',
	'06-具身智能48V多路降压.powerbudget.json',
	'07-全3.3V模块供电.powerbudget.json',
];
if (files.length !== expectedFiles.length || expectedFiles.some(name => !files.includes(name)))
	failures.push(`expected the seven Chinese-named sample files, got ${files.join(', ')}`);
const graphs = new Map();

for (const file of files) {
	const label = `sample/${file}`;
	let payload;
	try {
		payload = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
	}
	catch (error) {
		failures.push(`${label}: invalid JSON: ${error.message}`);
		continue;
	}
	if (payload.format !== 'power-budget-flow' || payload.version !== 2)
		failures.push(`${label}: expected power-budget-flow v2`);
	if (payload.document?.boardBinding)
		failures.push(`${label}: portable sample must not include a project boardBinding`);
	const nodes = payload.graph?.nodes;
	const edges = payload.graph?.edges;
	graphs.set(file, payload.graph);
	if (!Array.isArray(nodes) || !nodes.length || !Array.isArray(edges))
		failures.push(`${label}: graph nodes/edges missing`);
	if (!Array.isArray(nodes))
		continue;
	const byId = new Map();
	for (const node of nodes) {
		if (!node || typeof node.id !== 'string' || byId.has(node.id))
			failures.push(`${label}: duplicate or missing node id ${node?.id}`);
		byId.set(node.id, node);
		if (!allowedRoles.has(node.role))
			failures.push(`${label}: ${node.id} invalid role ${node.role}`);
		if (![node.x, node.y, node.width, node.height].every(Number.isFinite))
			failures.push(`${label}: ${node.id} missing position/size`);
		if (node.x < 0 || node.y < 0 || node.x + node.width > 1920 || node.y + node.height > 1244)
			failures.push(`${label}: ${node.id} outside 1920x1244 canvas`);
		if (node.binding?.circuit || node.binding?.name || node.binding?.libraryUuid)
			failures.push(`${label}: portable sample ${node.id} should not carry schematic/device bindings`);
	}
	const groundNodes = nodes.filter(node => node.role === 'ground');
	const returningGrounds = groundNodes.filter(area => edges.some(edge => edge.layer === 'power'
		&& edge.from === area.id && byId.get(edge.to)?.role === 'negative'));
	const insideReturningGround = node => returningGrounds.some(area => node.x < area.x + area.width
		&& node.x + node.width > area.x && node.y < area.y + area.height && node.y + node.height > area.y);
	for (const area of groundNodes) {
		const members = nodes.filter(node => node.role !== 'ground'
			&& node.x < area.x + area.width && node.x + node.width > area.x
			&& node.y < area.y + area.height && node.y + node.height > area.y);
		if (!members.length)
			failures.push(`${label}: ground container ${area.id} contains no non-ground node`);
	}
	for (const edge of edges) {
		const from = byId.get(edge.from);
		const to = byId.get(edge.to);
		if (!from || !to) {
			failures.push(`${label}: edge refers to missing node ${edge.from} -> ${edge.to}`);
			continue;
		}
		if ((from.role === 'ground' || to.role === 'ground')
			&& !(from.role === 'ground' && to.role === 'negative' && edge.layer === 'power'))
			failures.push(`${label}: only ground -> negative power return edges may touch a ground container (${edge.from} -> ${edge.to})`);
		if (edge.layer !== undefined && !['power', 'signal'].includes(edge.layer))
			failures.push(`${label}: invalid layer ${edge.layer}`);
		if (edge.layer !== 'signal' && edge.direction === 'two-way')
			failures.push(`${label}: power edge must be one-way (${edge.from} -> ${edge.to})`);
		if (edge.layer === 'signal' && edge.direction !== 'two-way' && edge.direction !== 'one-way')
			failures.push(`${label}: signal edge invalid direction (${edge.from} -> ${edge.to})`);
		if (!edge.geometry?.d || !Array.isArray(edge.geometry?.waypoints))
			failures.push(`${label}: edge missing geometry (${edge.from} -> ${edge.to})`);
	}
	for (const node of nodes) {
		if (node.role !== 'process')
			continue;
		const power = node.power || {};
		const load = power.processLoad !== false;
		const outputEnabled = Boolean(power.processOutputEnabled);
		const downstream = edges.filter(edge => edge.layer !== 'signal' && edge.from === node.id)
			.map(edge => byId.get(edge.to)).filter(Boolean);
		if (load && !outputEnabled) {
			if (downstream.some(target => target.role !== 'negative'))
				failures.push(`${label}: pure-load process ${node.id} must not feed downstream nodes`);
			if (!downstream.some(target => target.role === 'negative') && !insideReturningGround(node))
				failures.push(`${label}: pure-load process ${node.id} is not connected to negative or covered by a ground returning to negative`);
		}
		if (load && outputEnabled && !(Number(power.processOutputPower) > 0))
			failures.push(`${label}: PMIC-like process ${node.id} needs processOutputPower`);
	}
	console.log(`${file}: ${nodes.length} nodes, ${edges.length} edges, ${groundNodes.length} ground containers`);
}

function hasSignal(graph, from, to) {
	const edge = graph?.edges?.find(item => item.layer === 'signal' && item.from === from && item.to === to);
	return edge?.signal?.control === 'pwm' && edge?.signal?.acquisition === 'pwm-capture' && edge?.signal?.level === 3.3;
}
if (!hasSignal(graphs.get(expectedFiles[0]), 'mcu', 'motor'))
	failures.push('sample 01 must include PWM control and PWM input-capture on mcu -> motor');
if (!hasSignal(graphs.get(expectedFiles[4]), 'node-12', 'node-10'))
	failures.push('sample 05 must include PWM control and PWM input-capture on node-12 -> node-10');
const car = graphs.get(expectedFiles[4]);
const uartEdge = car?.edges?.find(edge => edge.id === 'connection-15' && edge.layer === 'signal');
if (!uartEdge || uartEdge.from !== 'node-9' || uartEdge.to !== 'node-12'
	|| uartEdge.direction !== 'two-way' || uartEdge.signal?.protocol !== 'uart')
	failures.push('sample 05 must mark upper PC <-> MCU as two-way UART');
const embodied = graphs.get(expectedFiles[5]);
const canEdge = embodied?.edges?.find(edge => edge.id === 's-brain-mcu' && edge.layer === 'signal');
if (embodied?.nodes?.filter(node => node.role === 'ground').length !== 3
	|| !canEdge || canEdge.direction !== 'two-way' || canEdge.signal?.protocol !== 'can')
	failures.push('sample 06 must include three ground containers and a two-way CAN brain <-> MCU signal');
const all3v3 = graphs.get(expectedFiles[6]);
const all3v3Ground = all3v3?.nodes?.find(node => node.role === 'ground');
const all3v3Loads = all3v3?.nodes?.filter(node => node.role === 'process' && node.power?.processLoad) || [];
if (!all3v3 || all3v3.nodes.length !== 14 || all3v3.edges.length !== 12
	|| all3v3.nodes.filter(node => node.role === 'ground').length !== 1
	|| all3v3Loads.length !== 8 || !all3v3Ground
	|| !all3v3Loads.every(load => load.x < all3v3Ground.x + all3v3Ground.width && load.x + load.width > all3v3Ground.x
		&& load.y < all3v3Ground.y + all3v3Ground.height && load.y + load.height > all3v3Ground.y)
	|| !all3v3.edges.some(edge => edge.layer === 'power' && edge.from === all3v3Ground.id && edge.to === 'neg')
	|| all3v3.nodes.find(node => node.id === 'buck33')?.power?.outputVoltage !== 3.3)
	failures.push('sample 07 must be a 14-node all-3.3V network with 8 loads inside GND and a GND -> negative return edge');

if (failures.length) {
	console.error(`SAMPLE SELFTEST FAILED (${failures.length})`);
	for (const failure of failures)
		console.error(` - ${failure}`);
	process.exit(1);
}
console.log(`SAMPLE SELFTEST PASSED (${files.length} files)`);
