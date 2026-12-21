import type { FlowNode } from './types';

// 自动网络名只保留人能读懂的短词：去掉 MAIN/AUX 等修饰，去掉保护/端子等长词尾。
// 同一张图里短名重复时按节点 id 稳定加 _2、_3；已有旧长名的网络不会在这里改名。
const TOKEN_ALIASES: Record<string, string> = {
	MAIN: '', AUX: '', EXTERNAL: '', BATTERY: '', BATT: '',
	INPUT: 'IN', OUTPUT: 'OUT', PROTECTION: 'PROTECT', PROTECT: 'PROTECT',
	TERMINAL: 'OUT', CONNECTOR: 'CONN',
	CURRENT: 'I', AMPLIFIER: 'AMP',
	INFILT: 'FILTER', INPROT: 'PROTECT', OUTFILT: 'OUT_FILTER',
	VOLTAGE: 'V', REGULATOR: 'REG',
};

const RESERVED_GROUND = new Set(['GND', 'AGND', 'DGND', 'PGND', 'VSS', '0V']);

export function shortNodeBase(node: Pick<FlowNode, 'id' | 'role'>): string {
	if (node.role === 'positive')
		return 'PWR';
	if (node.role === 'negative')
		return 'NEG';
	if (node.role === 'ground')
		return 'GND';
	const tokens = String(node.id || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
	const parts: string[] = [];
	for (const token of tokens) {
		if (token in TOKEN_ALIASES) {
			const alias = TOKEN_ALIASES[token];
			if (alias)
				parts.push(alias);
			continue;
		}
		parts.push(token.slice(0, 12));
	}
	// output_terminal → OUT + OUT → OUT；input_filter → IN_FILTER 等保留可读性。
	const deduped: string[] = [];
	for (const part of parts) {
		if (part && deduped[deduped.length - 1] !== part)
			deduped.push(part);
	}
	const label = deduped.join('_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 24).replace(/_+$/g, '');
	return label || 'NODE';
}

export function shortNodeNames(nodes: FlowNode[]): Map<string, string> {
	const sorted = [...nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	const counts = new Map<string, number>();
	const used = new Set<string>();
	const names = new Map<string, string>();
	for (const node of sorted) {
		const base = shortNodeBase(node);
		const count = (counts.get(base) || 0) + 1;
		counts.set(base, count);
		let name = count === 1 ? base : `${base}_${count}`;
		// 防止与自定义地/旧网络重名；只改自动名，不触碰已有显式名。
		if (RESERVED_GROUND.has(name) && node.role !== 'ground')
			name = `${name}_PWR`;
		while (used.has(name))
			name = `${name}_2`;
		used.add(name);
		names.set(node.id, name);
	}
	return names;
}
