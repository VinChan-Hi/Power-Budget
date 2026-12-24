/**
 * 电源预算 / PDF 导出
 *
 * 流程图由 iframe 提供结构化的节点/连线数据，宿主主线程用 pdf-lib 矢量绘制；
 * 固定使用日间配色，不随编辑器浅色/暗色主题变化。电源层与信号层合并到同一页：
 * 电源层 100% 显示，信号层以 35% 不透明度叠加在电源层下方。
 * 文字用 fontkit 取系统字体字形并绘制为矢量轮廓，
 * 避免 pdf-lib 对 CID-keyed CFF 字体的编码问题。
 * 节点绑定过的原理图图页通过 EDA 的 sch_ManufactureData.getExportDocumentFile
 * 逐页导出为原生 PDF 后合并。
 */
import type { PDFPage } from 'pdf-lib';
import type { ProjectSchematicEntry } from './engine';
import fontkit from '@pdf-lib/fontkit';
import { LineCapStyle, PDFDocument, rgb } from 'pdf-lib';
import { getProjectSchematicEntries } from './engine';

const E = () => eda as any;

export interface BoundPageRef {
	pageUuid?: string;
	pageName?: string;
	schematicUuid?: string;
	schematicName?: string;
}

export interface FlowVectorBoundingBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface FlowVectorCircuit extends BoundPageRef {
	primitiveIds?: string[];
	bbox?: FlowVectorBoundingBox;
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
	circuit?: FlowVectorCircuit;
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
	/** 当前流程图联动板子的名称，用于原理图页左上角的返回按钮 */
	boardName?: string;
}

interface ResolvedPage {
	pageUuid: string;
	pageName: string;
	schematicUuid: string;
	schematicName: string;
	boardName: string;
}

interface FlowFonts {
	normal: any;
	bold: any;
	cache: Map<string, { path: string; width: number }>;
}

interface PdfFontGroup {
	label: string;
	normal: string[];
	bold: string[];
}

const PDF_FONT_GROUPS: PdfFontGroup[] = [
	{ label: '思源黑体', normal: ['SourceHanSansCN-Normal.otf'], bold: ['SourceHanSansCN-Bold.otf'] },
	{ label: 'HarmonyOS Sans SC', normal: ['HarmonyOS_Sans_SC_Regular.ttf', 'HarmonyOS_Sans_SC.ttf'], bold: ['HarmonyOS_Sans_SC_Bold.ttf'] },
	{ label: '等线', normal: ['Deng.ttf'], bold: ['Dengb.ttf'] },
	{ label: '宋体/黑体', normal: ['simsun.ttc'], bold: ['simhei.ttf'] },
	{ label: '苹方', normal: ['PingFang.ttc'], bold: ['PingFang.ttc'] },
	{ label: 'Hiragino Sans GB', normal: ['Hiragino Sans GB.ttc'], bold: ['Hiragino Sans GB.ttc'] },
	{ label: '华文黑体', normal: ['STHeiti Light.ttc'], bold: ['STHeiti Medium.ttc'] },
	{ label: 'Noto Sans CJK', normal: ['NotoSansCJK-Regular.ttc'], bold: ['NotoSansCJK-Bold.ttc'] },
	{ label: 'Noto Sans SC', normal: ['NotoSansSC-Regular.otf'], bold: ['NotoSansSC-Bold.otf'] },
];

interface PageContext {
	page: PDFPage;
	originX: number;
	originTop: number;
	scale: number;
	fonts: FlowFonts;
}

interface FlowPageLayout {
	page: PDFPage;
	originX: number;
	originTop: number;
	scale: number;
}

interface FlowNodeLinkTarget {
	node: FlowVectorNode;
	nodeIndex: number;
	page: ResolvedPage;
	target?: {
		page: PDFPage;
		rect?: [number, number, number, number];
	};
}

const VIEW_WIDTH = 1920;
const VIEW_HEIGHT = 1244;
const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN_X = 24;
const CONTENT_TOP = PAGE_HEIGHT - 36;
const CONTENT_BOTTOM = 22;
const HEADER_BASELINE = PAGE_HEIGHT - 22;
/** EDA 原理图导出 PDF：1 个 10mil 坐标单位 = 0.72pt；图框距 PDF 页左边/下边 3.24pt */
const SCHEMATIC_PDF_SCALE = 0.72;
const SCHEMATIC_PDF_MARGIN = 3.24;
const SCHEMATIC_PDF_TOP_MARGIN = 4.53;

function hexColor(hex: string) {
	const value = Number.parseInt(hex.replace('#', ''), 16);
	return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

/** PDF 流程图固定日间色板，不读取编辑器的浅色/暗色主题。 */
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
	boardButtonFill: hexColor('#ffffff'),
	boardButtonBorder: hexColor('#c8963f'),
	boardButtonText: hexColor('#7a5a22'),
	legendLine: hexColor('#000000'),
};

/** 导出图层叠加设置：电源层 100% 显示，信号层 35% 显示。 */
const LAYER_OPACITY = {
	power: 1,
	signal: 0.35,
} as const;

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

function normalizeLocalPath(value: string): string {
	return String(value || '').replace(/\\/g, '/').replace(/\/+/g, '/');
}

async function getPdfFontDirectories(): Promise<string[]> {
	const directories = new Set<string>();
	const add = (directory: string) => {
		const normalized = normalizeLocalPath(directory).replace(/\/+$/, '');
		if (normalized)
			directories.add(normalized);
	};
	let documents = '';
	try {
		documents = normalizeLocalPath(String(await E().sys_FileSystem.getDocumentsPath() || ''));
	}
	catch {
		documents = '';
	}
	const windowsProfile = documents.match(/^([A-Z]:\/Users\/[^/]+)/i);
	const macHome = documents.match(/^(\/Users\/[^/]+)/);
	const linuxHome = documents.match(/^(\/home\/[^/]+)/);
	if (windowsProfile)
		add(`${windowsProfile[1]}/AppData/Local/Microsoft/Windows/Fonts`);
	if (macHome)
		add(`${macHome[1]}/Library/Fonts`);
	if (linuxHome) {
		add(`${linuxHome[1]}/.local/share/fonts`);
		add(`${linuxHome[1]}/.fonts`);
	}
	for (const directory of [
		'C:/Windows/Fonts',
		'/Library/Fonts',
		'/System/Library/Fonts',
		'/System/Library/Fonts/Supplemental',
		'/usr/share/fonts',
		'/usr/local/share/fonts',
		'/usr/share/fonts/opentype/noto',
		'/usr/share/fonts/truetype/noto',
		'/usr/share/fonts/noto-cjk',
		'/usr/share/fonts/google-noto-cjk',
	])
		add(directory);
	return [...directories];
}

function toFontFileUrl(filePath: string): string {
	const encoded = encodeURI(normalizeLocalPath(filePath));
	return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

function selectPdfFontFace(font: any, weight: 'normal' | 'bold'): any {
	if (!font)
		return undefined;
	if (!Array.isArray(font.fonts))
		return font;
	const faces = font.fonts.filter((face: any) => face && typeof face.layout === 'function');
	if (!faces.length)
		return undefined;
	// TTC（如苹方、Noto CJK）可能包含多地区字面，优先选择简体中文字面。
	const simplifiedFaces = faces.filter((face: any) => /(?:^|[\s_-])(?:sc|cn|gb)(?:$|[\s_-])|sc(?=[-\s]|$)|cn(?=[-\s]|$)/i
		.test(`${face.familyName || ''} ${face.fullName || ''} ${face.postscriptName || ''}`));
	const candidates = simplifiedFaces.length ? simplifiedFaces : faces;
	const styles = weight === 'bold'
		? ['bold', 'semibold', 'demibold', 'heavy', 'black']
		: ['regular', 'normal', 'book', 'roman', 'medium', 'light'];
	for (const style of styles) {
		const stylePattern = new RegExp(`(?:^|[^a-z])${style}(?:[^a-z]|$)`, 'i');
		const matched = candidates.find((face: any) => stylePattern.test(`${face.subfamilyName || ''} ${face.fullName || ''} ${face.postscriptName || ''}`));
		if (matched)
			return matched;
	}
	return candidates[0];
}

async function fetchPdfFontFile(filePath: string): Promise<Uint8Array | undefined> {
	try {
		const response = await E().sys_ClientUrl.request(toFontFileUrl(filePath), 'GET');
		if (!response || (typeof response.status === 'number' && (response.status < 200 || response.status >= 300)))
			return undefined;
		const buffer = await response.arrayBuffer();
		if (!buffer || buffer.byteLength < 1024)
			return undefined;
		return new Uint8Array(buffer);
	}
	catch {
		return undefined;
	}
}

async function loadPdfFontFromFiles(fileNames: string[], directories: string[], weight: 'normal' | 'bold'): Promise<any> {
	for (const directory of directories) {
		for (const fileName of fileNames) {
			const bytes = await fetchPdfFontFile(`${directory}/${fileName}`);
			if (!bytes)
				continue;
			try {
				const font = selectPdfFontFace((fontkit as any).create(bytes), weight);
				if (font && typeof font.layout === 'function' && font.unitsPerEm)
					return font;
			}
			catch {
				// 字体文件损坏或格式不受支持时继续尝试下一个候选。
			}
		}
	}
	return undefined;
}

async function loadFlowFonts(): Promise<FlowFonts> {
	const directories = await getPdfFontDirectories();
	for (const group of PDF_FONT_GROUPS) {
		const [normal, bold] = await Promise.all([
			loadPdfFontFromFiles(group.normal, directories, 'normal'),
			loadPdfFontFromFiles(group.bold, directories, 'bold'),
		]);
		if (normal && bold) {
			return {
				normal,
				bold,
				cache: new Map(),
			};
		}
	}
	throw new Error('未找到可用于 PDF 导出的系统字体。请安装思源黑体 CN 或 HarmonyOS Sans SC，并确认已开启扩展外部交互权限。');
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

function drawEdge(context: PageContext, edge: FlowVectorEdge, opacity = 1): void {
	const points = Array.isArray(edge.points) ? edge.points.filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y)) : [];
	if (points.length < 2)
		return;
	const dashed = edge.layer === 'signal';
	const path = points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
	context.page.drawSvgPath(path, {
		x: context.originX,
		y: context.originTop,
		scale: context.scale,
		borderColor: COLORS.wire,
		borderWidth: 2.2,
		borderOpacity: opacity,
		borderLineCap: dashed ? LineCapStyle.Butt : LineCapStyle.Round,
		borderDashArray: dashed ? [8, 5] : undefined,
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
			opacity,
		});
	};
	drawArrow(points[points.length - 1], points[points.length - 2]);
	if (edge.direction === 'two-way')
		drawArrow(points[0], points[1]);
}

function drawLayerLegend(page: PDFPage, fonts: FlowFonts, rightX: number, baselineY: number): void {
	const size = 11;
	const sampleWidth = 24;
	const labelGap = 4;
	const entryGap = 12;
	const entries = [
		{ label: '电源：', dashed: false },
		{ label: '信号：', dashed: true },
	];
	const widths = entries.map(entry => outlineText(fonts, 'bold', entry.label, size).width + labelGap + sampleWidth);
	const totalWidth = widths.reduce((sum, width) => sum + width, 0) + entryGap * (entries.length - 1);
	let x = rightX - totalWidth;
	// 与文字视觉中线对齐（线段在字中，不在下方）。
	const y = baselineY + size * 0.315;
	entries.forEach((entry, index) => {
		if (index)
			x += entryGap;
		x += drawOutlineAt(page, fonts, entry.label, x, baselineY, size, 'bold', COLORS.layerTag);
		x += labelGap;
		page.drawLine({
			start: { x, y },
			end: { x: x + sampleWidth, y },
			thickness: 1.7,
			color: COLORS.legendLine,
			dashArray: entry.dashed ? [4.5, 3.5] : undefined,
		});
		x += sampleWidth;
	});
}

function drawFlowchartPage(pdf: PDFDocument, flow: FlowVectorData, fonts: FlowFonts): FlowPageLayout {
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
	const paperRight = VIEW_WIDTH - 16;
	const paperBottom = VIEW_HEIGHT - 12;
	const paperPath = `M 20 12 H ${paperRight - 4} Q ${paperRight} 12 ${paperRight} 16 V ${paperBottom - 4} Q ${paperRight} ${paperBottom} ${paperRight - 4} ${paperBottom} H 20 Q 16 ${paperBottom} 16 ${paperBottom - 4} V 16 Q 16 12 20 12 Z`;

	const title = fitText(flow.title || '流程图', contentWidth * 0.6, 12, fonts, 'bold');
	drawOutlineAt(page, fonts, title, MARGIN_X, HEADER_BASELINE, 12, 'bold', COLORS.title);
	drawLayerLegend(page, fonts, PAGE_WIDTH - MARGIN_X, HEADER_BASELINE);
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
	page.drawSvgPath(paperPath, {
		x: originX,
		y: originTop,
		scale,
		color: COLORS.paper,
		borderColor: COLORS.paperEdge,
		borderWidth: 4,
		borderOpacity: 0.4,
	});
	for (let x = 30; x <= VIEW_WIDTH - 30; x += 15)
		page.drawLine({ start: { x: px(x), y: py(12) }, end: { x: px(x), y: py(VIEW_HEIGHT - 12) }, thickness: scale, color: COLORS.grid });
	for (let y = 15; y <= VIEW_HEIGHT - 25; y += 15)
		page.drawLine({ start: { x: px(16), y: py(y) }, end: { x: px(VIEW_WIDTH - 16), y: py(y) }, thickness: scale, color: COLORS.grid });

	const nodes = Array.isArray(flow.nodes) ? flow.nodes : [];
	const edges = Array.isArray(flow.edges) ? flow.edges : [];
	// 先画 35% 的信号层，再画 100% 的电源层，避免半透明信号线盖住电源线。
	for (const layer of ['signal', 'power'] as const) {
		for (const edge of edges) {
			const edgeLayer = edge.layer === 'signal' ? 'signal' : 'power';
			if (edgeLayer === layer)
				drawEdge(context, edge, LAYER_OPACITY[layer]);
		}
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
		drawTextAt(context, flow.caption, 42, VIEW_HEIGHT - 37, 10, 'bold', COLORS.caption);
	return { page, originX, originTop, scale };
}

function readSchematicPageSize(pageInfo: any): { width: number; height: number } | undefined {
	const block = pageInfo?.titleBlockData;
	const width = Number(block?.Width?.value ?? block?.Width);
	const height = Number(block?.Height?.value ?? block?.Height);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
		return undefined;
	return { width, height };
}

function isBoundingBox(value: any): value is FlowVectorBoundingBox {
	if (!value || typeof value !== 'object')
		return false;
	const minX = Number(value.minX);
	const minY = Number(value.minY);
	const maxX = Number(value.maxX);
	const maxY = Number(value.maxY);
	return Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)
		&& maxX > minX && maxY > minY;
}

/**
 * 原理图 bbox（10mil 单位，Y 向上）转换为 EDA 导出 PDF 页的坐标（pt，Y 向上）。
 * 已验证 A4 与 1655×1170 页：换算比例 0.72pt/单位，页边距左/下 3.24pt、上 4.53pt。
 */
function bboxToPdfRect(bbox: FlowVectorBoundingBox, pageSize: { width: number; height: number }, page: PDFPage): [number, number, number, number] | undefined {
	try {
		if (page.getRotation().angle !== 0)
			return undefined;
	}
	catch {
		// 无法读取旋转信息时继续
	}
	const pageWidth = page.getWidth();
	const pageHeight = page.getHeight();
	const frameWidth = pageSize.width * SCHEMATIC_PDF_SCALE;
	const frameHeight = pageSize.height * SCHEMATIC_PDF_SCALE;
	const left = (pageWidth - frameWidth) / 2;
	const topMargin = pageHeight - frameHeight - SCHEMATIC_PDF_MARGIN;
	if (left < -1 || left > 20 || Math.abs(topMargin - SCHEMATIC_PDF_TOP_MARGIN) > 2)
		return undefined;
	const padding = 10;
	const minX = Math.max(0, bbox.minX - padding);
	const minY = Math.max(0, bbox.minY - padding);
	const maxX = Math.min(pageSize.width, bbox.maxX + padding);
	const maxY = Math.min(pageSize.height, bbox.maxY + padding);
	if (!(maxX > minX && maxY > minY))
		return undefined;
	const x1 = left + minX * SCHEMATIC_PDF_SCALE;
	const y1 = SCHEMATIC_PDF_MARGIN + minY * SCHEMATIC_PDF_SCALE;
	const x2 = left + maxX * SCHEMATIC_PDF_SCALE;
	const y2 = SCHEMATIC_PDF_MARGIN + maxY * SCHEMATIC_PDF_SCALE;
	if (!(x2 > x1 && y2 > y1))
		return undefined;
	return [x1, y1, x2, y2];
}

function flowNodePdfRect(layout: FlowPageLayout, node: FlowVectorNode): [number, number, number, number] | undefined {
	const defaults = roleLayout(node.role);
	const width = numeric(node.width, defaults.width);
	const height = numeric(node.height, defaults.height);
	const x = numeric(node.x, 0);
	const y = numeric(node.y, 0);
	if (!(width > 0 && height > 0))
		return undefined;
	const left = layout.originX + x * layout.scale;
	const right = layout.originX + (x + width) * layout.scale;
	const top = layout.originTop - y * layout.scale;
	const bottom = layout.originTop - (y + height) * layout.scale;
	const x1 = Math.max(0, left);
	const x2 = Math.min(layout.page.getWidth(), right);
	const y1 = Math.max(0, bottom);
	const y2 = Math.min(layout.page.getHeight(), top);
	if (!(x2 > x1 && y2 > y1))
		return undefined;
	return [x1, y1, x2, y2];
}

function addNodeLink(
	pdf: PDFDocument,
	sourcePage: PDFPage,
	rect: [number, number, number, number],
	targetPage: PDFPage,
	targetRect?: [number, number, number, number],
): void {
	const destination = targetRect
		? [targetPage.ref, 'FitR', targetRect[0], targetRect[1], targetRect[2], targetRect[3]]
		: [targetPage.ref, 'Fit'];
	const annotation = pdf.context.obj({
		Type: 'Annot',
		Subtype: 'Link',
		Rect: [rect[0], rect[1], rect[2], rect[3]],
		Border: [0, 0, 0],
		H: 'I',
		P: sourcePage.ref,
		A: {
			Type: 'Action',
			S: 'GoTo',
			D: destination,
		},
	});
	const ref = pdf.context.register(annotation);
	sourcePage.node.addAnnot(ref);
}

function addBackToFlowLink(pdf: PDFDocument, sourcePage: PDFPage, rect: [number, number, number, number], targetPage: PDFPage): void {
	const annotation = pdf.context.obj({
		Type: 'Annot',
		Subtype: 'Link',
		Rect: [rect[0], rect[1], rect[2], rect[3]],
		Border: [0, 0, 0],
		H: 'I',
		P: sourcePage.ref,
		Contents: '返回流程图',
		A: {
			Type: 'Action',
			S: 'GoTo',
			D: [targetPage.ref, 'Fit'],
		},
	});
	const ref = pdf.context.register(annotation);
	sourcePage.node.addAnnot(ref);
}

const SCHEMATIC_BOARD_BUTTON = {
	marginX: 0,
	marginTop: 0,
	height: 24,
	paddingX: 10,
	fontSize: 11,
	maxLabelWidth: 300,
} as const;

/** 原理图页左上角的可点击板名按钮：点击回到 PDF 首页（流程图页）。 */
function drawSchematicBoardButton(pdf: PDFDocument, page: PDFPage, homePage: PDFPage, boardName: string, fonts: FlowFonts): void {
	const rawName = String(boardName || '').trim().replace(/\s+/g, ' ') || '返回流程图';
	const { marginX, marginTop, height, paddingX, fontSize, maxLabelWidth } = SCHEMATIC_BOARD_BUTTON;
	const fitted = fitText(rawName, maxLabelWidth, fontSize, fonts, 'bold');
	const label = `[ ${fitted} ]`;
	const textWidth = outlineText(fonts, 'bold', label, fontSize).width;
	const width = Math.max(66, Math.ceil(textWidth) + paddingX * 2);
	const topY = page.getHeight() - marginTop;
	const bottomY = topY - height;
	page.drawRectangle({
		x: marginX,
		y: bottomY,
		width,
		height,
		color: COLORS.boardButtonFill,
		borderColor: COLORS.boardButtonBorder,
		borderWidth: 1,
	});
	drawOutlineAt(page, fonts, label, marginX + (width - textWidth) / 2, bottomY + height / 2 - fontSize * 0.315, fontSize, 'bold', COLORS.boardButtonText);
	addBackToFlowLink(pdf, page, [marginX, bottomY, marginX + width, topY], homePage);
}

/** 把单个绑定引用解析成当前工程内的图页 */
function resolveBoundPage(entries: ProjectSchematicEntry[], ref: BoundPageRef): ResolvedPage | undefined {
	if (ref.pageUuid) {
		for (const entry of entries) {
			const page = entry.pages.find(item => item.uuid === ref.pageUuid);
			if (page) {
				return {
					pageUuid: page.uuid,
					pageName: page.name,
					schematicUuid: entry.uuid,
					schematicName: entry.name,
					boardName: entry.boardName || '',
				};
			}
		}
		return undefined;
	}
	if (ref.schematicUuid) {
		const entry = entries.find(item => item.uuid === ref.schematicUuid);
		if (!entry)
			return undefined;
		const page = ref.pageName
			? entry.pages.find(item => item.name === ref.pageName)
			: (entry.pages.length === 1 ? entry.pages[0] : undefined);
		if (page) {
			return {
				pageUuid: page.uuid,
				pageName: page.name,
				schematicUuid: entry.uuid,
				schematicName: entry.name,
				boardName: entry.boardName || '',
			};
		}
		return undefined;
	}
	if (!ref.schematicName)
		return undefined;
	for (const entry of entries) {
		if (entry.name !== ref.schematicName)
			continue;
		const page = ref.pageName
			? entry.pages.find(item => item.name === ref.pageName)
			: (entry.pages.length === 1 ? entry.pages[0] : undefined);
		if (page) {
			return {
				pageUuid: page.uuid,
				pageName: page.name,
				schematicUuid: entry.uuid,
				schematicName: entry.name,
				boardName: entry.boardName || '',
			};
		}
	}
	return undefined;
}

/** 把节点绑定信息解析成当前工程内的图页，工程外的引用会被跳过 */
function resolveBoundPages(entries: ProjectSchematicEntry[], refs: BoundPageRef[]): { resolved: ResolvedPage[]; skipped: string[] } {
	const resolved: ResolvedPage[] = [];
	const skipped: string[] = [];
	const seen = new Set<string>();
	for (const ref of Array.isArray(refs) ? refs : []) {
		if (!ref || typeof ref !== 'object')
			continue;
		const match = resolveBoundPage(entries, ref);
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

async function exportSchematicPagePdf(page: ResolvedPage, nodes: FlowVectorNode[]): Promise<{
	bytes: Uint8Array;
	pageSize?: { width: number; height: number };
	bboxes: Map<FlowVectorNode, FlowVectorBoundingBox>;
}> {
	const api = E();
	const tabId = await api.dmt_EditorControl.openDocument(page.pageUuid);
	if (tabId)
		await api.dmt_EditorControl.waitForDocumentReady(tabId);
	let pageSize: { width: number; height: number } | undefined;
	const bboxes = new Map<FlowVectorNode, FlowVectorBoundingBox>();
	if (nodes.length) {
		try {
			const pageInfo = await api.dmt_Schematic?.getCurrentSchematicPageInfo?.();
			pageSize = readSchematicPageSize(pageInfo);
		}
		catch {
			pageSize = undefined;
		}
		for (const node of nodes) {
			const ids = node.circuit?.primitiveIds;
			if (!Array.isArray(ids) || !ids.length)
				continue;
			try {
				const bbox = await api.sch_Primitive.getPrimitivesBBox(ids);
				if (isBoundingBox(bbox))
					bboxes.set(node, bbox);
			}
			catch {
				// 图元缺失或不在当前图页时改用整页跳转
			}
		}
	}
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
	return { bytes, pageSize, bboxes };
}

export async function exportFlowchartPdf(params: PdfExportParams): Promise<{
	ok: boolean;
	fileName: string;
	flowchartPages: number;
	schematicPages: number;
	totalBoundPages: number;
	nodeLinks: number;
	skipped: string[];
	warnings: string[];
	bytes?: number;
	error?: string;
}> {
	const api = E();
	const { entries } = await getProjectSchematicEntries();
	const requested = resolveBoundPages(entries, Array.isArray(params.pages) ? params.pages : []);
	const resolved: ResolvedPage[] = [...requested.resolved];
	const skipped = [...requested.skipped];
	const warnings: string[] = [];
	const resolvedByPage = new Map<string, ResolvedPage>();
	for (const page of resolved)
		resolvedByPage.set(page.pageUuid, page);
	const flow = params.flow && typeof params.flow === 'object' ? params.flow : undefined;
	const nodeLinkTargets: FlowNodeLinkTarget[] = [];
	if (flow) {
		const nodes = Array.isArray(flow.nodes) ? flow.nodes : [];
		for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
			const node = nodes[nodeIndex];
			const circuit = node?.circuit;
			if (!circuit || !Array.isArray(circuit.primitiveIds) || !circuit.primitiveIds.length)
				continue;
			const page = resolveBoundPage(entries, circuit);
			if (!page) {
				warnings.push(`节点「${node.title || '未命名'}」绑定的原理图不在当前工程中，PDF 点击跳转已跳过`);
				continue;
			}
			if (!resolvedByPage.has(page.pageUuid)) {
				resolvedByPage.set(page.pageUuid, page);
				resolved.push(page);
			}
			nodeLinkTargets.push({ node, nodeIndex, page });
		}
	}
	const nodeTargetsByPage = new Map<string, FlowNodeLinkTarget[]>();
	for (const target of nodeLinkTargets) {
		const list = nodeTargetsByPage.get(target.page.pageUuid) || [];
		list.push(target);
		nodeTargetsByPage.set(target.page.pageUuid, list);
	}
	const pdf = await PDFDocument.create();
	const fonts = await loadFlowFonts();
	const flowLayouts: FlowPageLayout[] = [];
	if (flow)
		flowLayouts.push(drawFlowchartPage(pdf, flow, fonts));
	const homePage = flowLayouts[0]?.page;
	const activeBoardName = String(params.boardName || '').trim();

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
				const targets = nodeTargetsByPage.get(page.pageUuid) || [];
				const { bytes, pageSize, bboxes } = await exportSchematicPagePdf(page, targets.map(target => target.node));
				const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
				const copied = await pdf.copyPages(source, source.getPageIndices());
				copied.forEach(item => pdf.addPage(item));
				schematicPages += 1;
				if (homePage) {
					for (const item of copied)
						drawSchematicBoardButton(pdf, item, homePage, activeBoardName || page.boardName || page.schematicName, fonts);
				}
				const targetPage = copied[0];
				if (targetPage) {
					for (const target of targets) {
						target.target = { page: targetPage };
						const storedBbox = target.node.circuit?.bbox;
						const bbox = bboxes.get(target.node) || (isBoundingBox(storedBbox) ? storedBbox : undefined);
						if (bbox && pageSize) {
							const rect = bboxToPdfRect(bbox, pageSize, targetPage);
							if (rect)
								target.target.rect = rect;
						}
					}
				}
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

	const orderedLinks = [...nodeLinkTargets].sort((a, b) => {
		const aGround = a.node.role === 'ground' ? 0 : 1;
		const bGround = b.node.role === 'ground' ? 0 : 1;
		return aGround - bGround || a.nodeIndex - b.nodeIndex;
	});
	const linkedNodeSet = new Set<FlowVectorNode>();
	for (const layout of flowLayouts) {
		for (const target of orderedLinks) {
			if (!target.target)
				continue;
			const rect = flowNodePdfRect(layout, target.node);
			if (!rect)
				continue;
			addNodeLink(pdf, layout.page, rect, target.target.page, target.target.rect);
			linkedNodeSet.add(target.node);
		}
	}
	const nodeLinks = linkedNodeSet.size;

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
			flowchartPages: flow ? 1 : 0,
			schematicPages,
			totalBoundPages: resolved.length,
			nodeLinks,
			skipped,
			warnings,
		};
	}

	return {
		ok: true,
		fileName,
		flowchartPages: flow ? 1 : 0,
		schematicPages,
		totalBoundPages: resolved.length,
		nodeLinks,
		skipped,
		warnings,
		bytes: bytes.length,
	};
}
