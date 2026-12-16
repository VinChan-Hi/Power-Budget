import fs from 'node:fs';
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
		saveFile: async (blob: Blob, fileName: string) => {
			savedBlob = blob;
			savedFileName = fileName;
		},
	},
};

const pngBase64 = fs.readFileSync(process.env.PDF_TEST_PNG || '').toString('base64');
const result = await exportFlowchartPdf({
	fileName: '测试导出.pdf',
	flowImage: pngBase64,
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
