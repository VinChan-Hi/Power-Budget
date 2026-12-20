import type { RoutedTrace } from './circuit-router';
import type { FlowCircuitBinding, FlowModuleNet } from './types';

type Box = NonNullable<FlowCircuitBinding['bbox']>;
type Report = NonNullable<FlowCircuitBinding['drawingReview']>;

interface DrawingPlan {
	frame: Box;
	sheet: Box;
	parts: Array<{ id: string; box: Box }>;
	nets: FlowModuleNet[];
	lines: RoutedTrace[];
	reused: number;
}

const inside = (b: Box, area: Box) => b.minX >= area.minX && b.minY >= area.minY && b.maxX <= area.maxX && b.maxY <= area.maxY;
const intersects = (a: Box, b: Box) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

function report(status: Report['status'], issues: string[]): Report {
	return { status, issues, checkedAt: new Date().toISOString(), basis: '依据本次几何与路由计划，未读回所有图元，不能替代真实网表/DRC。' };
}

export function unknownDrawingReview(reason: string): Report {
	return report('unknown', [reason]);
}

/** 图面可读性提示，不替代写入前的碰撞拦截或独立的电气检查。 */
export function reviewDrawing({ frame, sheet, parts, nets, lines, reused }: DrawingPlan): Report {
	const issues = new Set<string>();
	if (!inside(frame, sheet))
		issues.add('模块位于图框外，打印或导出前请调整图框或模块位置。');
	for (const [i, part] of parts.entries()) {
		if (!inside(part.box, frame))
			issues.add(`${part.id} 超出模块框。`);
		for (let j = 0; j < i; j++) {
			if (intersects(part.box, parts[j].box))
				issues.add(`${part.id} 与 ${parts[j].id} 的符号边界重叠，请核对器件与文字。`);
		}
	}
	const sizes = new Map(nets.map(n => [n.name, n.pins.length]));
	const labels: Box[] = [];
	const segments: Array<{ name: string; box: Box }> = [];
	let short = 0;
	let fallback = 0;
	let winding = 0;
	for (const { name, line, refs, direct } of lines) {
		if (!direct && (sizes.get(name) || 0) > 1)
			fallback++;
		if (line.length < 2) {
			issues.add(`${name} 缺少有效线段。`);
			continue;
		}
		let bends = 0;
		for (let i = 1; i < line.length; i++) {
			const [x, y] = line[i - 1];
			const [u, v] = line[i];
			const box = { minX: Math.min(x, u), maxX: Math.max(x, u), minY: Math.min(y, v), maxY: Math.max(y, v) };
			if (!inside(box, frame) || (x === u) === (y === v))
				issues.add(`${name} 存在越界、零长或非正交线段。`);
			if (i === 1) {
				// SourceWire.add 把网名放在首段中点；只检查锚点过近，不推断渲染文字宽度。
				if (Math.abs(x - u) + Math.abs(y - v) < 20)
					short++;
				const mx = (x + u) / 2;
				const my = (y + v) / 2;
				const label = { minX: mx - 4, maxX: mx + 4, minY: my - 4, maxY: my + 4 };
				if (labels.some(b => intersects(label, b)))
					issues.add('部分网名锚点相距不足，请检查文字是否重叠。');
				labels.push(label);
			}
			else if ((line[i - 2][0] === x) !== (x === u)) {
				bends++;
			}
			if (segments.some(s => s.name !== name && intersects(s.box, box)))
				issues.add('不同网络的线段相交，请检查交叉处。');
			segments.push({ name, box });
			for (const p of parts) {
				if ((i === 1 && refs[0]?.startsWith(`${p.id}.`)) || (i === line.length - 1 && refs[1]?.startsWith(`${p.id}.`)))
					continue;
				if (intersects(box, p.box))
					issues.add(`${name} 经过 ${p.id} 的符号边界。`);
			}
		}
		if (bends > 4)
			winding++;
	}
	if (short)
		issues.add(`${short} 处首段不足 20 个坐标单位，请检查网名空间。`);
	if (fallback)
		issues.add(`${fallback} 个多端点网络引脚使用具名短线，建议核对可读性及同名连接。`);
	if (winding)
		issues.add(`${winding} 条走线超过 4 次转弯，建议简化。`);
	const status = issues.size ? 'warning' : !lines.length || reused ? 'unknown' : 'pass';
	if (reused)
		issues.add(`复用了 ${reused} 个已接线端点，旧线未重新规划，需人工复核。`);
	else if (!lines.length)
		issues.add('仅核对器件布局，尚无本次布线可核验。');
	return report(status, [...issues]);
}
