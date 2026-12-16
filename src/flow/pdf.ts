/**
 * 电源预算 / PDF 导出
 *
 * 流程图由 iframe 提供结构化的节点/连线数据，宿主主线程用 pdf-lib 矢量绘制，
 * 并按电源层、信号层各生成一页；文字用 fontkit 取思源黑体字形并绘制为矢量轮廓，
 * 避免 pdf-lib 对 CID-keyed CFF 字体的编码问题。
 * 节点绑定过的原理图图页通过 EDA 的 sch_ManufactureData.getExportDocumentFile
 * 逐页导出为原生 PDF 后合并。
 */
import fontkit from '@pdf-lib/fontkit';
import { LineCapStyle, PDFDocument, rgb } from 'pdf-lib';
import type { PDFPage } from 'pdf-lib';
import { getProjectSchematicEntries } from './engine';
import type { ProjectSchematicEntry } from './engine';

const E = () => eda as any;

export interface BoundPageRef {
	pageUuid?: string;
	pageName?: string;
	schematicUuid?: string;
	schematicName?: string;
}

export interface FlowVectorNode {
	id?: string;
	role?: string;
	title?: string;
	description?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	status?: string;
	bound?: boolean;
}

export interface FlowVectorEdge {
	from?: string;
	to?: string;
	layer?: string;
	direction?: string;
	points?: Array<{ x: number; y: number }>;
}

export interface FlowVectorData {
	title?: string;
	caption?: string;
	nodes?: FlowVectorNode[];
	edges?: FlowVectorEdge[];
}

export interface PdfExportParams {
	fileName?: string;
	flow?: FlowVectorData;
	pages?: BoundPageRef[];
}

interface ResolvedPage {
	pageUuid: string;
	pageName: string;
	schematicUuid: string;
	schematicName: string;
}

interface FlowFonts {
	normal: any;
	bold: any;
	cache: Map<string, { path: string; width: number }>;
}

interface PageContext {
	page: PDFPage;
	originX: number;
	originTop: number;
	scale: number;
	fonts: FlowFonts;
}

const VIEW_WIDTH = 1080;
const VIEW_HEIGHT = 700;
const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN_X = 24;
const CONTENT_TOP = PAGE_HEIGHT - 36;
const CONTENT_BOTTOM = 22;
const HEADER_BASELINE = PAGE_HEIGHT - 22;

function hexColor(hex: string) {
	const value = Number.parseInt(hex.replace('#', ''), 16);
	return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

const COLORS = {
	paper: hexColor('#fffcf6'),
	paperOuter: hexColor('#f7f3e8'),
	paperEdge: hexColor('#d6a64f'),
	grid: hexColor('#efe8d8'),
	card: hexColor('#fffdf8'),
	nodeStroke: hexColor('#8c98a8'),
	title: hexColor('#2c3949'),
	meta: hexColor('#8490a0'),
	wire: hexColor('#59616b'),
	arrow: hexColor('#26384a'),
	complete: hexColor('#45be8a'),
	pending: hexColor('#e2ad4b'),
	failed: hexColor('#e05a5a'),
	groundFill: hexColor('#d6a64f'),
	groundStroke: hexColor('#b59456'),
	groundLabel: hexColor('#777777'),
	icon: hexColor('#23282f'),
	caption: hexColor('#858585'),
	headerRule: hexColor('#e4dccd'),
	layerTag: hexColor('#9a7430'),
};

const ROLE_LAYOUT: Record<string, { width: number; height: number; titleX: number; titleY: number }> = {
	positive: { width: 105, height: 30, titleX: 64, titleY: 20 },
	convert: { width: 135, height: 45, titleX: 67.5, titleY: 27 },
	process: { width: 135, height: 60, titleX: 67.5, titleY: 35 },
	negative: { width: 105, height: 30, titleX: 64, titleY: 20 },
	ground: { width: 165, height: 90, titleX: 15, titleY: 22 },
};

function roleLayout(role?: string) {
	return ROLE_LAYOUT[role || ''] || ROLE_LAYOUT.process;
}

function numeric(value: unknown, fallback: number): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function nodeShapePath(role: string | undefined, width: number, height: number): string {
	switch (role) {
		case 'positive':
			return `M 6 0 H ${width - 6} Q ${width} 0 ${width} 6 V ${height} H 0 V 6 Q 0 0 6 0 Z`;
		case 'negative':
			return `M 0 0 H ${width} V ${height - 6} Q ${width} ${height} ${width - 6} ${height} H 6 Q 0 ${height} 0 ${height - 6} Z`;
		case 'convert': {
			const tip = Math.min(15, width / 3, height / 3);
			return `M 0 ${height / 2} L ${tip} 0 H ${width - tip} L ${width} ${height / 2} L ${width - tip} ${height} H ${tip} Z`;
		}
		case 'ground':
			return roundedRectPath(width, height, 10);
		default:
			return `M 0 0 H ${width} V ${height} H 0 Z`;
	}
}

function roundedRectPath(width: number, height: number, radius: number): string {
	const r = Math.min(radius, width / 2, height / 2);
	return `M ${r} 0 H ${width - r} Q ${width} 0 ${width} ${r} V ${height - r} Q ${width} ${height} ${width - r} ${height} H ${r} Q 0 ${height} 0 ${height - r} V ${r} Q 0 0 ${r} 0 Z`;
}

function outlineText(fonts: FlowFonts, weight: 'normal' | 'bold', text: string, size: number): { path: string; width: number } {
	const clean = String(text ?? '').replace(/[\r\n\t]+/g, ' ');
	if (!clean)
		return { path: '', width: 0 };
	const key = `${weight}|${size}|${clean}`;
	const cached = fonts.cache.get(key);
	if (cached)
		return cached;
	const font = weight === 'bold' ? fonts.bold : fonts.normal;
	const layout = font.layout(clean);
	const scale = size / font.unitsPerEm;
	const parts: string[] = [];
	let cursor = 0;
	for (let index = 0; index < layout.glyphs.length; index++) {
		const glyph = layout.glyphs[index];
		const position = layout.positions[index] || {};
		const offsetX = position.xOffset || 0;
		const offsetY = position.yOffset || 0;
		for (const command of glyph.path.commands) {
			if (command.command === 'closePath') {
				parts.push('Z');
				continue;
			}
			const name = command.command === 'moveTo'
				? 'M'
				: command.command === 'lineTo'
					? 'L'
					: command.command === 'quadraticCurveTo'
						? 'Q'
						: command.command === 'bezierCurveTo' ? 'C' : null;
			if (!name)
				continue;
			const points: number[] = [];
			for (let arg = 0; arg < command.args.length; arg += 2)
				points.push((cursor + offsetX + command.args[arg]) * scale, -(offsetY + command.args[arg + 1]) * scale);
			parts.push(`${name} ${points.join(' ')}`);
		}
		cursor += position.xAdvance || glyph.advanceWidth || 0;
	}
	const measured = { path: parts.join(' '), width: cursor * scale };
	fonts.cache.set(key, measured);
	return measured;
}

function fitText(text: string, maxWidth: number, size: number, fonts: FlowFonts, weight: 'normal' | 'bold'): string {
	if (outlineText(fonts, weight, text, size).width <= maxWidth)
		return text;
	let fitted = text;
	while (fitted.length > 1 && outlineText(fonts, weight, `${fitted}…`, size).width > maxWidth)
		fitted = fitted.slice(0, -1);
	return `${fitted}…`;
}

function drawOutlineAt(
	page: PDFPage,
	fonts: FlowFonts,
	text: string,
	x: number,
	baselineY: number,
	size: number,
	weight: 'normal' | 'bold',
	color: ReturnType<typeof rgb>,
	anchor: 'start' | 'middle' | 'end' = 'start',
): number {
	const outlined = outlineText(fonts, weight, text, size);
	if (!outlined.path)
		return 0;
	const drawX = anchor === 'middle' ? x - outlined.width / 2 : anchor === 'end' ? x - outlined.width : x;
	page.drawSvgPath(outlined.path, { x: drawX, y: baselineY, color });
	return outlined.width;
}

async function loadFlowFonts(): Promise<FlowFonts> {
	const fileSystem = E().sys_FileSystem;
	const readFont = async (path: string): Promise<Uint8Array> => {
		let file: any;
		try {
			file = await fileSystem.getExtensionFile(path);
		}
		catch {
			file = undefined;
		}
		if (!file) {
			try {
				file = await fileSystem.getExtensionFile(`/${path}`);
			}
			catch {
				file = undefined;
			}
		}
		if (!file)
			throw new Error(`无法读取扩展字体文件：${path}`);
		return new Uint8Array(await file.arrayBuffer());
	};
	const [normalBytes, boldBytes] = await Promise.all([
		readFont('font/SourceHanSansCN-Normal.otf'),
		readFont('font/SourceHanSansCN-Bold.otf'),
	]);
	return {
		normal: (fontkit as any).create(normalBytes),
		bold: (fontkit as any).create(boldBytes),
		cache: new Map(),
	};
}

function sanitizeFileName(name: string): string {
	return String(name || 'flowchart.pdf').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'flowchart.pdf';
}

function statusColor(status?: string) {
	return status === 'complete' ? COLORS.complete : status === 'failed' ? COLORS.failed : COLORS.pending;
}

function drawTextAt(
	context: PageContext,
	text: string | undefined,
	svgX: number,
	svgY: number,
	fontSize: number,
	weight: 'normal' | 'bold',
	color: ReturnType<typeof rgb>,
	anchor: 'start' | 'middle' = 'start',
): void {
	if (!text)
		return;
	const scaledSize = fontSize * context.scale;
	const outlined = outlineText(context.fonts, weight, text, scaledSize);
	if (!outlined.path)
		return;
	let x = context.originX + svgX * context.scale;
	if (anchor === 'middle')
		x -= outlined.width / 2;
	context.page.drawSvgPath(outlined.path, {
		x,
		y: context.originTop - svgY * context.scale,
		color,
	});
}

function drawStatusDot(context: PageContext, node: FlowVectorNode, width: number, height: number): void {
	const role = node.role || 'process';
	let cx = width - 12;
	let cy = 12;
	if (role === 'positive' || role === 'negative') {
		cx = 14;
		cy = 15;
	}
	else if (role === 'convert') {
		cx = width - 20;
		cy = height / 2;
	}
	else if (role === 'ground') {
		cx = 16;
		cy = 16;
	}
	const x = numeric(node.x, 0);
	const y = numeric(node.y, 0);
	context.page.drawEllipse({
		x: context.originX + (x + cx) * context.scale,
		y: context.originTop - (y + cy) * context.scale,
		xScale: 5 * context.scale,
		yScale: 5 * context.scale,
		color: statusColor(node.status),
		borderColor: COLORS.card,
		borderWidth: 2 * context.scale,
	});
}

function drawPortIcon(context: PageContext, node: FlowVectorNode): void {
	const x = numeric(node.x, 0) + 14;
	const y = numeric(node.y, 0) + 15;
	const px = context.originX + x * context.scale;
	const py = context.originTop - y * context.scale;
	const radius = 6.5 * context.scale;
	context.page.drawEllipse({
		x: px,
		y: py,
		xScale: radius,
		yScale: radius,
		borderColor: COLORS.icon,
		borderWidth: 1.5 * context.scale,
	});
	context.page.drawLine({
		start: { x: px - 4 * context.scale, y: py },
		end: { x: px + 4 * context.scale, y: py },
		thickness: 1.5 * context.scale,
		color: COLORS.icon,
		lineCap: LineCapStyle.Round,
	});
	if (node.role === 'positive') {
		context.page.drawLine({
			start: { x: px, y: py - 4 * context.scale },
			end: { x: px, y: py + 4 * context.scale },
			thickness: 1.5 * context.scale,
			color: COLORS.icon,
			lineCap: LineCapStyle.Round,
		});
	}
}

function drawGroundNode(context: PageContext, node: FlowVectorNode): void {
	const layout = roleLayout('ground');
	const width = numeric(node.width, layout.width);
	const height = numeric(node.height, layout.height);
	const x = numeric(node.x, 0);
	const y = numeric(node.y, 0);
	context.page.drawSvgPath(roundedRectPath(width, height, 10), {
		x: context.originX + x * context.scale,
		y: context.originTop - y * context.scale,
		scale: context.scale,
		color: COLORS.groundFill,
		opacity: 0x18 / 255,
		borderColor: COLORS.groundStroke,
		borderWidth: 1.4,
		borderOpacity: 1,
		borderDashArray: [6, 5],
	});
	drawTextAt(context, node.title || '地网络', x + 15, y + height - 8, 13, 'bold', COLORS.groundLabel);
	if (node.description)
		drawTextAt(context, node.description, x + 15, y + 38, 11, 'normal', COLORS.meta);
	if (node.bound)
		drawStatusDot(context, node, width, height);
}

function drawFlowNode(context: PageContext, node: FlowVectorNode): void {
	const layout = roleLayout(node.role);
	const width = numeric(node.width, layout.width);
	const height = numeric(node.height, layout.height);
	const x = numeric(node.x, 0);
	const y = numeric(node.y, 0);
	context.page.drawSvgPath(nodeShapePath(node.role, width, height), {
		x: context.originX + x * context.scale,
		y: context.originTop - y * context.scale,
		scale: context.scale,
		color: COLORS.card,
		borderColor: COLORS.nodeStroke,
		borderWidth: 1.5,
	});
	drawTextAt(context, node.title, x + layout.titleX, y + layout.titleY, 15, 'bold', COLORS.title, 'middle');
	if (node.description && node.role !== 'positive' && node.role !== 'negative')
		drawTextAt(context, node.description, x + layout.titleX, y + layout.titleY + 17, 11, 'normal', COLORS.meta, 'middle');
	if (node.bound)
		drawStatusDot(context, node, width, height);
	else if (node.role === 'positive' || node.role === 'negative')
		drawPortIcon(context, node);
}

function drawEdge(context: PageContext, edge: FlowVectorEdge): void {
	const points = Array.isArray(edge.points) ? edge.points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y)) : [];
	if (points.length < 2)
		return;
	const path = points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
	context.page.drawSvgPath(path, {
		x: context.originX,
		y: context.originTop,
		scale: context.scale,
		borderColor: COLORS.wire,
		borderWidth: 2.2,
		borderLineCap: LineCapStyle.Round,
	});
	const drawArrow = (tip: { x: number; y: number }, from: { x: number; y: number }): void => {
		const dx = tip.x - from.x;
		const dy = tip.y - from.y;
		const length = Math.hypot(dx, dy);
		if (!length)
			return;
		const ux = dx / length;
		const uy = dy / length;
		const baseX = tip.x - ux * 12.32;
		const baseY = tip.y - uy * 12.32;
		const tipX = tip.x + ux * 3.08;
		const tipY = tip.y + uy * 3.08;
		const perpX = -uy;
		const perpY = ux;
		const half = 7.7;
		const arrowPath = `M ${tipX} ${tipY} L ${baseX + perpX * half} ${baseY + perpY * half} L ${baseX - perpX * half} ${baseY - perpY * half} Z`;
		context.page.drawSvgPath(arrowPath, {
			x: context.originX,
			y: context.originTop,
			scale: context.scale,
			color: COLORS.arrow,
		});
	};
	drawArrow(points[points.length - 1], points[points.length - 2]);
	if (edge.direction === 'two-way')
		drawArrow(points[0], points[1]);
}

function drawFlowchartPage(pdf: PDFDocument, flow: FlowVectorData, layer: 'power' | 'signal', fonts: FlowFonts): void {
	const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	const contentWidth = PAGE_WIDTH - MARGIN_X * 2;
	const contentHeight = CONTENT_TOP - CONTENT_BOTTOM;
	const scale = Math.min(contentWidth / VIEW_WIDTH, contentHeight / VIEW_HEIGHT);
	const flowWidth = VIEW_WIDTH * scale;
	const flowHeight = VIEW_HEIGHT * scale;
	const originX = MARGIN_X + (contentWidth - flowWidth) / 2;
	const originTop = CONTENT_TOP - (contentHeight - flowHeight) / 2;
	const context: PageContext = { page, originX, originTop, scale, fonts };
	const px = (x: number) => originX + x * scale;
	const py = (y: number) => originTop - y * scale;

	const title = fitText(flow.title || '流程图', contentWidth * 0.6, 12, fonts, 'bold');
	drawOutlineAt(page, fonts, title, MARGIN_X, HEADER_BASELINE, 12, 'bold', COLORS.title);
	const layerLabel = layer === 'power' ? '电源层' : '信号层';
	drawOutlineAt(page, fonts, layerLabel, PAGE_WIDTH - MARGIN_X, HEADER_BASELINE, 11, 'bold', COLORS.layerTag, 'end');
	page.drawLine({
		start: { x: MARGIN_X, y: PAGE_HEIGHT - 30 },
		end: { x: PAGE_WIDTH - MARGIN_X, y: PAGE_HEIGHT - 30 },
		thickness: 0.6,
		color: COLORS.headerRule,
	});

	page.drawRectangle({
		x: originX,
		y: py(VIEW_HEIGHT),
		width: flowWidth,
		height: flowHeight,
		color: COLORS.paperOuter,
	});
	page.drawSvgPath('M 20 12 H 1060 Q 1064 12 1064 16 V 684 Q 1064 688 1060 688 H 20 Q 16 688 16 684 V 16 Q 16 12 20 12 Z', {
		x: originX,
		y: originTop,
		scale,
		color: COLORS.paper,
		borderColor: COLORS.paperEdge,
		borderWidth: 4,
		borderOpacity: 0.4,
	});
	for (let x = 30; x <= 1050; x += 15)
		page.drawLine({ start: { x: px(x), y: py(12) }, end: { x: px(x), y: py(688) }, thickness: scale, color: COLORS.grid });
	for (let y = 15; y <= 675; y += 15)
		page.drawLine({ start: { x: px(16), y: py(y) }, end: { x: px(1064), y: py(y) }, thickness: scale, color: COLORS.grid });

	const nodes = Array.isArray(flow.nodes) ? flow.nodes : [];
	const edges = Array.isArray(flow.edges) ? flow.edges : [];
	for (const edge of edges) {
		if ((edge.layer || 'power') === layer)
			drawEdge(context, edge);
	}
	for (const node of nodes) {
		if (node?.role === 'ground')
			drawGroundNode(context, node);
	}
	for (const node of nodes) {
		if (node && node.role !== 'ground')
			drawFlowNode(context, node);
	}
	if (flow.caption)
	drawTextAt(context, flow.caption, 42, 663, 10, 'bold', COLORS.caption);
}

/** 把节点绑定信息解析成当前工程内的图页，工程外的引用会被跳过 */
function resolveBoundPages(entries: ProjectSchematicEntry[], refs: BoundPageRef[]): { resolved: ResolvedPage[]; skipped: string[] } {
	const resolved: ResolvedPage[] = [];
	const skipped: string[] = [];
	const seen = new Set<string>();

	const locate = (ref: BoundPageRef): ResolvedPage | undefined => {
		if (ref.pageUuid) {
			for (const entry of entries) {
				const page = entry.pages.find(item => item.uuid === ref.pageUuid);
				if (page) {
					return {
						pageUuid: page.uuid,
						pageName: page.name,
						schematicUuid: entry.uuid,
						schematicName: entry.name,
					};
				}
			}
		}
		const bySchematic = entries.filter(entry => (ref.schematicUuid && entry.uuid === ref.schematicUuid) || (!ref.schematicUuid && ref.schematicName && entry.name === ref.schematicName));
		const candidates = bySchematic.length ? bySchematic : entries.filter(entry => ref.schematicName && entry.name === ref.schematicName);
		for (const entry of candidates) {
			const page = ref.pageName
				? entry.pages.find(item => item.name === ref.pageName)
				: (entry.pages.length === 1 ? entry.pages[0] : undefined);
			if (page) {
				return {
					pageUuid: page.uuid,
					pageName: page.name,
					schematicUuid: entry.uuid,
					schematicName: entry.name,
				};
			}
		}
		return undefined;
	};

	for (const ref of Array.isArray(refs) ? refs : []) {
		if (!ref || typeof ref !== 'object')
			continue;
		const match = locate(ref);
		if (!match) {
			skipped.push(`${ref.schematicName || ref.schematicUuid || '未知原理图'}/${ref.pageName || ref.pageUuid || '未知图页'}`);
			continue;
		}
		if (seen.has(match.pageUuid))
			continue;
		seen.add(match.pageUuid);
		resolved.push(match);
	}
	return { resolved, skipped };
}

async function exportSchematicPagePdf(page: ResolvedPage): Promise<Uint8Array> {
	const api = E();
	const tabId = await api.dmt_EditorControl.openDocument(page.pageUuid);
	if (tabId)
		await api.dmt_EditorControl.waitForDocumentReady(tabId);
	const file = await api.sch_ManufactureData.getExportDocumentFile(
		`${page.schematicName}-${page.pageName}`,
		'PDF',
		undefined,
		'Current Schematic Page',
	);
	if (!file)
		throw new Error('未返回 PDF 文件');
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46)
		throw new Error('返回内容不是有效的 PDF');
	return bytes;
}

export async function exportFlowchartPdf(params: PdfExportParams): Promise<{
	ok: boolean;
	fileName: string;
	flowchartPages: number;
	schematicPages: number;
	totalBoundPages: number;
	skipped: string[];
	warnings: string[];
	bytes?: number;
	error?: string;
}> {
	const api = E();
	const { entries } = await getProjectSchematicEntries();
	const { resolved, skipped } = resolveBoundPages(entries, Array.isArray(params.pages) ? params.pages : []);
	const warnings: string[] = [];
	const pdf = await PDFDocument.create();
	const flow = params.flow && typeof params.flow === 'object' ? params.flow : undefined;
	const fonts = await loadFlowFonts();
	if (flow) {
		drawFlowchartPage(pdf, flow, 'power', fonts);
		drawFlowchartPage(pdf, flow, 'signal', fonts);
	}

	let previousDocumentUuid: string | undefined;
	try {
		const current = await api.dmt_SelectControl?.getCurrentDocumentInfo?.();
		previousDocumentUuid = current?.uuid ? String(current.uuid) : undefined;
	}
	catch {
		previousDocumentUuid = undefined;
	}

	let schematicPages = 0;
	try {
		for (const page of resolved) {
			try {
				const bytes = await exportSchematicPagePdf(page);
				const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
				const copied = await pdf.copyPages(source, source.getPageIndices());
				copied.forEach(item => pdf.addPage(item));
				schematicPages += 1;
			}
			catch (error) {
				warnings.push(`原理图 ${page.schematicName}/${page.pageName} 导出失败：${String((error as Error).message || error)}`);
			}
		}
	}
	finally {
		if (previousDocumentUuid) {
			try {
				const tabId = await api.dmt_EditorControl.openDocument(previousDocumentUuid);
				if (tabId)
					await api.dmt_EditorControl.waitForDocumentReady(tabId);
			}
			catch {
				// 恢复原文档失败不影响导出结果
			}
		}
	}

	if (pdf.getPageCount() === 0)
		throw new Error('没有可导出的内容');

	const rawName = sanitizeFileName(params.fileName || 'flowchart.pdf');
	const fileName = /\.pdf$/i.test(rawName) ? rawName : `${rawName}.pdf`;
	pdf.setTitle(fileName.replace(/\.pdf$/i, ''));
	pdf.setCreator('Power Budget');
	const bytes = await pdf.save();
	try {
		await api.sys_FileSystem.saveFile(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), fileName);
	}
	catch (error) {
		return {
			ok: false,
			error: String((error as Error).message || error),
			fileName,
			flowchartPages: flow ? 2 : 0,
			schematicPages,
			totalBoundPages: resolved.length,
			skipped,
			warnings,
		};
	}

	return {
		ok: true,
		fileName,
		flowchartPages: flow ? 2 : 0,
		schematicPages,
		totalBoundPages: resolved.length,
		skipped,
		warnings,
		bytes: bytes.length,
	};
}
