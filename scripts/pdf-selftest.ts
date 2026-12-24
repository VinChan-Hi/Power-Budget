import fs from 'node:fs';
import path from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportFlowchartPdf } from '../src/flow/pdf';

const calls: any[] = [];
const projectInfo = {
	uuid: 'proj-1',
	friendlyName: 'Test Project',
	data: [
		{
			itemType: 'Board',
			name: 'Board1',
			schematic: {
				uuid: 'sch-1',
				name: 'Schematic1',
				page: [
					{ uuid: 'page-1', name: 'P1' },
					{ uuid: 'page-2', name: 'P2' },
				],
			},
		},
		{
			itemType: 'Schematic',
			uuid: 'sch-2',
			name: 'Schematic2',
			page: [{ uuid: 'page-3', name: 'P3' }],
		},
	],
};

async function makePdf(pages: number, width: number, height: number): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let index = 0; index < pages; index++)
		doc.addPage([width, height]);
	return doc.save();
}

let savedBlob: Blob | undefined;
let savedFileName = '';
let currentPage = 'page-1';
const pageUnits: Record<string, [number, number]> = {
	'page-1': [1655, 1170],
	'page-2': [1655, 1170],
	'page-3': [1170, 825],
};
const pagePdfSizes: Record<string, [number, number]> = {
	'page-1': [1198.08, 850.17],
	'page-2': [1198.08, 850.17],
	'page-3': [848.88, 601.77],
};
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: async () => projectInfo },
	dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'original-page' }) },
	dmt_EditorControl: {
		openDocument: async (uuid: string) => {
			calls.push(['open', uuid]);
			currentPage = uuid;
			return 'tab';
		},
		waitForDocumentReady: async () => true,
	},
	dmt_Schematic: {
		getCurrentSchematicPageInfo: async () => {
			const [width, height] = pageUnits[currentPage] || [1655, 1170];
			return { name: 'P1', titleBlockData: { Width: { value: width }, Height: { value: height }, Size: { value: 'A4' } } };
		},
	},
	sch_Primitive: {
		getPrimitivesBBox: async (ids: string[]) => {
			if (!Array.isArray(ids) || ids.includes('missing'))
				return undefined;
			if (currentPage === 'page-1')
				return { minX: 100, minY: 200, maxX: 300, maxY: 400 };
			if (currentPage === 'page-2')
				return { minX: 50, minY: 60, maxX: 250, maxY: 180 };
			if (currentPage === 'page-3')
				return { minX: 200, minY: 300, maxX: 500, maxY: 600 };
			return undefined;
		},
	},
	sch_ManufactureData: {
		getExportDocumentFile: async (name: string, type: string, params: any, object: string) => {
			calls.push(['export', name, type, object]);
			const [width, height] = pagePdfSizes[currentPage] || [1198.08, 850.17];
			const bytes = await makePdf(2, width, height);
			return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
		},
	},
	sys_ClientUrl: {
		request: async (uri: string) => {
			const fileName = decodeURIComponent(String(uri || '').split('/').pop() || '');
			if (fileName === 'SourceHanSansCN-Normal.otf' || fileName === 'SourceHanSansCN-Bold.otf') {
				const bytes = fs.readFileSync(path.join(process.cwd(), 'font', fileName));
				return { status: 200, ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
			}
			throw new Error('Failed to fetch');
		},
	},
	sys_FileSystem: {
		getDocumentsPath: async () => 'C:/Users/pb-test/Documents',
		saveFile: async (blob: Blob, fileName: string) => {
			savedBlob = blob;
			savedFileName = fileName;
		},
	},
};

const result = await exportFlowchartPdf({
	fileName: '测试导出.pdf',
	boardName: 'Board1',
	flow: {
		title: '测试流程图',
		caption: 'POWER BUDGET · FLOWCHART',
		nodes: [
			{
				id: 'n1', role: 'positive', title: '动力电池', x: 80, y: 80, width: 105, height: 30, status: 'complete', bound: true,
				circuit: { primitiveIds: ['n1'], pageUuid: 'page-1', pageName: 'P1', schematicUuid: 'sch-1', schematicName: 'Schematic1' },
			},
			{
				id: 'n2', role: 'process', title: '主控处理', description: 'MCU 控制', x: 300, y: 80, width: 135, height: 60, status: 'pending', bound: true,
				circuit: { primitiveIds: ['n2'], pageUuid: 'page-2', pageName: 'P2', schematicUuid: 'sch-1', schematicName: 'Schematic1' },
			},
			{ id: 'n3', role: 'convert', title: 'DC-DC', x: 80, y: 200, width: 135, height: 45, status: 'pending', bound: false },
			{ id: 'n4', role: 'negative', title: '负极回流', x: 300, y: 200, width: 105, height: 30, status: 'failed', bound: false },
			{
				id: 'g1', role: 'ground', title: 'GND', x: 520, y: 380, width: 165, height: 90, bound: true,
				circuit: { primitiveIds: ['g1'], pageUuid: 'page-3', pageName: 'P3', schematicUuid: 'sch-2', schematicName: 'Schematic2' },
			},
			{
				id: 'n5', role: 'process', title: '无区域节点', x: 600, y: 80, width: 135, height: 60, status: 'pending', bound: true,
				circuit: { primitiveIds: ['missing'], pageUuid: 'page-1', pageName: 'P1', schematicUuid: 'sch-1', schematicName: 'Schematic1' },
			},
		],
		edges: [
			{ from: 'n1', to: 'n2', layer: 'power', direction: 'one-way', points: [{ x: 185, y: 95 }, { x: 300, y: 110 }] },
			{ from: 'n2', to: 'n4', layer: 'signal', direction: 'two-way', points: [{ x: 367.5, y: 140 }, { x: 367.5, y: 200 }] },
		],
	},
	pages: [
		{ pageUuid: 'page-1' },
		{ schematicUuid: 'sch-2', schematicName: 'Schematic2', pageName: 'P3' },
		{ pageUuid: 'page-999' },
		{ schematicName: 'Schematic1', pageName: 'P2' },
	],
});
if (!savedBlob)
	throw new Error('saveFile was not called');
const savedBytes = new Uint8Array(await savedBlob.arrayBuffer());
if (process.env.PDF_TEST_OUT)
	fs.writeFileSync(process.env.PDF_TEST_OUT, savedBytes);
const finalDoc = await PDFDocument.load(savedBytes);
const annotCounts = finalDoc.getPages().slice(0, 1).map(page => page.node.Annots()?.size() ?? 0);
if (result.flowchartPages !== 1 || finalDoc.getPageCount() !== 7)
	throw new Error(`流程图应合并为 1 页并接在原理图前，实际：${JSON.stringify({ flowchartPages: result.flowchartPages, pageCount: finalDoc.getPageCount() })}`);
if (result.nodeLinks !== 4 || annotCounts.some(count => count !== 4))
	throw new Error(`节点跳转链接数量不符合预期：${JSON.stringify({ nodeLinks: result.nodeLinks, annotCounts })}`);
const flowPage = finalDoc.getPage(0);
function decodePageContent(page: any): string {
	const contents = page.node.Contents();
	const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
	let text = '';
	for (const ref of refs) {
		const stream = finalDoc.context.lookup(ref);
		if (stream instanceof PDFRawStream)
			text += Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
	}
	return text;
}
const flowContent = decodePageContent(flowPage);
if (!flowContent)
	throw new Error('无法读取流程图页面内容流');
const extGState = flowPage.node.Resources()?.lookup(PDFName.of('ExtGState'), PDFDict);
if (!extGState)
	throw new Error('流程图页面缺少 ExtGState，无法验证图层透明度');
const gsAt = (index: number) => {
	const matches = [...flowContent.slice(0, index).matchAll(/\/(GS-[A-Za-z0-9]+) gs/g)];
	const name = matches.at(-1)?.[1];
	const state = name ? extGState.lookup(PDFName.of(name), PDFDict) : undefined;
	if (!state)
		throw new Error(`绘制位置 ${index} 前未找到透明度状态`);
	return {
		stroke: (state.lookup(PDFName.of('CA')) as any)?.asNumber?.(),
		fill: (state.lookup(PDFName.of('ca')) as any)?.asNumber?.(),
	};
};
const dashAt = (index: number) => [...flowContent.slice(0, index).matchAll(/\[([^\]]*)\] [\d.]+ d/g)].at(-1)?.[1] ?? '';
const signalLineIndex = flowContent.indexOf('367.5 140 m');
const powerLineIndex = flowContent.indexOf('185 95 m');
const signalLine = { ...gsAt(signalLineIndex), dash: dashAt(signalLineIndex) };
const powerLine = { ...gsAt(powerLineIndex), dash: dashAt(powerLineIndex) };
if (signalLine.stroke !== 0.35 || powerLine.stroke !== 1)
	throw new Error(`图层透明度不符合预期：${JSON.stringify({ signalLine, powerLine })}`);
if (signalLine.dash !== '8 5' || powerLine.dash !== '')
	throw new Error(`图层线型不符合预期：${JSON.stringify({ signalLine, powerLine })}`);
const alphaStates = extGState.entries().map(([, value]) => ({
	stroke: (value.lookup(PDFName.of('CA')) as any)?.asNumber?.(),
	fill: (value.lookup(PDFName.of('ca')) as any)?.asNumber?.(),
}));
if (!alphaStates.some(state => state.fill === 0.35) || !alphaStates.some(state => state.stroke === 0.35))
	throw new Error('信号层 35% 透明度未同时作用于连线和箭头');
const lightPaper = '1 0.9882352941176471 0.9647058823529412 rg';
const darkPaper = '0.058823529411764705 0.09411764705882353 0.1450980392156863 rg';
const darkNode = '0.18823529411764706 0.23137254901960785 0.2823529411764706 rg';
if (!flowContent.includes(lightPaper) || flowContent.includes(darkPaper) || flowContent.includes(darkNode))
	throw new Error('PDF 流程图未固定使用日间配色');
if (!flowContent.includes('367.5 140 m') || !flowContent.includes('185 95 m'))
	throw new Error('同一张流程图页面应同时绘制信号层与电源层连线');
const legendSamples = [...flowContent.matchAll(/(0 0 0 RG)\n1\.7 w\n(\[[^\]]*\] [\d.]+ d)\n([\d.]+) ([\d.]+) m\n(?:[\d.]+ \4 m\n)?([\d.]+) \4 l\nS/g)]
	.map(match => ({ color: match[1], dash: match[2], y: Number(match[4]), length: Number(match[5]) - Number(match[3]) }));
const solidLegend = legendSamples.some(sample => sample.dash === '[] 0 d' && Math.abs(sample.length - 24) < 0.01 && Math.abs(sample.y - 576.745) < 0.01);
const dashedLegend = legendSamples.some(sample => sample.dash === '[4.5 3.5] 0 d' && Math.abs(sample.length - 24) < 0.01 && Math.abs(sample.y - 576.745) < 0.01);
if (!solidLegend || !dashedLegend)
	throw new Error(`PDF 右上方缺少黑色实线/虚线图例，或线未与文字中线对齐：${JSON.stringify(legendSamples)}`);
const groundBorderIndex = flowContent.indexOf('0.7098039215686275 0.5803921568627451 0.33725490196078434 RG');
if (groundBorderIndex < 0 || flowContent.slice(groundBorderIndex, groundBorderIndex + 260).includes('[6 5]'))
	throw new Error('PDF 地网络容器描边应为实线');
const allAnnotCounts = finalDoc.getPages().map(page => page.node.Annots()?.size() ?? 0);
if (JSON.stringify(allAnnotCounts) !== JSON.stringify([4, 1, 1, 1, 1, 1, 1]))
	throw new Error(`原理图页返回按钮或节点链接数量不符合预期：${JSON.stringify(allAnnotCounts)}`);
const buttonFill = '1 1 1 rg';
const buttonBorder = '0.7843137254901961 0.5882352941176471 0.24705882352941178 RG';
const buttonText = '0.47843137254901963 0.35294117647058826 0.13333333333333333 rg';
for (let index = 1; index < finalDoc.getPageCount(); index++) {
	const page = finalDoc.getPage(index);
	const annotation: any = finalDoc.context.lookup(page.node.Annots()?.asArray()[0]);
	const rect: number[] = annotation?.lookup(PDFName.of('Rect'))?.asArray().map((value: any) => value.asNumber());
	const destination = annotation?.lookup(PDFName.of('A'))?.lookup(PDFName.of('D'));
	const destinationArray = destination?.asArray?.() || [];
	if (String(destinationArray[0]) !== String(flowPage.ref) || String(destinationArray[1]) !== '/Fit')
		throw new Error(`第 ${index + 1} 页的板名按钮未跳回流程图首页：${String(destination)}`);
	if (!(rect && Math.abs(rect[0]) < 0.01 && Math.abs(rect[3] - page.getHeight()) < 0.01 && rect[2] - rect[0] >= 66 && rect[3] - rect[1] >= 20))
		throw new Error(`第 ${index + 1} 页的板名按钮未贴住左上角或尺寸异常：${JSON.stringify(rect)}`);
	const pageContent = decodePageContent(page);
	if (!pageContent.includes(buttonFill) || !pageContent.includes(buttonBorder) || !pageContent.includes(buttonText))
		throw new Error(`第 ${index + 1} 页未绘制板名按钮外观`);
	const expectedBaseline = page.getHeight() - 12 - 11 * 0.315;
	const buttonTextTransform = pageContent.match(/1 0 0 1 [\d.]+ ([\d.]+) cm\n1 0 0 1 0 0 cm\n1 0 0 -1 0 0 cm\n0\.47843137254901963/);
	if (!buttonTextTransform || Math.abs(Number(buttonTextTransform[1]) - expectedBaseline) > 0.01)
		throw new Error(`第 ${index + 1} 页板名文字未在按钮纵向居中：${buttonTextTransform?.[1]}`);
	if (!pageContent.includes('0 0 m\n0 24 l\n') || pageContent.includes('0 24 0 18 v'))
		throw new Error(`第 ${index + 1} 页板名按钮不是直角矩形`);
}
const output = {
	result,
	savedFileName,
	pageCount: finalDoc.getPageCount(),
	annotCounts,
	flowLayers: { signalOpacity: signalLine.stroke, powerOpacity: powerLine.stroke, signalDash: signalLine.dash, powerDash: powerLine.dash, theme: 'light' },
	groundBorder: 'solid',
	boardButtons: allAnnotCounts.slice(1).length,
	openCalls: calls.filter(call => call[0] === 'open').map(call => call[1]),
	exportCalls: calls.filter(call => call[0] === 'export').length,
	pdfHeader: new TextDecoder().decode(savedBytes.slice(0, 5)),
};
console.log(JSON.stringify(output, null, 2));
