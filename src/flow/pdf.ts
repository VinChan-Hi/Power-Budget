/**
 * 电源预算 / PDF 导出
 *
 * 流程图在 iframe 中渲染成高清 PNG；宿主主线程逐页调用
 * sch_ManufactureData.getExportDocumentFile(..., 'PDF', ..., 'Current Schematic Page')
 * 导出当前工程里被节点绑定的原理图图页，再用 pdf-lib 与流程图页合并保存。
 */
import { PDFDocument } from 'pdf-lib';
import { getProjectSchematicEntries } from './engine';
import type { ProjectSchematicEntry } from './engine';

const E = () => eda as any;

export interface BoundPageRef {
	pageUuid?: string;
	pageName?: string;
	schematicUuid?: string;
	schematicName?: string;
}

export interface PdfExportParams {
	fileName?: string;
	flowImage?: string;
	flowWidth?: number;
	flowHeight?: number;
	pages?: BoundPageRef[];
}

interface ResolvedPage {
	pageUuid: string;
	pageName: string;
	schematicUuid: string;
	schematicName: string;
}

function decodeBase64(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++)
		bytes[index] = binary.charCodeAt(index);
	return bytes;
}

function sanitizeFileName(name: string): string {
	return String(name || 'flowchart.pdf').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'flowchart.pdf';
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

	if (params.flowImage) {
		const image = await pdf.embedPng(decodeBase64(params.flowImage));
		const pageWidth = 841.89;
		const pageHeight = 595.28;
		const margin = 18;
		const maxWidth = pageWidth - margin * 2;
		const maxHeight = pageHeight - margin * 2;
		const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
		const width = image.width * scale;
		const height = image.height * scale;
		const page = pdf.addPage([pageWidth, pageHeight]);
		page.drawImage(image, {
			x: (pageWidth - width) / 2,
			y: (pageHeight - height) / 2,
			width,
			height,
		});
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
			flowchartPages: params.flowImage ? 1 : 0,
			schematicPages,
			totalBoundPages: resolved.length,
			skipped,
			warnings,
		};
	}

	return {
		ok: true,
		fileName,
		flowchartPages: params.flowImage ? 1 : 0,
		schematicPages,
		totalBoundPages: resolved.length,
		skipped,
		warnings,
		bytes: bytes.length,
	};
}
