import path from 'node:path';
import { build } from 'esbuild';
import fs from 'fs-extra';
import ignore from 'ignore';
import JSZip from 'jszip';

/**
 * 将多行字符串拆分成字符串数组
 */
export function multiLineStrToArray(str: string): Array<string> {
	return str.split(/[\r\n]+/);
}

/**
 * 检查 UUID 是否合法
 */
export function testUuid(uuid?: string): uuid is string {
	const regExp = /^[a-z0-9]{32}$/;
	if (uuid && uuid !== '00000000000000000000000000000000') {
		return regExp.test(uuid.trim());
	}
	else {
		return false;
	}
}

/**
 * 获取正确的 UUID
 */
export function fixUuid(uuid?: string): string {
	uuid = uuid?.trim() || undefined;
	if (testUuid(uuid)) {
		return uuid.trim();
	}
	else {
		return crypto.randomUUID().replaceAll('-', '');
	}
}

/**
 * 获取要打包的文件列表
 */
export function getPackageFileList(rootDir: string): Array<string> {
	const filepathListWithoutFilter = fs.readdirSync(rootDir, { encoding: 'utf-8', recursive: true });
	const edaignoreListWithoutResolve = multiLineStrToArray(fs.readFileSync(path.join(rootDir, '.edaignore'), { encoding: 'utf-8' }));
	const edaignoreList: Array<string> = [];
	for (const edaignoreLine of edaignoreListWithoutResolve) {
		if (edaignoreLine.endsWith('/') || edaignoreLine.endsWith('\\')) {
			edaignoreList.push(edaignoreLine.slice(0, edaignoreLine.length - 1));
		}
		else {
			edaignoreList.push(edaignoreLine);
		}
	}
	const edaignore = ignore().add(edaignoreList);
	const filepathListWithoutResolve = edaignore.filter(filepathListWithoutFilter);
	const fileList: Array<string> = [];
	for (const filepath of filepathListWithoutResolve) {
		if (fs.lstatSync(path.join(rootDir, filepath)).isFile()) {
			fileList.push(filepath.replace(/\\/g, '/'));
		}
	}
	return fileList;
}

// PDF.js 5.4.624 的通用发行版仍带有动态编译探针、Worker 和 JPEG2000 的 URL 回退。
// 只改构建输入，不改 node_modules。升级时不要让新的动态代码悄悄进入 iframe。
function offlinePdfModule(source: string): string {
	// 只给 PDF.js 提供兼容函数，不在用户编辑器里安装全局 polyfill。
	const helpers = `
		const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
		const tryPromise = (fn, ...args) => new Promise(resolve => resolve(fn(...args)));
		function withResolvers() {
			let resolve, reject;
			const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
			return { promise, resolve, reject };
		}
		function parseUrl(...args) { try { return new URL(...args); } catch { return null; } }
		const Math = Object.create(globalThis.Math);
	`;
	return helpers + source
		.replace('new Function("");', 'return false;')
		.replace('if (factory.isEvalSupported && FeatureTest.isEvalSupported)', 'if (false)')
		.replace(/this\._createCDNWrapper = url => \{.*?\n {4}\};/s, '')
		.replace(/#initialize\(\) \{.*?(?=\n {2}#setupFakeWorker\(\) \{)/s, '#initialize() { this.#setupFakeWorker(); }')
		.replace(/await import\([^)]*this\.workerSrc\)/, 'globalThis.pdfjsWorker')
		.replace(/await import\([^)]*\bpath\)/, 'await import("pdfjs-dist/wasm/openjpeg_nowasm_fallback.js")')
		.replaceAll('Promise.try(', 'tryPromise(')
		.replaceAll('Promise.withResolvers(', 'withResolvers(')
		.replaceAll('URL.parse(', 'parseUrl(')
		.replace('hashOriginal.toHex(), hashModified?.toHex() ?? null', 'hex(hashOriginal), hashModified ? hex(hashModified) : null')
		.replaceAll('buffer.transferToFixedLength(offset)', 'buffer.slice(0, offset)');
}

/** 单独构建便于隔离测试；所有 PDF 依赖在第一次 open 时才执行。 */
export async function bundlePdfReader(rootDir: string): Promise<string> {
	const pdfDir = path.join(rootDir, 'node_modules/pdfjs-dist');
	const assets: Record<string, string> = {};
	for (const dir of ['cmaps', 'standard_fonts']) {
		for (const name of fs.readdirSync(path.join(pdfDir, dir))) {
			if (/\.(?:bcmap|ttf|pfb)$/.test(name))
				assets[name] = fs.readFileSync(path.join(pdfDir, dir, name), 'base64');
		}
	}
	const result = await build({
		absWorkingDir: rootDir,
		entryPoints: ['iframe/pdf-reader.js'],
		bundle: true,
		platform: 'browser',
		format: 'iife',
		write: false,
		minify: true,
		target: 'chrome110',
		define: { 'import.meta.url': '""', 'process': 'undefined', '__PB_PDF_ASSETS__': JSON.stringify(assets) },
		banner: { js: '/*! PDF.js 5.4.624 © Mozilla Foundation, Apache-2.0. Modified for offline CSP; see licenses/pdfjs-dist/. */' },
		plugins: [{
			name: 'offline-pdfjs',
			setup(plugin) {
				plugin.onLoad({ filter: /[/\\]pdf(\.worker)?\.mjs$/ }, ({ path: file }) => ({
					contents: offlinePdfModule(fs.readFileSync(file, 'utf8')),
					loader: 'js',
				}));
			},
		}],
	});
	const script = result.outputFiles[0].text;
	const unsafe = script.match(/\b(?:eval|Function|import|new Worker)\s*\(/) || script.match(/<\/script/i);
	if (unsafe)
		throw new Error(`Unsafe or external script in offline PDF.js bundle: ${unsafe[0]}`);
	return script;
}

/**
 * 打包扩展为 eext 文件
 */
export async function packageExtension(rootDir: string, outputPath: string): Promise<void> {
	const fileList = getPackageFileList(rootDir);

	const zip = new JSZip();
	const scripts = ['markdown-it.min.js', 'pdf-reader.js', 'datasheet-panel.js', 'skill-package.js', 'design-review.js', 'editor.js'];
	for (const file of fileList) {
		if (file === 'iframe/editor.css' || scripts.some(script => file === `iframe/${script}`))
			continue;
		if (file === 'README.md') {
			// 根 README 是标准 Markdown + 相对路径，GIF 留在仓库供 GitHub 展示；
			// 8 个 GIF 共约 29.5MB，超出 5MB 包体限制，打包时把「动态演示」段替换为 GitHub 链接，避免预览裂图。
			const readme = fs.readFileSync(path.join(rootDir, file), 'utf8');
			const packedReadme = readme.replace(/^## 动态演示\s*\n[\s\S]*?(?=^## PDF 示例\s*$)/m,
				'## 动态演示\n\n8 个 GIF 录屏共约 29.5MB，超过扩展包 5MB 上限，未随 `.eext` 分发；请在 GitHub 仓库查看：[动态演示](https://github.com/VinChan-Hi/Power-Budget/blob/main/README.md#动态演示)。\n\n');
			zip.file(file, packedReadme);
			continue;
		}
		if (file === 'iframe/index.html') {
			const htmlPath = path.join(rootDir, file);
			let html = fs.readFileSync(htmlPath, { encoding: 'utf-8' });
			const css = fs.readFileSync(path.join(rootDir, 'iframe/editor.css'), { encoding: 'utf-8' });
			if (!html.includes('<link rel="stylesheet" href="./editor.css" />'))
				throw new Error('Unable to inline the flow editor assets into iframe/index.html');
			html = html.replace('<link rel="stylesheet" href="./editor.css" />', () => `<style>\n${css}\n</style>`);
			// EDA 的扩展 iframe 对外部脚本加载有限制，按 HTML 中的顺序内联。
			for (const script of scripts) {
				const tag = `<script src="./${script}"></script>`;
				if (!html.includes(tag))
					throw new Error(`Unable to inline ${script} into iframe/index.html`);
				const js = script === 'pdf-reader.js' ? await bundlePdfReader(rootDir) : fs.readFileSync(path.join(rootDir, 'iframe', script), 'utf8');
				html = html.replace(tag, () => `<script>\n${js}\n</script>`);
			}
			zip.file(file, html);
			for (const name of ['LICENSE', 'cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG']) {
				zip.file(`licenses/pdfjs-dist/${name}`, fs.readFileSync(path.join(rootDir, 'node_modules/pdfjs-dist', name)));
			}
			continue;
		}
		zip.file(file, fs.createReadStream(path.join(rootDir, file)));
	}

	const nodeStream = zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 9 } });
	const writeStream = fs.createWriteStream(outputPath);

	return new Promise((resolve, reject) => {
		nodeStream.pipe(writeStream);
		writeStream.on('finish', resolve);
		writeStream.on('error', reject);
		nodeStream.on('error', reject);
	});
}
