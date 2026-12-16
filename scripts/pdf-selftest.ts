import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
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

async function makePdf(pages: number): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let index = 0; index < pages; index++)
		doc.addPage([300, 200]);
	return doc.save();
}

let savedBlob: Blob | undefined;
let savedFileName = '';
(globalThis as any).eda = {
	dmt_Project: { getCurrentProjectInfo: async () => projectInfo },
	dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'original-page' }) },
	dmt_EditorControl: {
		openDocument: async (uuid: string) => {
			calls.push(['open', uuid]);
			return 'tab';
		},
		waitForDocumentReady: async () => true,
	},
	sch_ManufactureData: {
		getExportDocumentFile: async (name: string, type: string, params: any, object: string) => {
			calls.push(['export', name, type, object]);
			const bytes = await makePdf(2);
			return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
		},
	},
	sys_FileSystem: {
		getExtensionFile: async (uri: string) => {
			const relative = String(uri || '').replace(/^\/+/, '');
			const bytes = fs.readFileSync(path.join(process.cwd(), relative));
			return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
		},
		saveFile: async (blob: Blob, fileName: string) => {
			savedBlob = blob;
			savedFileName = fileName;
		},
	},
};

const result = await exportFlowchartPdf({
	fileName: '测试导出.pdf',
	flow: {
		title: '测试流程图',
		caption: 'POWER BUDGET · FLOWCHART',
		nodes: [
			{ id: 'n1', role: 'positive', title: '动力电池', x: 80, y: 80, width: 105, height: 30, status: 'complete', bound: true },
			{ id: 'n2', role: 'process', title: '主控处理', description: 'MCU 控制', x: 300, y: 80, width: 135, height: 60, status: 'pending', bound: true },
			{ id: 'n3', role: 'convert', title: 'DC-DC', x: 80, y: 200, width: 135, height: 45, status: 'pending', bound: false },
			{ id: 'n4', role: 'negative', title: '负极回流', x: 300, y: 200, width: 105, height: 30, status: 'failed', bound: false },
			{ id: 'g1', role: 'ground', title: 'GND', x: 520, y: 380, width: 165, height: 90 },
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
const output = {
	result,
	savedFileName,
	pageCount: finalDoc.getPageCount(),
	openCalls: calls.filter(call => call[0] === 'open').map(call => call[1]),
	exportCalls: calls.filter(call => call[0] === 'export').length,
	pdfHeader: new TextDecoder().decode(savedBytes.slice(0, 5)),
};
console.log(JSON.stringify(output, null, 2));
