/* global __PB_PDF_ASSETS__ */
// 普通脚本；打包时 esbuild 将三个动态 import（含 JPEG2000 回退）全部编进同一 IIFE。
(() => {
	'use strict';
	const MAX_BYTES = 20 * 1024 * 1024;
	const MAX_PAGES = 1500;
	const MAX_EDGE = 3072;
	const ENCRYPTED = '暂不支持加密或受密码保护的 PDF，请使用未加密的手册。';

	function asset(name) {
		const data = __PB_PDF_ASSETS__[name];
		if (typeof data !== 'string')
			throw new Error(`未内置 PDF 字体资源：${name}`);
		return Uint8Array.from(atob(data), char => char.charCodeAt(0));
	}

	class CMapReaderFactory {
		async fetch({ name }) {
			return { cMapData: asset(`${name}.bcmap`), isCompressed: true };
		}
	}

	class StandardFontDataFactory {
		async fetch({ filename }) {
			return asset(filename);
		}
	}

	// 以页面显示坐标聚合同一基线。按 x 排序可还原按列写入 PDF 的表格；
	// 忽略 PDF.js 插入的独立空格，依据实际间距区分字内、词间及单元格间隔。
	function formatText(items, viewport) {
		const runs = [];
		for (const item of items) {
			const text = item.str?.replace(/\s+/g, ' ').trim();
			if (!text)
				continue;
			const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
			const size = Math.max(1, item.height * viewport.scale);
			runs.push({ text, x, y, size, end: x + item.width * viewport.scale });
		}
		if (!runs.length)
			return '';
		const sizes = runs.map(run => run.size).sort((a, b) => a - b);
		const bodySize = sizes[Math.floor(sizes.length / 2)];
		const lines = [];
		for (const run of runs.sort((a, b) => a.y - b.y)) {
			const line = lines.at(-1);
			if (line && run.y - line[0].y <= 0.32 * Math.min(run.size, line[0].size))
				line.push(run);
			else
				lines.push([run]);
		}
		return lines.map((line) => {
			line.sort((a, b) => a.x - b.x);
			let result = '';
			let previous;
			for (const run of line) {
				if (previous) {
					const gap = (run.x - previous.end) / Math.min(run.size, previous.size);
					if (gap >= 0.95)
						result += '\t';
					else if (gap > 0.12)
						result += ' ';
				}
				result += run.text;
				previous = run;
			}
			const section = /^(?:\d+(?:\.\d+)*[.、]?\s*)?(?:引脚(?:定义|说明|功能)|典型应用|电气特性|极限参数|推荐工作条件|电路设计|pin (?:functions|configuration)|electrical characteristics|absolute maximum ratings|recommended operating conditions|typical application|application information)\s*[:：]?$/i;
			const heading = result.length <= 100 && !result.includes('\t') && (line[0].size >= bodySize * 1.22 || section.test(result));
			return heading ? `## ${result}` : result;
		}).join('\n');
	}

	async function text(page) {
		const reader = page.streamTextContent().getReader();
		const items = [];
		let length = 0;
		while (true) {
			const { value, done } = await reader.read();
			if (done)
				break;
			for (const item of value.items) {
				length += item.str?.length || 0;
				if (length > 1000000 || items.length >= 100000) {
					await reader.cancel(new Error('PDF text limit'));
					throw new Error('该页文本过大，请改用页面预览。');
				}
				items.push(item);
			}
		}
		return formatText(items, page.getViewport({ scale: 1 }));
	}

	async function render(page, maxEdge = 1600) {
		if (!Number.isFinite(maxEdge) || maxEdge < 1)
			throw new Error('无效的 PDF 预览尺寸。');
		const { width, height } = page.getViewport({ scale: 1 });
		if (![width, height].every(n => Number.isFinite(n) && n > 0))
			throw new Error('PDF 页面尺寸无效。');
		const edge = Math.min(MAX_EDGE, Math.floor(maxEdge));
		const viewport = page.getViewport({ scale: edge / Math.max(width, height) });
		const canvas = document.createElement('canvas');
		try {
			canvas.width = Math.max(1, Math.round(viewport.width));
			canvas.height = Math.max(1, Math.round(viewport.height));
			await page.render({ canvas, viewport, background: '#ffffff' }).promise;
			const url = canvas.toDataURL('image/jpeg', 0.9);
			if (!url.startsWith('data:image/jpeg;base64,'))
				throw new Error('无法生成 PDF 预览图。');
			return url;
		}
		finally {
			canvas.width = canvas.height = 0;
		}
	}

	async function open(bytes) {
		if (!(bytes instanceof Uint8Array) || !bytes.length)
			throw new Error('请选择非空 PDF 文件。');
		if (bytes.byteLength > MAX_BYTES)
			throw new Error('PDF 文件超过 20 MiB 上限。');
		if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-'))
			throw new Error('文件不是有效的 PDF。');
		if (typeof __PB_PDF_ASSETS__ === 'undefined')
			throw new Error('当前为源码预览，离线 PDF 阅读器仅在已打包的扩展中可用。');

		// 先初始化内联 worker，PDF.js 将通过同页消息端口工作，无需 worker-src、blob 或 CDN。
		await import('pdfjs-dist/build/pdf.worker.mjs');
		const { getDocument } = await import('pdfjs-dist/build/pdf.mjs');
		const task = getDocument({
			data: new Uint8Array(bytes), // PDF.js 可能转移 ArrayBuffer，不影响调用者持有的原件。
			CMapReaderFactory,
			StandardFontDataFactory,
			useWorkerFetch: false,
			useWasm: false,
			isEvalSupported: false,
			enableXfa: false,
			maxImageSize: 32 * 1024 * 1024,
			canvasMaxAreaInBytes: 64 * 1024 * 1024,
			verbosity: 0,
		});
		let doc;
		try {
			doc = await task.promise;
			if (doc.numPages < 1 || doc.numPages > MAX_PAGES)
				throw new Error(`PDF 页数必须在 1 至 ${MAX_PAGES} 之间。`);
			// 即使空密码可打开，也不处理带权限限制的文档。
			if (await doc.getPermissions() !== null)
				throw new Error(ENCRYPTED);
		}
		catch (error) {
			await task.destroy();
			if (error?.name === 'PasswordException')
				throw new Error(ENCRYPTED);
			throw error;
		}

		let closing;
		const active = new Map();
		async function withPage(number, action) {
			if (closing)
				throw new Error('PDF 已关闭。');
			if (!Number.isInteger(number) || number < 1 || number > doc.numPages)
				throw new Error(`无效的 PDF 页码（1 至 ${doc.numPages}）。`);
			const page = await doc.getPage(number);
			active.set(number, (active.get(number) || 0) + 1);
			try {
				return await action(page);
			}
			finally {
				// 同页文本提取和渲染可同时运行，最后一个任务结束才释放字体与图像。
				const remaining = active.get(number) - 1;
				if (remaining) {
					active.set(number, remaining);
				}
				else {
					active.delete(number);
					if (!closing)
						page.cleanup();
				}
			}
		}
		return {
			pageCount: doc.numPages,
			text: number => withPage(number, text),
			render: (number, maxEdge) => withPage(number, page => render(page, maxEdge)),
			destroy: () => closing ||= task.destroy(),
		};
	}

	window.pbPdfReader = { open };
})();
