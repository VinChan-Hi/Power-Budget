// 只处理浏览器交付的 File；不解析外部链接，不访问宿主文件系统，也不执行包内代码。
(() => {
	'use strict';
	const MAX_FILES = 2048;
	const MAX_ARCHIVE = 32 * 1024 * 1024;
	const MAX_TEXT_BYTES = 240000;
	const MAX_CHARS = 60000;
	const MAX_TOTAL = 80000;
	const MAX_SKILLS = 10;
	const utf8 = new TextDecoder('utf-8', { fatal: true });
	const key = path => path.normalize('NFC').toLowerCase();
	function check(ok, message = 'ZIP 结构损坏或格式不受支持，请重新压缩或选择目录') {
		if (!ok)
			throw new Error(message);
	}

	function safePath(path) {
		const parts = path.split('/');
		check(path.length <= 512 && parts.length <= 24 && !/[\\:*?"<>|\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/.test(path)
			&& parts.every(p => p && p === p.trim() && !p.endsWith('.')), '包中包含不安全的路径或文件名');
		return path.normalize('NFC');
	}

	function crc32(bytes) {
		let value = -1;
		for (const byte of bytes) {
			value ^= byte;
			for (let i = 0; i < 8; i++)
				value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
		}
		return ~value >>> 0;
	}

	// 不信任 ZIP 声明的原长。按小块送入解压器，防止一次 transform 积压大量膨胀输出。
	async function inflate(input, size) {
		let stream;
		try {
			stream = new DecompressionStream('deflate-raw');
		}
		catch {
			throw new Error('当前浏览器不支持 ZIP 解压，请先解压到本地再选择目录');
		}
		const out = new Uint8Array(size);
		let sent = 0;
		const reader = new ReadableStream({
			pull(controller) {
				if (sent >= input.length)
					controller.close();
				else {
					controller.enqueue(input.subarray(sent, sent + 1024));
					sent += 1024;
				}
			},
		}).pipeThrough(stream).getReader();
		let offset = 0;
		while (true) {
			const { done, value } = await reader.read();
			if (done)
				break;
			if (offset + value.length > size) {
				await reader.cancel();
				throw new Error('ZIP 解压超限，已停止导入');
			}
			out.set(value, offset);
			offset += value.length;
		}
		check(offset === size);
		return out;
	}

	// 只支持单卷、非加密的普通 ZIP。先审核原始目录及本地头，再按需读取允许的文本。
	async function zipFiles(file) {
		check(file.size <= MAX_ARCHIVE, 'ZIP 超过 32 MiB');
		const data = new Uint8Array(await file.arrayBuffer());
		const view = new DataView(data.buffer);
		const u16 = at => view.getUint16(at, true);
		const u32 = at => view.getUint32(at, true);
		let end = data.length - 22;
		while (end >= Math.max(0, data.length - 65557) && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.length))
			end--;
		check(end >= Math.max(0, data.length - 65557) && u32(end + 4) === 0);
		const count = u16(end + 10);
		const central = u32(end + 16);
		check(count === u16(end + 8) && count <= MAX_FILES && central + u32(end + 12) === end);
		const files = [];
		const ranges = [];
		let pos = central;
		for (let i = 0; i < count; i++) {
			check(pos + 46 <= end && u32(pos) === 0x02014b50 && u16(pos + 34) === 0);
			const flags = u16(pos + 8);
			const method = u16(pos + 10);
			const crc = u32(pos + 16);
			const packed = u32(pos + 20);
			const size = u32(pos + 24);
			const nameLength = u16(pos + 28);
			const attrs = u32(pos + 38);
			const local = u32(pos + 42);
			const next = pos + 46 + nameLength + u16(pos + 30) + u16(pos + 32);
			check(next <= end && nameLength <= 2048 && (flags & ~0x80e) === 0 && (method === 8 || (method === 0 && packed === size)));
			check(size <= MAX_ARCHIVE && size <= packed * 150, 'ZIP 解压大小或压缩比超限');
			check(local + 30 <= central && u32(local) === 0x04034b50 && u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === nameLength);
			if (!(flags & 8))
				check(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size);
			const start = local + 30 + nameLength + u16(local + 28);
			check(start + packed <= central);
			ranges.push([local, start + packed]);
			const raw = data.subarray(pos + 46, pos + 46 + nameLength);
			check(raw.every((byte, index) => byte === data[local + 30 + index]));
			let path;
			try {
				path = utf8.decode(raw);
			}
			catch {
				throw new Error('ZIP 文件名不是 UTF-8，请先解压到本地再选择目录');
			}
			const directory = path.endsWith('/');
			const kind = attrs >>> 28;
			check(!(attrs & 0x400) && (kind === 0 || kind === (directory ? 4 : 8)), '不支持符号链接、重解析点或特殊文件');
			check(!directory || size === 0);
			files.push({ path: directory ? path.slice(0, -1) : path, directory, size, async read() {
				const compressed = data.subarray(start, start + packed);
				const bytes = method === 8 ? await inflate(compressed, size) : compressed;
				check(crc32(bytes) === crc, 'ZIP 文件校验失败');
				return bytes;
			} });
			pos = next;
		}
		check(pos === end);
		ranges.sort((a, b) => a[0] - b[0]);
		check(ranges.every(([start], i) => i === 0 || start >= ranges[i - 1][1]));
		return files;
	}

	function references(text) {
		const paths = new Map();
		// 只匹配本入口直接引用的纯文本；不递归解析附件、不沿 ../ 或 URL 寻址。
		const link = /(?:^|[\s`"'(<[=：:])(?:\.\/)?((?:references|rules)\/[^\s`"'<>()[\]{}?#]{1,200}?\.(?:md|markdown|txt|json|ya?ml))(?=$|[^\w./-]|\.(?:\s|$))/gim;
		const quoted = /[(`"'<](?:\.\/)?((?:references|rules)\/[^\r\n`"'<>()[\]{}?#]{1,200}?\.(?:md|markdown|txt|json|ya?ml))[)`"'>]/gi;
		for (const pattern of [quoted, link]) {
			for (const [, path] of text.matchAll(pattern)) {
				if (!path.split('/').some(p => !p || p.startsWith('.')) && !/(?:^|\/)(?:scripts|node_modules)\//i.test(path))
					paths.set(key(path), path);
			}
		}
		return [...paths.values()];
	}

	async function scan(files) {
		check(files.length <= MAX_FILES, `最多检查 ${MAX_FILES} 个文件`);
		const directory = files.some(file => file.webkitRelativePath);
		const zip = !directory && files.some(file => /\.zip$/i.test(file.name));
		const loose = !directory && !zip;
		check(!zip || files.length === 1, '请一次选择一个 ZIP 包');
		const root = zip ? safePath(files[0].name.slice(0, -4)) : directory ? safePath(files[0].webkitRelativePath?.split('/')[0] || '') : '';
		const entries = zip ? await zipFiles(files[0]) : files.map(file => {
			if (directory)
				check(file.webkitRelativePath?.normalize('NFC').startsWith(`${root}/`) && file.webkitRelativePath.endsWith(`/${file.name}`), '请选择同一目录的文件');
			else
				check(/\.(?:md|markdown|txt)$/i.test(file.name), '请选择 Markdown、TXT、ZIP 或 Skill 目录');
			return { path: directory ? file.webkitRelativePath.normalize('NFC').slice(root.length + 1) : file.name, size: file.size,
				read: async () => new Uint8Array(await file.arrayBuffer()) };
		});
		const index = new Map();
		let bytes = 0;
		for (const entry of entries) {
			entry.path = safePath(entry.path);
			const id = key(entry.path);
			check(!index.has(id), `重复路径：${entry.path}`);
			index.set(id, entry);
			bytes += entry.size;
			check(bytes <= MAX_ARCHIVE, '目录或解压后总大小超过 32 MiB');
		}
		const mains = entries.filter(e => !e.directory && (loose || /^(?:[^/]+\/)?(?:skills\/[^/]+\/)?skill\.md$/i.test(e.path)
			&& !/(?:^|\/)(?:\.[^/]*|scripts|rules|references|node_modules|__MACOSX)\//i.test(e.path)));
		check(mains.length, '未找到 SKILL.md，请选择 Skill 根目录或包含 skills/子目录/SKILL.md 的包');
		check(mains.length <= 48, '入口过多，请选择更小的 Skill 目录');
		mains.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
		let remaining = 4 * 1024 * 1024;
		async function read(entry) {
			if (entry.text)
				return entry.text;
			check(entry.size <= MAX_TEXT_BYTES, '超过单文件 240000 字节限制');
			remaining -= entry.size;
			check(remaining >= 0, '超出文本预览总量 4 MiB');
			const raw = await entry.read();
			let text;
			try {
				text = utf8.decode(raw).replace(/\r\n?/g, '\n').trim();
			}
			catch {
				throw new Error('不是 UTF-8 文本');
			}
			check(text && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text), '空文件或二进制文件');
			check(text.length <= MAX_CHARS, '超过 60000 字符');
			check(!/<!--\s*pb-skill-reference:/i.test(text), '包含保留的附件分隔符');
			entry.text = text;
			return text;
		}
		const items = [];
		for (const entry of mains) {
			const source = root ? `${root}/${entry.path}` : entry.path;
			check(source.length <= 240, '来源路径超过 240 字符，请缩短文件名');
			let text;
			try {
				text = await read(entry);
			}
			catch (error) {
				throw new Error(`${source}：${error.message}`);
			}
			check(text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim(), `${source} 缺少正文`);
			items.push({ source, text, base: entry.path.slice(0, entry.path.lastIndexOf('/') + 1), refs: [] });
		}
		for (const item of items) {
			const paths = references(item.text);
			item.extra = Math.max(0, paths.length - 32);
			for (const path of paths.slice(0, 32)) {
				const ref = { path };
				const entry = index.get(key(item.base + path));
				if (!entry || entry.directory)
					ref.error = '未找到';
				else {
					try {
						ref.text = await read(entry);
						ref.segment = `\n\n<!-- pb-skill-reference: ${path} -->\n${ref.text}`;
					}
					catch (error) {
						ref.error = error.message;
					}
				}
				item.refs.push(ref);
			}
		}
		const scripts = entries.filter(e => !e.directory && /(?:^|\/)scripts\/|\.(?:[cm]?js|ts|sh|py|ps1|cmd|bat|exe)$/i.test(e.path));
		return { items, scripts };
	}

	function element(tag, text, className) {
		const node = document.createElement(tag);
		if (text)
			node.textContent = text;
		if (className)
			node.className = className;
		return node;
	}

	function preview({ items, scripts }, existing) {
		const dialog = element('dialog');
		dialog.id = 'pb-skill-package';
		dialog.setAttribute('aria-label', '导入 Skill 预览');
		dialog.append(element('style', `
			#pb-skill-package { color-scheme:light; margin:auto; width:min(680px,94vw); max-height:90vh; padding:16px; color:#334054; background:var(--panel-bg,#fbf9f3); border:1px solid #ded6c6; border-radius:12px; font-size:13px; line-height:1.6; overflow-wrap:anywhere; }
			#pb-skill-package[open] { display:flex; flex-direction:column; gap:10px; }
			#pb-skill-package::backdrop { background:#151a235e; }
			#pb-skill-package section { overflow:auto; min-height:80px; }
			#pb-skill-package article { margin:6px 0; background:#fffdf8; border:1px solid #e4dccd; border-radius:8px; padding:10px; }
			#pb-skill-package label { display:flex; gap:6px; align-items:baseline; cursor:pointer; }
			#pb-skill-package input { accent-color:#12727b; margin:0; }
			#pb-skill-package details { margin:3px 0 4px 19px; font-size:12px; }
			#pb-skill-package summary { cursor:pointer; color:#23646d; }
			#pb-skill-package pre { white-space:pre-wrap; max-height:24vh; padding:8px; overflow:auto; background:#f7f3e8; user-select:text; }
			#pb-skill-package .warning { color:#99461c; }
			#pb-skill-package footer { display:flex; gap:8px; align-items:center; }
			#pb-skill-package footer span { flex:1; font-size:12px; }
			#pb-skill-package button { padding:6px 12px; border:1px solid #e4dccd; border-radius:6px; color:#344154; background:white; cursor:pointer; }
			#pb-skill-package button:last-child { background:#d6a64f; color:#2c2413; }
			#pb-skill-package button:disabled { opacity:.5; cursor:not-allowed; }
		`));
		const list = element('section');
		const footer = element('footer');
		const status = element('span');
		status.setAttribute('aria-live', 'polite');
		const cancel = element('button', '取消');
		const submit = element('button', '导入所选');
		footer.append(status, cancel, submit);
		dialog.append(element('strong', `导入 Skill 预览 · ${items.length} 个入口`),
			element('div', '仅在本地预览。脚本和外部工具不可执行，不访问链接。附件默认不导入；请核对原文，导入后仍需检测和确认。'), list, footer);
		if (scripts.length)
			list.append(element('div', `已排除 ${scripts.length} 个脚本或程序：${scripts.slice(0, 3).map(s => s.path).join('、')}${scripts.length > 3 ? '…' : ''}`, 'warning'));
		function row(parent, label, text, checked) {
			const line = element('label');
			const input = element('input');
			input.type = 'checkbox';
			input.checked = checked;
			line.append(input, element('span', label));
			const details = element('details');
			details.append(element('summary', `查看原文 · ${text.length} 字符`), element('pre', text));
			parent.append(line, details);
			return input;
		}
		for (const item of items) {
			const card = element('article');
			const prior = existing.find(s => key(s.source || '') === key(item.source));
			item.input = row(card, item.source, item.text, !prior && items.length === 1);
			if (prior) {
				item.source = prior.source;
				card.append(element('div', `勾选后将替换已有条目：${prior.source}`, 'warning'));
			}
			if (item.refs.length)
				card.append(element('small', '引用附件（可选，仅限当前入口的 references/ 和 rules/ 纯文本）'));
			for (const ref of item.refs) {
				if (ref.error)
					card.append(element('div', `${ref.path} · ${ref.error}，已跳过`, 'warning'));
				else
					ref.input = row(card, ref.path, ref.text, false);
			}
			if (item.extra)
				card.append(element('div', `每个入口最多预览 32 个附件，另有 ${item.extra} 个已跳过`, 'warning'));
			list.append(card);
		}
		function selected() {
			const result = [];
			for (const item of items) {
				let content = item.text;
				for (const ref of item.refs) {
					if (ref.input) {
						ref.input.disabled = !item.input.checked;
						if (ref.input.checked)
							content += ref.segment;
					}
				}
				if (item.input.checked)
					result.push({ source: item.source, content });
			}
			const merged = [...existing.filter(s => !result.some(r => r.source === s.source)), ...result];
			const chars = merged.reduce((sum, s) => sum + (s.chars ?? s.content?.length ?? 0), 0);
			const over = result.find(s => s.content.length > MAX_CHARS);
			const error = over ? `${over.source} 超过 ${MAX_CHARS} 字符，请减少附件` : merged.length > MAX_SKILLS ? `最多 ${MAX_SKILLS} 个 Skill` : chars > MAX_TOTAL ? `总量超过 ${MAX_TOTAL} 字符` : '';
			status.textContent = error || `已选 ${result.length} 个 · 导入后 ${merged.length}/${MAX_SKILLS} 个，${chars}/${MAX_TOTAL} 字符`;
			status.className = error ? 'warning' : '';
			submit.disabled = !!error || !result.length;
			return error ? [] : result;
		}
		list.addEventListener('change', selected);
		selected();
		return new Promise(resolve => {
			function finish(result) {
				dialog.onclose = null;
				dialog.close();
				dialog.remove();
				resolve(result);
			}
			cancel.onclick = dialog.onclose = () => finish([]);
			submit.onclick = () => {
				const result = selected();
				if (result.length)
					finish(result);
			};
			document.body.append(dialog);
			dialog.showModal();
		});
	}

	window.pbSkillPackage = {
		async choose(files, existing = []) {
			return files.length ? preview(await scan(files), existing) : [];
		},
	};
})();
