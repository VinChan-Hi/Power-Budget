/** 数据手册面板。所有外部文本仅作纯文本展示；原件只用于本地查阅，单页发送须另行确认。 */
(() => {
	'use strict';
	if (window.pbDatasheetPanel)
		return;

	const state = {
		env: {},
		devices: new Map(),
		device: null,
		docs: [],
		doc: null,
		update: null,
		dialog: null,
		visionDialog: null,
		job: null,
		visionToken: 0,
		timer: null,
		allSaved: false,
		savedLoaded: false,
	};
	const el = id => document.getElementById(`pb-ds-${id}`);
	const message = error => String(error?.message || error);

	function make(tag, className, text) {
		const node = document.createElement(tag);
		node.className = className;
		node.textContent = text;
		return node;
	}

	function button(text, onClick, className = 'secondary-button') {
		const node = make('button', className, text);
		node.type = 'button';
		node.addEventListener('click', onClick);
		return node;
	}

	function status(text = '', error = false) {
		el('status').textContent = text;
		el('status').classList.toggle('pb-ds-error', error);
	}

	async function host(action, params = {}, timeout = 30000) {
		const { projectId, request } = state.env;
		if (!String(projectId || '').trim())
			throw new Error('缺少工程 ID，请打开 EDA 工程后重新进入编辑器。');
		if (!request)
			throw new Error('宿主桥接不可用，请从嘉立创 EDA 菜单打开编辑器。');
		const savedRead = ['listSaved', 'savedPdf', 'savedQuery'].includes(action);
		if (state.allSaved && !savedRead)
			throw new Error('全部手册视图仅供本地查看，请返回当前器件后管理资料。');
		const data = { ...params, action, projectId };
		if (!savedRead && action !== 'visionConfig' && action !== 'saveVisionConfig') {
			if (!state.device?.model)
				throw new Error('请先选择或填写器件型号。');
			data.model = state.device.model;
			data.supplierId = state.device.supplierId;
		}
		return request('datasheet', data, timeout);
	}

	function readDocument(action, meta, params = {}, timeout = 30000, allSaved = state.allSaved) {
		if (!allSaved)
			return host(action, { ...params, id: meta.id }, timeout);
		const { projectId, model, supplierId, id } = meta;
		return host(action === 'pdf' ? 'savedPdf' : 'savedQuery', {
			...params,
			document: { projectId, model, supplierId, id },
		}, timeout);
	}

	function ownerLabel(meta) {
		return [meta.model, meta.supplierId, `工程：${meta.projectId}`].filter(Boolean).join(' · ');
	}

	function confirmAction(text, confirmText) {
		if (typeof state.env.confirm !== 'function')
			throw new Error('宿主确认接口不可用，操作未执行。请从嘉立创 EDA 菜单重新打开编辑器。');
		return state.env.confirm(text, '电源预算 · 数据手册', confirmText, '取消');
	}

	// 切器件、关闭或取消立即使旧任务失效。不可撤回的写入阶段不显示「取消」。
	function finishJob(text = '', error = false) {
		clearTimeout(state.timer);
		state.timer = null;
		state.job?.release?.();
		state.job = null;
		el('list-view').disabled = false;
		el('cancel-op').hidden = true;
		el('analyze').disabled = state.allSaved;
		el('all').disabled = false;
		if (error && state.allSaved && !state.savedLoaded)
			el('notice').textContent = '读取全部已保存手册失败，请返回后重试。';
		status(text, error);
	}

	function progress(text, cancellable = false) {
		status(text);
		if (state.job)
			state.job.cancellable = cancellable;
		el('all').disabled = Boolean(state.job && !cancellable);
		el('cancel-op').hidden = !cancellable;
	}

	async function run(text, task, cancellable = false) {
		if (state.job || !state.dialog.open)
			return;
		clearTimeout(state.timer);
		state.timer = null;
		const job = { current: () => state.job === job && state.dialog.open };
		state.job = job;
		el('list-view').disabled = true;
		el('analyze').disabled = true;
		progress(text, cancellable);
		try {
			const result = await task(job);
			if (job.current())
				finishJob(result);
		}
		catch (error) {
			if (job.current())
				finishJob(message(error), true);
		}
	}

	function buildDialog() {
		const dialog = document.createElement('dialog');
		dialog.id = 'pb-datasheet-dialog';
		dialog.className = 'pb-ds';
		dialog.setAttribute('aria-label', '数据手册与参考电路');
		dialog.innerHTML = `
			<div class="modal-heading pb-ds-head">
				<div><span class="eyebrow">POWER BUDGET · DATASHEETS</span><h2>数据手册与参考电路</h2></div>
				<button type="button" class="icon-button" id="pb-ds-close" aria-label="关闭数据手册面板">×</button>
			</div>
				<div class="pb-ds-scope">
					<button type="button" class="secondary-button" id="pb-ds-all" aria-pressed="false">查看全部手册</button>
					<span id="pb-ds-scope-note">当前工程 · 当前器件</span>
				</div>
				<div class="pb-ds-device" id="pb-ds-device-controls">
				<label class="pb-ds-device-label">器件 <select id="pb-ds-device" aria-label="选择器件型号"></select></label>
				<span id="pb-ds-device-custom" hidden>
					<input id="pb-ds-custom-model" maxlength="256" placeholder="器件型号，如 TPS54302" aria-label="自定义器件型号">
					<input id="pb-ds-custom-supplier" maxlength="256" placeholder="供应商 C 编号（可选）" aria-label="自定义供应商编号">
				</span>
				<span class="pb-ds-project" id="pb-ds-project"></span>
				<label class="pb-ds-allow"><input id="pb-ds-agent-enabled" type="checkbox">启用只读资料子智能体（分析授权资料时会额外请求模型）</label>
			</div>
			<div class="pb-ds-body">
				<fieldset id="pb-ds-list-view">
					<div id="pb-ds-update" class="pb-ds-card-warning" hidden><span id="pb-ds-update-text"></span> <button type="button" class="secondary-button" id="pb-ds-cancel-update">取消更新</button></div>
					<div class="pb-ds-toolbar">
						<input id="pb-ds-revision" maxlength="128" placeholder="版本（可选，如 Rev.B）" aria-label="资料版本">
						<button type="button" class="secondary-button" id="pb-ds-import-file">导入本地 PDF</button>
						<input id="pb-ds-file" type="file" accept="application/pdf,.pdf" hidden>
						<button type="button" class="secondary-button" id="pb-ds-library">查库手册</button>
						<button type="button" class="secondary-button" id="pb-ds-auto-search" title="联网搜索器件型号，不自动下载">自动搜索候选</button>
						<button type="button" class="secondary-button" id="pb-ds-vision-config">视觉模型配置</button>
						<span class="pb-ds-url-row">
							<input id="pb-ds-url" maxlength="4096" placeholder="粘贴公网 HTTPS 的 PDF 直链，或选择搜索候选" aria-label="PDF 直链">
							<button type="button" class="secondary-button" id="pb-ds-download">下载并解析</button>
							<button type="button" class="secondary-button" id="pb-ds-open-url">打开原页下载</button>
						</span>
					</div>
					<div class="pb-ds-hits" id="pb-ds-candidates"></div>
					<div class="pb-ds-notice" id="pb-ds-notice" hidden></div>
					<div class="pb-ds-docs" id="pb-ds-docs"></div>
				</fieldset>
				<section id="pb-ds-doc-view" hidden>
					<div class="pb-ds-doc-head">
						<button type="button" class="secondary-button" id="pb-ds-back">← 返回列表</button>
						<div class="pb-ds-doc-title-wrap"><b id="pb-ds-doc-title"></b><small id="pb-ds-doc-meta"></small></div>
						<div class="pb-ds-doc-actions">
							<button type="button" class="secondary-button" id="pb-ds-allow-current" hidden>授权 Agent 读取</button>
							<button type="button" class="secondary-button" id="pb-ds-knowledge">知识档案</button>
							<button type="button" class="primary-button" id="pb-ds-ai-ask">AI 分析</button>
						</div>
					</div>
					<div class="pb-ds-card-warning" id="pb-ds-version-warning" hidden></div>
					<div class="pb-ds-viewer">
						<div class="pb-ds-page">
							<div class="pb-ds-page-nav">
								<button type="button" class="secondary-button" id="pb-ds-prev">‹ 上一页</button>
								<input id="pb-ds-page-input" type="number" min="1" aria-label="跳转到页码">
								<span class="pb-ds-page-total" id="pb-ds-page-total"></span>
								<button type="button" class="secondary-button" id="pb-ds-next">下一页 ›</button>
								<button type="button" class="secondary-button" id="pb-ds-analyze" title="确认后仅发送本页图片给视觉模型">识别参考电路</button>
							</div>
							<div class="pb-ds-figure" id="pb-ds-figure" hidden></div>
							<div class="pb-ds-page-canvas">
								<img id="pb-ds-page-img" alt="PDF 页面预览" hidden>
								<div class="pb-ds-page-placeholder" id="pb-ds-page-placeholder">页面渲染中…</div>
							</div>
						</div>
						<div class="pb-ds-text">
							<div class="pb-ds-text-tools">
								<input id="pb-ds-search" maxlength="384" placeholder="搜索正文与读图摘要，空格分词" aria-label="搜索正文与读图摘要">
								<button type="button" class="secondary-button" id="pb-ds-search-btn">搜索</button>
								<button type="button" class="secondary-button" id="pb-ds-search-cancel" hidden>取消</button>
								<span class="pb-ds-search-status" id="pb-ds-search-status" role="status"></span>
							</div>
							<div class="pb-ds-hits" id="pb-ds-hits"></div>
							<pre class="pb-ds-text-pre" id="pb-ds-text"></pre>
						</div>
					</div>
				</section>
			</div>
			<div class="pb-ds-foot">
				<span id="pb-ds-status" role="status" aria-live="polite"></span>
				<button type="button" class="secondary-button" id="pb-ds-cancel-op" hidden>取消操作</button>
			</div>`;
		document.body.append(dialog);
		dialog.onclose = () => {
			if (!dialog.open)
				reset();
		};
		dialog.onkeydown = event => event.stopPropagation();
		el('close').onclick = () => dialog.close();
		el('back').onclick = () => showList();
		el('all').onclick = toggleSaved;
		el('device').onchange = () => applyDevice();
		for (const id of ['custom-model', 'custom-supplier']) {
			el(id).oninput = () => applyDevice(null, true);
			el(id).onchange = () => applyDevice();
		}
		el('agent-enabled').onchange = changeAgent;
		el('import-file').onclick = () => el('file').click();
		el('file').onchange = () => {
			const file = el('file').files[0];
			el('file').value = '';
			if (file)
				void importPdf(file);
		};
		el('download').onclick = () => importPdf();
		el('auto-search').onclick = searchCandidates;
		el('open-url').onclick = () => run('正在打开原始地址…', async () => {
			await host('openManual', { url: el('url').value.trim() });
			return '请从原页保存 PDF 后导入本地文件。';
		});
		el('library').onclick = searchLibraryManuals;
		el('allow-current').onclick = allowCurrentManual;
		el('cancel-update').onclick = () => setUpdate(null);
		el('vision-config').onclick = openVisionConfig;
		el('prev').onclick = () => goPage(state.doc.page - 1);
		el('next').onclick = () => goPage(state.doc.page + 1);
		el('page-input').onchange = () => goPage(el('page-input').value);
		el('analyze').onclick = analyzeFigure;
		el('search-btn').onclick = () => searchIndex(false);
		el('knowledge').onclick = () => searchIndex(true);
		el('search-cancel').onclick = () => {
			state.doc.search++;
			el('search-cancel').hidden = true;
			el('search-status').textContent = '搜索已取消';
		};
		el('ai-ask').onclick = () => aiAsk(state.doc.meta);
		el('cancel-op').onclick = () => finishJob('已取消操作。');
		for (const [id, action] of [['url', 'download'], ['search', 'search-btn'], ['page-input', 'page-input']]) {
			el(id).onkeydown = (event) => {
				if (event.key === 'Enter' && !event.isComposing) {
					event.preventDefault();
					if (id === 'page-input')
						goPage(el(id).value);
					else
						el(action).click();
				}
			};
		}
		state.visionDialog = buildVisionDialog();
		return dialog;
	}

	function normalize({ model, supplierId, nodeId, nodeTitle }) {
		return { model: String(model || '').trim().replace(/\s+/g, ' '), supplierId: String(supplierId || '').trim().toUpperCase(), nodeId, nodeTitle };
	}

	function deviceKey(device) {
		return JSON.stringify([device.model, device.supplierId]);
	}

	function reset() {
		state.visionDialog.close();
		state.visionToken++;
		for (const id of ['custom-model', 'custom-supplier', 'vision-base', 'vision-model', 'vision-key', 'file'])
			el(id).value = '';
		state.devices.clear();
		state.device = null;
		state.docs = [];
		state.allSaved = false;
		el('device').replaceChildren();
		el('project').textContent = '';
		updateScope();
		showList();
	}

	function updateScope() {
		el('all').textContent = state.allSaved ? '返回当前器件' : '查看全部手册';
		el('all').setAttribute('aria-pressed', String(state.allSaved));
		el('device-controls').hidden = state.allSaved;
		state.dialog.querySelector('.pb-ds-toolbar').hidden = state.allSaved;
		el('candidates').hidden = state.allSaved;
		el('ai-ask').hidden = state.allSaved;
		el('analyze').hidden = state.allSaved;
	}

	function toggleSaved() {
		if (state.job && !state.job.cancellable)
			return;
		state.allSaved = !state.allSaved;
		state.savedLoaded = false;
		state.docs = [];
		updateScope();
		showList();
		if (!state.allSaved) {
			state.device = null;
			return applyDevice();
		}
		return run('正在读取全部已保存手册…', async (job) => {
			const docs = await host('listSaved');
			if (!job.current())
				return;
			state.docs = docs.filter(meta => !meta.temporary);
			state.savedLoaded = true;
			renderDocs();
			return `已读取 ${state.docs.length} 本已保存手册，全部视图仅供本地查看。`;
		}, true);
	}

	async function open(env = {}) {
		state.dialog ||= buildDialog();
		reset();
		state.env = env;
		el('project').textContent = env.projectId ? `工程：${env.projectId}` : '未绑定工程';
		el('agent-enabled').checked = env.agentEnabled !== false;
		el('agent-enabled').disabled = typeof env.onAgentChange !== 'function';
		const focus = env.focus && normalize(env.focus);
		const select = el('device');
		for (const raw of [...(env.devices || []), focus]) {
			if (!raw?.model)
				continue;
			const device = normalize(raw);
			const key = deviceKey(device);
			if (!device.model || state.devices.has(key))
				continue;
			state.devices.set(key, device);
			const label = [device.nodeTitle, device.model, device.supplierId].filter(Boolean).join(' · ');
			select.add(new Option(label, key));
		}
		select.add(new Option('自定义型号（不在电源树中）…', '__custom'));
		if (focus?.model)
			select.value = deviceKey(focus);
		if (!state.dialog.open)
			state.dialog.showModal();
		await applyDevice(env.focus);
	}

	async function changeAgent() {
		if (state.allSaved)
			return;
		const box = el('agent-enabled');
		const env = state.env;
		box.disabled = true;
		try {
			await env.onAgentChange(box.checked);
		}
		catch (error) {
			if (state.env === env) {
				box.checked = !box.checked;
				status(message(error), true);
			}
		}
		finally {
			if (state.env === env)
				box.disabled = false;
		}
	}

	function applyDevice(focus, typing = false) {
		if (state.allSaved)
			return;
		const key = el('device').value;
		const custom = key === '__custom';
		el('device-custom').hidden = !custom;
		const device = custom ? normalize({ model: el('custom-model').value, supplierId: el('custom-supplier').value }) : state.devices.get(key);
		if (custom && state.device?.custom && deviceKey(state.device) === deviceKey(device))
			return;
		state.device = device?.model ? { ...device, custom } : null;
		state.docs = [];
		showList();
		if (!state.device)
			return;
		const load = () => run('正在读取资料列表…', async (job) => {
			const docs = await host('list');
			if (!job.current())
				return;
			state.docs = docs;
			renderDocs();
			if (focus?.docId) {
				const meta = docs.find(item => item.id === focus.docId);
				if (!meta)
					throw new Error('未找到引用的资料，可能已删除或属于其他器件。');
				await openDoc(meta, job, focus);
			}
		}, true);
		if (!typing)
			return load();
		state.timer = setTimeout(load, 200);
	}

	function renderDocs() {
		const box = el('docs');
		box.replaceChildren();
		el('scope-note').textContent = state.allSaved
			? `全部已保存手册 · ${state.savedLoaded ? `${state.docs.length} 本` : '尚未载入列表'} · 仅本地查看，不改变 Agent 授权`
			: '当前工程 · 当前器件';
		el('notice').hidden = Boolean(state.docs.length);
		el('notice').textContent = state.allSaved
			? state.savedLoaded ? '还没有持久化保存的手册。候选链接和仅本次会话的临时资料不在此列；可返回当前器件导入 PDF。' : '尚未读取全部已保存手册列表。'
			: state.device
				? '还没有保存的资料。可导入不超过 20 MiB 的 PDF，核对内容后再开启「允许 Agent 读取」。'
				: '请选择或填写器件型号，也可点击「查看全部手册」浏览已保存的资料。';
		for (const meta of state.docs) {
			const card = make('div', 'pb-ds-card', '');
			const head = make('div', 'pb-ds-card-head', '');
			head.append(make('b', '', meta.title), make('span', 'pb-ds-badge', meta.source === 'url' ? '链接' : '本地'));
			if (meta.revision)
				head.append(make('span', 'pb-ds-badge', `版本 ${meta.revision}`));
			if (meta.figurePages?.length)
				head.append(make('span', 'pb-ds-badge pb-ds-badge-figure', `已读图 ${meta.figurePages.length} 页`));
			if (meta.temporary)
				head.append(make('span', 'pb-ds-badge pb-ds-badge-warn', '仅本次会话'));
			if (meta.cachedAt)
				head.append(make('span', 'pb-ds-badge', '自动缓存 · 满额可淘汰'));
			const updated = new Date(meta.updatedAt).toLocaleString('zh-CN', { hour12: false });
			card.append(head, make('small', 'pb-ds-card-meta', `共 ${meta.pageCount} 页 · 可读 ${meta.readablePages} 页 · ${Math.ceil(meta.sizeBytes / 1024)} KiB · 更新于 ${updated}`));
			if (meta.url) {
				const url = make('div', 'pb-ds-card-url', meta.url);
				url.title = meta.url;
				card.append(url);
			}
			if (meta.warning)
				card.append(make('div', 'pb-ds-card-warning', meta.warning));
			if (state.allSaved) {
				const actions = make('div', 'pb-ds-card-actions', '');
				actions.append(button('查看', () => run('正在打开 PDF…', job => openDoc(meta, job), true), 'primary-button'));
				card.append(make('small', 'pb-ds-card-meta', ownerLabel(meta)), actions);
				box.append(card);
				continue;
			}
			const allow = make('label', 'pb-ds-allow', '');
			const checkbox = document.createElement('input');
			checkbox.type = 'checkbox';
			checkbox.checked = meta.allowAi === true;
			checkbox.onchange = () => {
				const allowAi = checkbox.checked;
				checkbox.checked = meta.allowAi;
				void run('正在保存授权…', async (job) => {
					const saved = await host('access', { id: meta.id, allowAi });
					if (job.current()) {
						Object.assign(meta, saved);
						renderDocs();
						return allowAi ? '已允许 Agent 读取此资料。' : '已关闭此资料的读取授权。';
					}
				});
			};
			allow.append(checkbox, document.createTextNode('允许 Agent 读取正文与读图摘要（相关片段可发送给模型）'));
			const actions = make('div', 'pb-ds-card-actions', '');
			const ask = button('AI 分析', () => aiAsk(meta));
			setAskAccess(ask, meta);
			actions.append(button('查看', () => run('正在打开 PDF…', job => openDoc(meta, job), true), 'primary-button'), button('更新', () => setUpdate(meta)), ask, button('删除', () => removeDoc(meta), 'danger-button'));
			card.append(allow, actions);
			box.append(card);
		}
	}

	function setUpdate(meta) {
		state.update = meta;
		el('update').hidden = !meta;
		el('update-text').textContent = meta ? `替换《${meta.title}》：请填写新版本并导入 PDF。更新会清除旧读图摘要并关闭读取授权。` : '';
		el('revision').value = '';
		el('url').value = '';
		el('candidates').replaceChildren();
		state.dialog.querySelector('.pb-ds-body').scrollTop = 0;
		if (meta)
			el('revision').focus();
	}

	function removeDoc(meta) {
		return run('等待删除确认…', async (job) => {
			if (!await confirmAction(`删除《${meta.title}》？资料、读图摘要和授权将同时删除，无法恢复。`, '删除') || !job.current())
				return;
			progress('正在删除资料…');
			await host('delete', { id: meta.id }, 60000);
			if (!job.current())
				return;
			if (state.update === meta)
				setUpdate(null);
			state.docs = state.docs.filter(item => item !== meta);
			renderDocs();
			return '已删除资料。';
		});
	}

	function searchCandidates() {
		el('candidates').replaceChildren();
		return run('正在联网搜索 PDF 候选…', async (job) => {
			const { results } = await host('search', {}, 60000);
			if (!job.current())
				return;
			const box = el('candidates');
			for (const { title, url, snippet } of results || []) {
				if (!/^https:\/\/[^\s/]+/i.test(url))
					continue;
				box.append(button(`${title || '候选资料'}\n${url}\n${snippet || ''}`, () => {
					el('url').value = url;
					el('url').focus();
					status('已填入候选链接。请确认来源和 PDF 直链后点击「下载并解析」。');
				}, 'pb-ds-hit'));
			}
			return box.childElementCount ? '点击候选只填入链接，不会自动下载。' : '未找到 HTTPS 候选，请粘贴 PDF 直链或导入本地文件。';
		}, true);
	}

	function searchLibraryManuals() {
		return run('正在查嘉立创器件库…', async (job) => {
			const box = el('candidates');
			box.replaceChildren();
			const { links, note } = await host('library');
			if (!job.current())
				return;
			for (const url of links || []) {
				const row = make('div', 'pb-ds-hit-note', url);
				row.append(button('尝试导入 PDF', () => {
					el('url').value = url;
					void importPdf(undefined, true);
				}), button('打开原页下载', () => run('正在打开手册入口…', async () => {
					await host('openManual', { url });
					return '若打开的是预览页，请下载 PDF 后选择「导入本地 PDF」。';
				})));
				box.append(row);
			}
			return note;
		});
	}

	function allowCurrentManual() {
		if (state.allSaved)
			return;
		return run('等待资料授权…', async (job) => {
			const doc = state.doc;
			if (!doc || doc.meta.allowAi || !await confirmAction(`允许 Agent 读取《${doc.meta.title}》的正文和已保存图摘？相关片段可能发送给已配置的对话模型。`, '授权读取') || !job.current() || state.doc !== doc)
				return;
			Object.assign(doc.meta, await host('access', { id: doc.meta.id, allowAi: true }));
			if (!job.current() || state.doc !== doc)
				return;
			el('doc-meta').textContent += ' · 已授权 Agent 读取';
			el('allow-current').hidden = true;
			setAskAccess(el('ai-ask'), doc.meta);
			renderDocs();
			return '已授权。点击「AI 分析」预填提问，再发送给 Agent。';
		});
	}

	function bytesToBase64(bytes) {
		const parts = [];
		for (let i = 0; i < bytes.length; i += 0x8000)
			parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
		return btoa(parts.join(''));
	}

	// 大文件避免 Uint8Array.from(string) 为每个字符额外分配迭代器元素。
	function base64ToBytes(data) {
		const raw = atob(data);
		const bytes = new Uint8Array(raw.length);
		for (let i = 0; i < raw.length; i++)
			bytes[i] = raw.charCodeAt(i);
		return bytes;
	}

	function readerFor(bytes) {
		if (!window.pbPdfReader?.open)
			throw new Error('离线 PDF 解析组件未加载，请使用打包后的扩展。');
		return window.pbPdfReader.open(bytes);
	}

	function importPdf(file, fromLibrary = false) {
		if (state.allSaved)
			return;
		return run(file ? '正在读取 PDF…' : '正在下载 PDF…', async (job) => {
			if (!state.device)
				throw new Error('请先选择或填写器件型号。');
			const existing = state.update;
			const revision = el('revision').value.trim();
			let bytes, title, url, base64;
			if (file) {
				if (file.size > 20 * 1024 * 1024)
					throw new Error('PDF 不能超过 20 MiB。');
				title = file.name;
				bytes = new Uint8Array(await file.arrayBuffer());
			}
			else {
				url = el('url').value.trim();
				if (!url)
					throw new Error('请先粘贴 PDF 原始 HTTPS 地址或浏览器 PDF 阅读器链接。');
				try {
					({ title, url, base64 } = await host('download', { url }, 60000));
				}
				catch (error) {
					if (fromLibrary)
						throw new Error(`${message(error)} 可点「打开原页下载」，下载 PDF 后本地导入。`);
					throw error;
				}
				if (!job.current())
					return;
				bytes = base64ToBytes(base64);
			}
			if (!job.current())
				return;
			progress('正在解析 PDF…', true);
			const reader = await readerFor(bytes);
			let closing;
			job.release = () => closing ||= reader.destroy().catch(() => {});
			const pages = [];
			let total = 0;
			let clipped = 0;
			let failed = 0;
			try {
				for (let page = 1; page <= reader.pageCount; page++) {
					if (!job.current())
						return;
					progress(`正在解析第 ${page}/${reader.pageCount} 页…`, true);
					let text = '';
					try {
						text = await reader.text(page);
					}
					catch {
						failed++;
					}
					if (text.length > 65536)
						clipped++;
					text = text.slice(0, 65536);
					total += text.length;
					if (total > 8 * 1024 * 1024)
						throw new Error('正文合计超过 8 Mi 字符，无法保存。请拆分手册后再导入。');
					pages.push(text);
					if (page % 10 === 0)
						await new Promise(resolve => setTimeout(resolve, 0));
				}
			}
			finally {
				await job.release();
				job.release = null;
			}
			if (!job.current())
				return;
			const warnings = [];
			if (failed || clipped)
				warnings.push(`正文索引：${failed} 页提取失败，${clipped} 页过长被截断。原始 PDF 不受影响。`);
			if (existing)
				warnings.push(`替换《${existing.title}》将清除旧读图摘要，新版正文默认可供 Agent 读取。`);
			if (warnings.length && !await confirmAction(`${warnings.join('\n')}\n是否继续？`, existing ? '确认替换' : '继续导入'))
				return '已取消导入。';
			if (!job.current())
				return;
			progress('正在保存资料…');
			const saved = await host('save', {
				id: existing?.id,
				revision,
				url,
				pages,
				base64: base64 || bytesToBase64(bytes),
				title: String(title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 256) || 'datasheet.pdf',
			}, 180000);
			if (!job.current())
				return;
			state.docs = [saved, ...state.docs.filter(item => item.id !== saved.id)];
			setUpdate(null);
			renderDocs();
			await openDoc(saved, job);
			return `资料已${existing ? '更新' : '保存'}${saved.temporary ? '（仅本次会话）' : ''}。Agent 可直接读取正文；可在列表中关闭。`;
		}, true);
	}

	function showList() {
		finishJob();
		const old = state.doc;
		state.doc = null;
		if (old)
			void old.reader.destroy().catch(() => {});
		setUpdate(null);
		el('list-view').hidden = false;
		el('doc-view').hidden = true;
		el('page-img').removeAttribute('src');
		el('page-img').hidden = true;
		el('search').value = '';
		el('search-cancel').hidden = true;
		el('ai-ask').disabled = true;
		for (const id of ['text', 'figure', 'hits', 'search-status', 'doc-title', 'doc-meta', 'version-warning'])
			el(id).replaceChildren();
		renderDocs();
	}

	async function openDoc(meta, job, focus = {}) {
		progress('正在打开 PDF…', true);
		const allSaved = state.allSaved;
		const data = await readDocument('pdf', meta, {}, 120000, allSaved);
		if (!job.current())
			return;
		const reader = await readerFor(base64ToBytes(data));
		if (!job.current()) {
			await reader.destroy().catch(() => {});
			return;
		}
		state.doc = { meta, reader, allSaved, page: 0, search: 0, view: 0 };
		setUpdate(null);
		el('list-view').hidden = true;
		el('doc-view').hidden = false;
		el('doc-title').textContent = meta.title;
		el('doc-meta').textContent = [
			`共 ${reader.pageCount} 页`,
			`可读 ${meta.readablePages} 页`,
			meta.revision && `版本 ${meta.revision}`,
			allSaved ? `${ownerLabel(meta)} · 全库只读` : meta.allowAi ? '已允许 Agent 读取' : '未允许 Agent 读取 · 请返回列表授权',
			meta.temporary && '仅本次会话',
			meta.warning,
		].filter(Boolean).join(' · ');
		const warning = el('version-warning');
		warning.hidden = !focus.updatedAt || focus.updatedAt === meta.updatedAt;
		warning.textContent = warning.hidden ? '' : '这份资料在引用后已更新，可能已被替换。当前显示最新版本，请重新核对页码与内容。';
		setAskAccess(el('ai-ask'), meta);
		el('allow-current').hidden = allSaved || Boolean(meta.allowAi);
		el('page-total').textContent = `/ ${reader.pageCount}`;
		el('page-input').max = String(reader.pageCount);
		goPage(focus.page || 1);
	}

	// 页渲染、索引检索、写操作分别校验身份；来回翻到相同页也不能复用旧确认。
	function goPage(value) {
		const doc = state.doc;
		if (!doc)
			return;
		const page = Math.max(1, Math.min(doc.reader.pageCount, Math.round(Number(value)) || doc.page || 1));
		el('page-input').value = String(page);
		if (doc.page === page)
			return;
		if (state.job?.figure && !state.job.sent)
			finishJob('页码已变更，已取消发送。');
		doc.page = page;
		const view = ++doc.view;
		const current = () => state.doc === doc && view === doc.view;
		el('prev').disabled = page === 1;
		el('next').disabled = page === doc.reader.pageCount;
		const img = el('page-img');
		const placeholder = el('page-placeholder');
		img.hidden = true;
		img.removeAttribute('src');
		placeholder.hidden = false;
		placeholder.textContent = `正在渲染第 ${page} 页…`;
		const pre = el('text');
		pre.scrollTop = 0;
		pre.textContent = '正在读取正文…';
		showFigure(page, '');
		doc.preview = doc.reader.render(page, 1600);
		doc.preview.then((url) => {
			if (current()) {
				img.src = url;
				img.hidden = false;
				placeholder.hidden = true;
			}
		}).catch((error) => {
			if (current())
				placeholder.textContent = `第 ${page} 页渲染失败：${message(error)}`;
		});
		doc.reader.text(page).then((text) => {
			if (current())
				pre.textContent = text || '本页没有可提取的文字，请查阅原图。';
		}).catch((error) => {
			if (current())
				pre.textContent = `读取失败：${message(error)}`;
		});
		if (doc.meta.figurePages?.includes(page)) {
			const version = doc.meta.updatedAt;
			readDocument('query', doc.meta, { request: { tool: 'readDatasheetFigure', page } }, 30000, doc.allSaved).then((result) => {
				if (current() && version === doc.meta.updatedAt)
					showFigure(page, result.pages[0]?.figure || result.note);
			}).catch((error) => {
				if (current() && version === doc.meta.updatedAt)
					status(`读取图摘失败：${message(error)}`, true);
			});
		}
	}

	function showFigure(page, summary) {
		const box = el('figure');
		box.hidden = !summary;
		box.replaceChildren();
		if (summary)
			box.append(make('b', '', `第 ${page} 页读图摘要 · 请对照原图核实`), make('div', 'pb-ds-figure-text', summary));
	}

	async function searchIndex(knowledge) {
		const doc = state.doc;
		if (!doc)
			return;
		const token = ++doc.search;
		const current = () => doc === state.doc && token === doc.search;
		const box = el('hits');
		const info = el('search-status');
		box.replaceChildren();
		el('search-cancel').hidden = false;
		info.textContent = '正在查询…';
		try {
			const keywords = el('search').value.trim().split(/\s+/).filter(Boolean);
			const request = knowledge ? { tool: 'getDeviceKnowledge' } : { tool: 'searchDatasheetContent', keywords };
			const result = await readDocument('query', doc.meta, { request }, 60000, doc.allSaved);
			if (!current())
				return;
			const items = knowledge ? result.knowledge || [] : result.pages;
			info.textContent = `${knowledge ? '知识档案' : '匹配'} ${items.length} 条${result.truncated ? '（已截取）' : ''}`;
			if (result.note)
				box.append(make('div', 'pb-ds-hit-note', result.note));
			for (const item of items) {
				const parts = [`第 ${item.page} 页${item.topic ? ` · ${item.topic}` : ''}`];
				if (item.text)
					parts.push(`${item.source === 'figure' ? '读图摘要' : '正文'}：${item.text}`);
				if (item.figure)
					parts.push(`读图摘要：${item.figure}`);
				box.append(button(parts.join('\n'), () => goPage(item.page), 'pb-ds-hit'));
			}
		}
		catch (error) {
			if (current())
				info.textContent = `查询失败：${message(error)}`;
		}
		finally {
			if (current())
				el('search-cancel').hidden = true;
		}
	}

	function buildVisionDialog() {
		const dialog = document.createElement('dialog');
		dialog.id = 'pb-ds-vision-dialog';
		dialog.className = 'pb-ds pb-ds-vision';
		dialog.setAttribute('aria-label', '视觉模型配置');
		dialog.innerHTML = `
			<div class="modal-heading pb-ds-head">
				<div><span class="eyebrow">POWER BUDGET · VISION</span><h2>视觉模型配置</h2></div>
				<button type="button" class="icon-button" id="pb-ds-vision-close" aria-label="关闭视觉模型配置">×</button>
			</div>
			<div class="pb-ds-vision-body">
				<p class="pb-ds-vision-note">视觉模型独立于对话模型。每次识图前都需要确认，仅发送指定单页 JPEG（最大 4 MiB）、器件型号和页码。保存配置不会发送页面。</p>
				<label>接口地址<input id="pb-ds-vision-base" maxlength="4096" placeholder="https://api.example.com"></label>
				<label>视觉模型<input id="pb-ds-vision-model" maxlength="200" placeholder="如 qwen-vl-plus"></label>
				<label>API Key<input id="pb-ds-vision-key" type="password" autocomplete="off" maxlength="4096" placeholder="留空保持原 Key；切换地址请重新输入"></label>
				<div class="pb-ds-vision-status" role="status" id="pb-ds-vision-status"></div>
			</div>
			<div class="modal-actions">
				<button type="button" class="secondary-button" id="pb-ds-vision-clear">清除配置</button>
				<button type="button" class="secondary-button" id="pb-ds-vision-cancel">取消</button>
				<button type="button" class="primary-button" id="pb-ds-vision-save">保存</button>
			</div>`;
		document.body.append(dialog);
		dialog.onkeydown = event => event.stopPropagation();
		dialog.onclose = () => {
			if (!dialog.open)
				el('vision-key').value = '';
		};
		el('vision-close').onclick = el('vision-cancel').onclick = () => dialog.close();
		el('vision-clear').onclick = () => visionConfig(true, true);
		el('vision-save').onclick = () => visionConfig(true, false);
		return dialog;
	}

	function openVisionConfig() {
		if (state.allSaved)
			return;
		for (const id of ['vision-base', 'vision-model', 'vision-key'])
			el(id).value = '';
		state.visionDialog.showModal();
		return visionConfig(false);
	}

	async function visionConfig(save, clear = false) {
		const token = ++state.visionToken;
		const current = () => token === state.visionToken && state.visionDialog.open;
		const info = el('vision-status');
		const fields = state.visionDialog.querySelectorAll('input, #pb-ds-vision-clear, #pb-ds-vision-save');
		fields.forEach(field => field.disabled = true);
		info.classList.remove('pb-ds-error');
		info.textContent = save ? '正在保存配置…' : '正在读取配置…';
		try {
			const config = save
				? await host('saveVisionConfig', {
						clear,
						baseUrl: el('vision-base').value,
						model: el('vision-model').value,
						apiKey: clear ? '' : el('vision-key').value,
					})
				: await host('visionConfig');
			if (!current())
				return;
			el('vision-base').value = config.baseUrl || '';
			el('vision-model').value = config.model || '';
			el('vision-key').value = '';
			info.textContent = config.configured ? `${save ? '已保存' : '已配置'}：${config.model}` : clear ? '配置已清除。' : '尚未配置视觉模型，无法读图。';
		}
		catch (error) {
			if (current()) {
				info.textContent = message(error);
				info.classList.add('pb-ds-error');
			}
		}
		finally {
			if (current())
				fields.forEach(field => field.disabled = false);
		}
	}

	function analyzeFigure() {
		const doc = state.doc;
		if (state.allSaved || !doc)
			return;
		const { page, view, meta } = doc;
		const { id, updatedAt } = meta;
		return run('正在检查视觉模型配置…', async (job) => {
			job.figure = true;
			const samePage = () => job.current() && state.doc === doc && doc.view === view && meta.updatedAt === updatedAt;
			const config = await host('visionConfig');
			if (!samePage())
				return;
			if (!config.configured) {
				void openVisionConfig();
				return '请先配置视觉模型，再点击「识别参考电路」。';
			}
			progress('等待单页发送确认…', true);
			const ok = await confirmAction(`将《${meta.title}》第 ${page} 页的单页 JPEG（最大 4 MiB）、器件型号及页码发送至以下视觉模型？\n\n${config.baseUrl} / ${config.model}\n\n结果将保存为该页读图摘要，已有摘要将被覆盖。请对照原图核实。`, '发送本页');
			if (!ok || !samePage())
				return '已取消发送。';
			progress(`正在渲染第 ${page} 页…`, true);
			let image;
			for (const edge of [1600, 1200, 1000, 800]) {
				image = await (edge === 1600 ? doc.preview : doc.reader.render(page, edge));
				if (!samePage())
					return;
				if (image.length <= 4 * 1024 * 1024 * 4 / 3)
					break;
				image = '';
			}
			if (!image)
				throw new Error('当前页渲染图过大，无法发送。');
			job.sent = true;
			progress(`正在识别第 ${page} 页并保存摘要…`);
			const { summary, meta: saved } = await host('figure', {
				id,
				page,
				image,
				updatedAt,
				baseUrl: config.baseUrl,
				visionModel: config.model,
			}, 120000);
			if (!job.current())
				return;
			Object.assign(meta, saved);
			if (doc.page === page)
				showFigure(page, summary);
			return `已保存第 ${page} 页的读图摘要。`;
		}, true);
	}

	function setAskAccess(node, meta) {
		node.disabled = state.allSaved || meta.allowAi !== true;
		node.title = state.allSaved ? '全部手册视图仅供本地查看' : node.disabled ? '请先在列表中允许 Agent 读取此资料' : '只预填分析任务，不自动发送';
	}

	async function aiAsk(meta) {
		if (state.allSaved || meta.allowAi !== true || !state.device)
			return;
		const { model, supplierId, nodeId } = state.device;
		const draft = `请依据 ${model} 的数据手册（资料ID ${meta.id}）分析典型应用电路、推荐参数与引脚连接。引用时标注 PDF 页码，区分正文和读图摘要，未读图或不确定的部分请明确说明。`;
		const env = state.env;
		try {
			if (!env.onAsk)
				throw new Error('当前编辑器不支持预填分析任务。');
			await env.onAsk(draft, { model, supplierId, docId: meta.id, nodeId });
			if (state.env === env)
				state.dialog.close();
		}
		catch (error) {
			if (state.env === env)
				status(message(error), true);
		}
	}

	window.pbDatasheetPanel = {
		open,
		openSource: focus => open({ ...state.env, focus }),
		isOpen: () => Boolean(state.dialog?.open),
	};
})();
