import path from 'node:path';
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

/**
 * 打包扩展为 eext 文件
 */
export async function packageExtension(rootDir: string, outputPath: string): Promise<void> {
	const fileList = getPackageFileList(rootDir);

	const zip = new JSZip();
	for (const file of fileList) {
		if (file === 'iframe/editor.css' || file === 'iframe/editor.js' || file === 'iframe/markdown-it.min.js')
			continue;
		if (file === 'iframe/index.html') {
			const htmlPath = path.join(rootDir, file);
			const html = fs.readFileSync(htmlPath, { encoding: 'utf-8' });
			const css = fs.readFileSync(path.join(rootDir, 'iframe/editor.css'), { encoding: 'utf-8' });
			const js = fs.readFileSync(path.join(rootDir, 'iframe/editor.js'), { encoding: 'utf-8' });
			// EDA 的扩展 iframe 对外部脚本加载有限制；Markdown 解析库必须和编辑器脚本一起内联。
			const markdownJs = fs.readFileSync(path.join(rootDir, 'iframe/markdown-it.min.js'), { encoding: 'utf-8' });
			if (!html.includes('<link rel="stylesheet" href="./editor.css" />')
				|| !html.includes('<script src="./markdown-it.min.js"></script>')
				|| !html.includes('<script src="./editor.js"></script>'))
				throw new Error('Unable to inline the flow editor assets into iframe/index.html');
			zip.file(file, html
				.replace('<link rel="stylesheet" href="./editor.css" />', () => `<style>\n${css}\n</style>`)
				.replace('<script src="./markdown-it.min.js"></script>', () => `<script>\n${markdownJs}\n</script>`)
				.replace('<script src="./editor.js"></script>', () => `<script>\n${js}\n</script>`));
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
