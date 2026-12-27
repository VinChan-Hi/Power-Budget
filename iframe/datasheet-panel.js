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
		job: null,
		reader: null,
		localImport: null,
		importFile: null,
		cardClickTimer: null,
		lastCardPress: null,
		timer: null,
		allSaved: false,
		savedLoaded: false,
	};
	const el = id => document.getElementById(`pb-ds-${id}`);
	const message = error => String(error?.message || error);
	const MANUAL_CARD_CLICK_DELAY = 500;
	const MANUAL_CARD_DOUBLE_CLICK_WINDOW = 900;
	const MANUAL_CARD_SECOND_CLICK_DISTANCE = 24;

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
		if (!savedRead) {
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
		const projectName = String(meta.projectName || (meta.projectId === state.env.projectId ? state.env.projectName : '') || '未知工程').trim();
		return [meta.model, meta.supplierId, projectName].filter(Boolean).join(' · ');
	}

	/** 放大后的 PDF 滚动区支持按住右键拖动平移；100% 及以下保留默认右键菜单。 */
	function bindRightDragPan(scroll, enabled) {
		let pan = null;
		const stop = (event) => {
			if (!pan || (event?.pointerId !== undefined && event.pointerId !== pan.pointerId))
				return;
			try { scroll.releasePointerCapture?.(pan.pointerId); } catch { /* 指针已释放 */ }
			scroll.classList.remove('is-panning');
			pan = null;
		};
		scroll.addEventListener('pointerdown', (event) => {
			if (event.button !== 2 || (event.pointerType && event.pointerType !== 'mouse') || !enabled())
				return;
			event.preventDefault();
			pan = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
			try { scroll.setPointerCapture?.(event.pointerId); } catch { /* 不支持 capture 时仍可继续移动 */ }
			scroll.classList.add('is-panning');
		});
		scroll.addEventListener('pointermove', (event) => {
			if (!pan || event.pointerId !== pan.pointerId)
				return;
			if ((event.buttons & 2) === 0) {
				stop(event);
				return;
			}
			event.preventDefault();
			scroll.scrollLeft = pan.left - (event.clientX - pan.startX);
			scroll.scrollTop = pan.top - (event.clientY - pan.startY);
		});
		scroll.addEventListener('pointerup', (event) => {
			if (event.button === 2 || event.pointerId === pan?.pointerId)
				stop(event);
		});
		scroll.addEventListener('pointercancel', stop);
		scroll.addEventListener('lostpointercapture', stop);
		scroll.addEventListener('contextmenu', (event) => { if (enabled()) event.preventDefault(); });
		window.addEventListener('blur', stop);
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
		dialog.setAttribute('aria-label', '数据手册');
		dialog.innerHTML = `
			<div class="modal-heading pb-ds-head">
				<div><span class="eyebrow">POWER BUDGET · DATASHEETS</span><h2>数据手册</h2></div>
				<button type="button" class="icon-button" id="pb-ds-close" aria-label="关闭数据手册面板">×</button>
			</div>
				<div class="pb-ds-scope">
					<button type="button" class="secondary-button" id="pb-ds-all" aria-pressed="false">查看全部手册</button>
					<span id="pb-ds-scope-note">当前工程 · 当前器件</span>
					<button type="button" class="primary-button" id="pb-ds-reader-mode" title="缩小为 600×425 的 PDF 阅读窗口，可边看手册边改原理图">PDF 阅读模式</button>
				</div>
				<div class="pb-ds-device" id="pb-ds-device-controls">
				<label class="pb-ds-device-label">器件 <select id="pb-ds-device" aria-label="选择器件型号"></select></label>
				<span class="pb-ds-project" id="pb-ds-project"></span>
			</div>
			<div class="pb-ds-body">
				<fieldset id="pb-ds-list-view">
					<div class="pb-ds-toolbar pb-ds-search-toolbar">
						<input id="pb-ds-search-query" maxlength="256" placeholder="搜索嘉立创器件库：型号、C 编号或关键词，如 8MHz 晶振" aria-label="搜索嘉立创器件库">
						<button type="button" class="secondary-button" id="pb-ds-search">搜索</button>
						<button type="button" class="secondary-button" id="pb-ds-import-pdf" title="导入本地 PDF 到当前器件，或新建一个不属于任何节点的独立器件">导入PDF</button>
					</div>
					<div class="pb-ds-import-choice" id="pb-ds-import-choice" hidden role="dialog" aria-label="选择 PDF 导入位置">
						<div class="pb-ds-import-choice-head"><b>导入 PDF</b><span id="pb-ds-import-picked-name"></span></div>
						<label class="pb-ds-import-target"><input type="radio" name="pb-ds-import-target" id="pb-ds-import-target-current" value="current"> 导入到当前器件：<span id="pb-ds-import-current-label"></span></label>
						<label class="pb-ds-import-target"><input type="radio" name="pb-ds-import-target" id="pb-ds-import-target-new" value="new"> 新建独立器件（不关联任何节点）</label>
						<input id="pb-ds-import-new-name" maxlength="256" placeholder="输入新器件名称，如 X50328MSB2GI" aria-label="新器件名称">
						<small class="pb-ds-import-note">新器件只用于数据手册管理和 Agent 读取，不会加入电源树节点。</small>
						<div class="pb-ds-import-choice-actions">
							<button type="button" class="primary-button" id="pb-ds-import-confirm">确认导入</button>
							<button type="button" class="secondary-button" id="pb-ds-import-cancel">取消</button>
						</div>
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
								<span class="pb-ds-page-total" id="pb-ds-doc-zoom"></span>
							</div>
							<div class="pb-ds-doc-scroll" id="pb-ds-doc-scroll" tabindex="0" aria-label="PDF 页面滚动区">
								<div class="pb-ds-doc-pages" id="pb-ds-doc-pages"></div>
							</div>
						</div>
					</div>
				</section>
			</div>
			<div class="pb-ds-foot">
				<span id="pb-ds-status" role="status" aria-live="polite"></span>
				<button type="button" class="secondary-button" id="pb-ds-cancel-op" hidden>取消操作</button>
			</div>
			<div class="pb-ds-reader" id="pb-ds-reader" hidden>
				<div class="pb-ds-reader-bar">
					<select id="pb-ds-reader-select" class="pb-ds-reader-select" aria-label="选择本地数据手册"></select>
					<button type="button" class="pb-ds-reader-icon" id="pb-ds-reader-search" aria-label="搜索立创商店手册" title="搜索立创商店的芯片手册并自动导入">⌕</button>
					<div class="pb-ds-reader-searchbox" id="pb-ds-reader-searchbox" hidden>
						<input id="pb-ds-reader-query" maxlength="256" placeholder="输入芯片型号或 C 编号，回车搜索并导入" aria-label="搜索芯片手册">
						<button type="button" class="secondary-button" id="pb-ds-reader-search-go">搜索</button>
						<button type="button" class="secondary-button" id="pb-ds-reader-search-cancel">取消</button>
					</div>
					<span class="pb-ds-reader-page-indicator" id="pb-ds-reader-page-indicator" role="status">第 1 页 / 共 1 页</span>
					<button type="button" class="primary-button pb-ds-reader-expand" id="pb-ds-reader-expand">展开</button>
				</div>
				<div class="pb-ds-reader-results" id="pb-ds-reader-results" hidden></div>
				<div class="pb-ds-reader-scroll" id="pb-ds-reader-scroll" tabindex="0" aria-label="PDF 页面滚动区">
					<div class="pb-ds-reader-pages" id="pb-ds-reader-pages"></div>
				</div>
				<div class="pb-ds-reader-status" id="pb-ds-reader-status" role="status" aria-live="polite"></div>
			</div>
			<input type="file" id="pb-ds-local-file" accept="application/pdf,.pdf" hidden>`;
		document.body.append(dialog);
		dialog.onclose = () => {
			if (dialog.open)
				return;
			if (state.reader) {
				const request = state.env?.request;
				state.reader = null;
				if (typeof request === 'function')
					void request('restoreWindow', {}).catch(() => {});
			}
			reset();
		};
		dialog.onkeydown = event => {
			if (event.key === 'Escape' && state.reader) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			event.stopPropagation();
		};
		// 第一次单击的 500ms 定时器若先打开了查看页，第二次点击会落在查看页而不是卡片上。
		// 仍在 900ms 双击窗口内且没有点到控件时，把这次点击补判为双击并直接进入阅读模式。
		dialog.addEventListener('click', (event) => {
			if (!state.lastCardPress || state.reader)
				return;
			if (event.target?.closest?.('button, a, input, label, select, textarea')) {
				clearManualCardClick();
				return;
			}
			if (event.target?.closest?.('.pb-ds-card') || (!state.doc && !state.job))
				return;
			if (!isManualCardSecondPress(state.lastCardPress, event))
				return;
			const meta = state.lastCardPress.meta;
			clearManualCardClick();
			if (state.job)
				finishJob();
			event.preventDefault();
			event.stopPropagation();
			void enterReaderMode(meta, { closeOnExpand: true });
		});
		el('close').onclick = () => dialog.close();
		el('back').onclick = () => showList();
		el('all').onclick = toggleSaved;
		el('device').onchange = () => applyDevice();
		el('search').onclick = () => void searchDatasheets();
		el('search-query').onkeydown = (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				void searchDatasheets();
			}
		};
		el('import-pdf').onclick = () => {
			state.localImport = null;
			state.importFile = null;
			el('local-file').click();
		};
		el('local-file').onchange = () => {
			const file = el('local-file').files[0];
			el('local-file').value = '';
			const pending = state.localImport;
			state.localImport = null;
			if (!file)
				return;
			if (!pending) {
				openImportChoice(file);
				return;
			}
			if (pending.mode === 'reader')
				void importReaderLocalPdf(file, pending.candidate);
			else
				void importLocalDatasheet(file, pending.candidate);
		};
		el('import-target-current').onchange = () => syncImportChoice();
		el('import-target-new').onchange = () => syncImportChoice();
		el('import-confirm').onclick = () => confirmImportChoice();
		el('import-cancel').onclick = () => closeImportChoice();
		el('allow-current').onclick = allowCurrentManual;
		bindRightDragPan(el('doc-scroll'), () => Boolean(state.doc && (state.doc.zoom || 1) > 1.001));
		bindRightDragPan(el('reader-scroll'), () => Boolean(state.reader && (state.reader.zoom || 1) > 1.001));
		el('prev').onclick = () => goPage(state.doc.page - 1);
		el('next').onclick = () => goPage(state.doc.page + 1);
		el('page-input').onchange = () => goPage(el('page-input').value);
		el('reader-mode').onclick = () => void enterReaderMode();
		el('reader-expand').onclick = () => void exitReaderMode();
		el('reader-search').onclick = toggleReaderSearch;
		el('reader-search-go').onclick = () => void searchReaderManuals();
		el('reader-search-cancel').onclick = closeReaderSearch;
		el('reader-select').onchange = () => void selectReaderManual(Number(el('reader-select').value));
		el('doc-scroll').addEventListener('scroll', syncDocScroll, { passive: true });
		el('doc-scroll').addEventListener('wheel', (event) => {
			if (!state.doc || !(event.ctrlKey || event.metaKey))
				return;
			event.preventDefault();
			const delta = event.deltaY < 0 ? 0.1 : event.deltaY > 0 ? -0.1 : 0;
			if (delta) {
				const anchor = docAnchorAt(event.clientX, event.clientY);
				setDocZoom((state.doc.zoom || 1) + delta);
				keepDocAnchor(anchor, event.clientX, event.clientY);
			}
		}, { passive: false });
		el('reader-scroll').addEventListener('scroll', syncReaderScroll, { passive: true });
		el('reader-scroll').addEventListener('wheel', (event) => {
			if (!state.reader?.doc || !(event.ctrlKey || event.metaKey))
				return;
			event.preventDefault();
			const delta = event.deltaY < 0 ? 0.1 : event.deltaY > 0 ? -0.1 : 0;
			if (delta) {
				const anchor = readerAnchorAt(event.clientX, event.clientY);
				setReaderZoom((state.reader.zoom || 1) + delta);
				keepReaderAnchor(anchor, event.clientX, event.clientY);
			}
		}, { passive: false });
		el('reader-query').onkeydown = (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				void searchReaderManuals();
			}
		};
		el('ai-ask').onclick = () => aiAsk(state.doc.meta);
		el('cancel-op').onclick = () => finishJob('已取消操作。');
		el('page-input').onkeydown = (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				goPage(el('page-input').value);
			}
		};
		return dialog;
	}

	function normalize({ model, supplierId, nodeId, nodeTitle }) {
		return { model: String(model || '').trim().replace(/\s+/g, ' '), supplierId: String(supplierId || '').trim().toUpperCase(), nodeId, nodeTitle };
	}

	function deviceKey(device) {
		return JSON.stringify([device.model, device.supplierId]);
	}

	function reset() {
		clearManualCardClick();
		state.reader = null;
		state.dialog.classList.remove('is-reading');
		document.body.classList.remove('pb-ds-reading');
		el('reader').hidden = true;
		el('reader-pages').replaceChildren();
		el('reader-results').replaceChildren();
		el('reader-results').hidden = true;
		el('reader-searchbox').hidden = true;
		el('search-query').value = '';
		el('candidates').replaceChildren();
		state.localImport = null;
		state.importFile = null;
		el('local-file').value = '';
		el('import-choice').hidden = true;
		el('import-new-name').value = '';
		el('import-target-current').checked = false;
		el('import-target-new').checked = false;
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
		if (!select.options.length)
			select.add(new Option('请选择器件', ''));
		if (focus?.model)
			select.value = deviceKey(focus);
		if (!state.dialog.open)
			state.dialog.showModal();
		await applyDevice(env.focus);
		if (env.enterReader)
			await enterReaderMode(null, { closeOnExpand: true });
	}

	function applyDevice(focus) {
		if (state.allSaved)
			return;
		const device = state.devices.get(el('device').value);
		state.device = device?.model ? { ...device } : null;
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
		return load();
	}

	function renderDocs() {
		const box = el('docs');
		box.replaceChildren();
		el('scope-note').textContent = state.allSaved
			? `全部已保存手册 · ${state.savedLoaded ? `${state.docs.length} 本` : '尚未载入列表'} · 可查看或删除`
			: '当前工程 · 当前器件';
		el('notice').hidden = Boolean(state.docs.length) || Boolean(el('candidates').children.length);
		el('notice').textContent = state.allSaved
			? state.savedLoaded ? '还没有持久化保存的手册。仅本次会话的临时资料不在此列；可返回当前器件搜索嘉立创器件库并导入。' : '尚未读取全部已保存手册列表。'
			: state.device
				? '还没有保存的数据手册。请在上方搜索嘉立创器件库，可按型号、C 编号或关键词查找并导入。'
				: '请选择器件，或在上方搜索嘉立创器件库；也可点击「查看全部手册」浏览已保存的资料。';
		for (const meta of state.docs) {
			const card = make('div', 'pb-ds-card', '');
			bindManualCard(card, meta);
			const head = make('div', 'pb-ds-card-head', '');
			head.append(make('b', '', state.allSaved ? ownerLabel(meta) : meta.title), make('span', 'pb-ds-badge', meta.source === 'url' ? '链接' : '本地'));
			if (meta.revision)
				head.append(make('span', 'pb-ds-badge', `版本 ${meta.revision}`));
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
				actions.append(button('删除', () => removeDoc(meta), 'danger-button'));
				card.append(make('small', 'pb-ds-card-meta pb-ds-card-file', meta.title), actions);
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
			allow.append(checkbox, document.createTextNode('允许 Agent 读取（相关片段可发送给模型）'));
			const actions = make('div', 'pb-ds-card-actions', '');
			const ask = button('AI 分析', () => aiAsk(meta));
			setAskAccess(ask, meta);
			actions.append(button('查看', () => run('正在打开 PDF…', job => openDoc(meta, job), true), 'primary-button'), ask, button('删除', () => removeDoc(meta), 'danger-button'));
			card.append(allow, actions);
			box.append(card);
		}
	}

	function clearManualCardClick() {
		if (state.cardClickTimer) {
			window.clearTimeout(state.cardClickTimer);
			state.cardClickTimer = null;
		}
		state.cardClickTimer = null;
		state.lastCardPress = null;
	}

	function isManualCardSecondPress(press, event) {
		if (!press || performance.now() - press.at > MANUAL_CARD_DOUBLE_CLICK_WINDOW)
			return false;
		const x = Number(event.clientX) || 0;
		const y = Number(event.clientY) || 0;
		return Math.hypot(x - press.x, y - press.y) <= MANUAL_CARD_SECOND_CLICK_DISTANCE;
	}

	function bindManualCard(card, meta) {
		card.title = '单击查看数据手册；双击直接进入 PDF 阅读模式';
		card.addEventListener('click', (event) => {
			if (event.target?.closest?.('button, a, input, label, select, textarea')) {
				clearManualCardClick();
				return;
			}
			// 第二次单击（无论浏览器是否派发 dblclick、是否已经打开查看页）都直接进入阅读模式。
			if (state.lastCardPress?.meta === meta && isManualCardSecondPress(state.lastCardPress, event)) {
				const targetMeta = state.lastCardPress.meta;
				const hadPendingTimer = Boolean(state.cardClickTimer);
				clearManualCardClick();
				if (state.reader || !state.dialog?.open)
					return;
				if (hadPendingTimer) {
					if (state.doc || state.job)
						return;
				}
				else if (state.job) {
					finishJob();
				}
				void enterReaderMode(targetMeta, { closeOnExpand: true });
				return;
			}
			clearManualCardClick();
			state.lastCardPress = { meta, at: performance.now(), x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 };
			state.cardClickTimer = window.setTimeout(() => {
				state.cardClickTimer = null;
				if (state.doc || state.job || state.reader || !state.dialog?.open)
					return;
				void run('正在打开 PDF…', job => openDoc(meta, job), true);
			}, MANUAL_CARD_CLICK_DELAY);
		});
		card.addEventListener('dblclick', (event) => {
			if (event.target?.closest?.('button, a, input, label, select, textarea'))
				return;
			event.preventDefault();
			// 客户端未派发第二次 click 时的兜底；正常路径已由 click 中 pending 拦截。
			if (!state.lastCardPress || state.lastCardPress.meta !== meta)
				return;
			clearManualCardClick();
			if (state.job)
				finishJob();
			if (state.reader || !state.dialog?.open)
				return;
			void enterReaderMode(meta, { closeOnExpand: true });
		});
	}

	function removeDoc(meta) {
		return run('等待删除确认…', async (job) => {
			if (!await confirmAction(`删除《${meta.title}》？资料、正文索引和授权将同时删除，无法恢复。`, '删除') || !job.current())
				return;
			progress('正在删除资料…');
			if (state.allSaved) {
				await state.env.request('datasheet', {
					projectId: state.env.projectId,
					action: 'deleteSaved',
					document: { projectId: meta.projectId, model: meta.model, supplierId: meta.supplierId || '', id: meta.id },
				}, 60000);
			}
			else {
				await host('delete', { id: meta.id }, 60000);
			}
			if (!job.current())
				return;
			state.docs = state.docs.filter(item => item !== meta);
			renderDocs();
			return '已删除资料。';
		});
	}

	function libraryCandidateLabel(candidate) {
		return [candidate.name, candidate.supplierId, candidate.manufacturer].filter(Boolean).join(' · ');
	}

	function renderLibraryCandidates(box, results, onPick) {
		box.replaceChildren();
		for (const candidate of results.slice(0, 8)) {
			if (!candidate.links?.length) {
				box.append(make('div', 'pb-ds-hit-note', `${candidate.name} 当前无数据手册${candidate.supplierId ? ` · ${candidate.supplierId}` : ''}`));
				continue;
			}
			const row = button(libraryCandidateLabel(candidate), () => {
				box.hidden = true;
				void onPick(candidate);
			}, 'pb-ds-hit');
			row.title = `下载并导入 ${candidate.name} 的数据手册`;
			box.append(row);
		}
		box.hidden = false;
	}

	async function searchDatasheets() {
		if (state.allSaved || state.job)
			return;
		state.localImport = null;
		const query = el('search-query').value.trim();
		if (!query) {
			status('请输入器件型号、C 编号或关键词，如 8MHz 晶振。', true);
			return;
		}
		const resultBox = el('candidates');
		resultBox.replaceChildren();
		resultBox.hidden = true;
		let autoImport = null;
		await run('正在搜索嘉立创器件库…', async (job) => {
			const response = await state.env.request('datasheet', { projectId: state.env.projectId, action: 'librarySearch', query }, 60000);
			if (!job.current())
				return;
			const results = (response.results || []).filter(item => item?.name);
			if (!results.length) {
				resultBox.append(make('div', 'pb-ds-hit-note', `${query} 当前无数据手册`));
				resultBox.hidden = false;
				return `${query} 当前无数据手册`;
			}
			const exact = results.find(item => item.supplierId?.toUpperCase() === query.toUpperCase() || (!/\s/.test(query) && item.name.toUpperCase() === query.toUpperCase()));
			const target = exact || (results.length === 1 ? results[0] : null);
			if (target) {
				if (!target.links?.length) {
					const text = `${target.name} 当前无数据手册${target.supplierId ? ` · ${target.supplierId}` : ''}`;
					resultBox.append(make('div', 'pb-ds-hit-note', text));
					resultBox.hidden = false;
					return text;
				}
				autoImport = target;
				return `找到 ${target.name}，正在准备导入…`;
			}
			renderLibraryCandidates(resultBox, results, candidate => importLibraryCandidate(candidate));
			return `找到 ${results.length} 个嘉立创器件，点击带手册的器件下载并导入。`;
		}, true);
		if (autoImport)
			void importLibraryCandidate(autoImport);
	}

	function allowCurrentManual() {
		if (state.allSaved)
			return;
		return run('等待资料授权…', async (job) => {
			const doc = state.doc;
			if (!doc || doc.meta.allowAi || !await confirmAction(`允许 Agent 读取《${doc.meta.title}》的正文索引？相关片段可能发送给已配置的对话模型。`, '授权读取') || !job.current() || state.doc !== doc)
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

	function preferredLibraryDatasheetUrl(candidate) {
		const links = (candidate?.links || []).filter(link => /^https:\/\//i.test(link));
		return links.find(link => /^https:\/\/item\.szlcsc\.com\/datasheet\//i.test(link)) || links[0] || '';
	}

	function candidateBrowserUrls(candidate) {
		const urls = [];
		for (const link of candidate?.links || []) {
			if (/^https:\/\//i.test(link))
				urls.push(link);
		}
		urls.sort((a, b) => Number(/^https:\/\/item\.szlcsc\.com\/datasheet\//i.test(b)) - Number(/^https:\/\/item\.szlcsc\.com\/datasheet\//i.test(a)));
		if (/^C\d+$/i.test(candidate?.supplierId || ''))
			urls.push(`https://www.lcsc.com/product-detail/${candidate.supplierId.toUpperCase()}.html`);
		return [...new Set(urls)].slice(0, 3);
	}

	function showLibraryFallback(candidate, error, mode = 'list') {
		const box = el(mode === 'reader' ? 'reader-results' : 'candidates');
		box.replaceChildren();
		const card = make('div', 'pb-ds-fallback', '');
		const name = [candidate?.name, candidate?.supplierId].filter(Boolean).join(' · ');
		card.append(make('b', '', `${name || '数据手册'} · 下载失败`));
		card.append(make('div', 'pb-ds-fallback-text', message(error)));
		const urls = candidateBrowserUrls(candidate);
		if (urls.length)
			card.append(make('div', 'pb-ds-fallback-text', '浏览器地址（打开后下载 PDF）：'));
		for (const url of urls) {
			const line = make('div', 'pb-ds-fallback-url', '');
			const link = document.createElement('a');
			link.href = url;
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
			link.textContent = url;
			link.onclick = (event) => {
				event.preventDefault();
				void openCandidateBrowser(url, mode);
			};
			line.append(link);
			card.append(line);
		}
		const actions = make('div', 'pb-ds-fallback-actions', '');
		if (urls.length)
			actions.append(button('打开浏览器页面', () => void openCandidateBrowser(urls[0], mode)));
		actions.append(button('本地导入 PDF', () => {
			state.localImport = { candidate, mode };
			el('local-file').click();
		}, 'primary-button'));
		card.append(actions);
		box.append(card);
		box.hidden = false;
	}

	async function openCandidateBrowser(url, mode = 'list') {
		try {
			await state.env.request('datasheet', { projectId: state.env.projectId, action: 'openManual', url }, 15000);
			const text = '已打开浏览器原页。下载 PDF 后回到这里点「本地导入 PDF」选择文件。';
			if (mode === 'reader')
				setReaderStatus(text);
			else
				status(text);
		}
		catch (error) {
			const text = `无法打开浏览器：${message(error)} 请复制上方地址到浏览器打开。`;
			if (mode === 'reader')
				setReaderStatus(text, true);
			else
				status(text, true);
		}
	}

	async function extractPdfIndex(bytes, onProgress = () => {}) {
		if (bytes.length > 20 * 1024 * 1024)
			throw new Error('PDF 不能超过 20 MiB。');
		onProgress('正在解析 PDF…');
		const reader = await readerFor(bytes);
		const pages = [];
		let total = 0;
		let clipped = 0;
		let failed = 0;
		try {
			for (let page = 1; page <= reader.pageCount; page++) {
				onProgress(`正在解析第 ${page}/${reader.pageCount} 页…`);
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
			await reader.destroy().catch(() => {});
		}
		const warning = failed || clipped ? `正文索引：${failed} 页提取失败，${clipped} 页过长被截断。原始 PDF 不受影响。` : '';
		return { pages, warning };
	}

	async function saveCandidatePdf(candidate, { title, url, base64, pages }) {
		return state.env.request('datasheet', {
			projectId: state.env.projectId,
			action: 'save',
			model: candidate?.name || 'datasheet',
			supplierId: candidate?.supplierId || '',
			title: String(title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 256) || `${candidate?.name || 'datasheet'}.pdf`,
			url: url || '',
			base64,
			pages,
		}, 180000);
	}

	async function downloadLibraryCandidate(candidate, onProgress = () => {}) {
		const url = preferredLibraryDatasheetUrl(candidate);
		if (!url)
			throw new Error(`${candidate.name} 当前无数据手册`);
		onProgress('正在下载 PDF…');
		const downloaded = await state.env.request('datasheet', { projectId: state.env.projectId, action: 'download', url }, 60000);
		const { pages, warning } = await extractPdfIndex(base64ToBytes(downloaded.base64), onProgress);
		onProgress('正在保存资料…');
		const saved = await saveCandidatePdf(candidate, {
			title: downloaded.title || `${candidate.name}.pdf`,
			url: downloaded.url || url,
			base64: downloaded.base64,
			pages,
		});
		return { saved, warning };
	}

	async function adoptSavedCandidate(saved, candidate, job) {
		const key = deviceKey(normalize({ model: candidate?.name || saved.model || '', supplierId: candidate?.supplierId || saved.supplierId || '' }));
		let device = state.devices.get(key);
		if (!device) {
			device = normalize({ model: candidate?.name || saved.model || '', supplierId: candidate?.supplierId || saved.supplierId || '' });
			state.devices.set(key, device);
			el('device').add(new Option([device.model, device.supplierId].filter(Boolean).join(' · '), key));
			if (typeof state.env.onStandaloneDevice === 'function')
				state.env.onStandaloneDevice({ model: device.model, supplierId: device.supplierId || '' });
		}
		el('device').value = key;
		state.device = device;
		const docs = await host('list');
		if (!job.current())
			return false;
		state.docs = docs;
		const box = el('candidates');
		box.replaceChildren();
		box.hidden = true;
		renderDocs();
		await openDoc(saved, job);
		return true;
	}

	async function importLibraryCandidate(candidate) {
		if (state.allSaved || state.job)
			return;
		if (!candidate.links?.length) {
			status(`${candidate.name} 当前无数据手册`, true);
			return;
		}
		return run(`正在下载并导入 ${candidate.name} 的手册…`, async (job) => {
			try {
				const { saved, warning } = await downloadLibraryCandidate(candidate, text => progress(text, true));
				if (!job.current())
					return;
				if (!await adoptSavedCandidate(saved, candidate, job))
					return;
				return `资料已保存，Agent 可直接读取正文。${warning || ''}`;
			}
			catch (error) {
				showLibraryFallback(candidate, error, 'list');
				throw error;
			}
		}, true);
	}

	function importLocalDatasheet(file, candidate) {
		if (state.allSaved || state.job)
			return;
		return run(`正在读取本地 PDF：${file.name}…`, async (job) => {
			try {
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (bytes.length > 20 * 1024 * 1024)
					throw new Error('PDF 不能超过 20 MiB。');
				const { pages, warning } = await extractPdfIndex(bytes, text => progress(text, true));
				progress('正在保存资料…');
				const saved = await saveCandidatePdf(candidate, {
					title: file.name,
					url: preferredLibraryDatasheetUrl(candidate),
					base64: bytesToBase64(bytes),
					pages,
				});
				if (!job.current())
					return;
				if (!await adoptSavedCandidate(saved, candidate, job))
					return;
				return `已从本地 PDF 保存，Agent 可直接读取正文。${warning || ''}`;
			}
			catch (error) {
				showLibraryFallback(candidate, error, 'list');
				throw error;
			}
		}, true);
	}

	function syncImportChoice() {
		const creating = el('import-target-new').checked;
		el('import-new-name').disabled = !creating;
		if (creating)
			el('import-new-name').focus();
	}

	function openImportChoice(file) {
		if (state.allSaved || state.job)
			return;
		state.importFile = file;
		const hasDevice = Boolean(state.device?.model);
		el('import-picked-name').textContent = file.name;
		el('import-target-current').disabled = !hasDevice;
		el('import-current-label').textContent = hasDevice ? [state.device.model, state.device.supplierId].filter(Boolean).join(' · ') : '（未选择器件）';
		el('import-target-current').checked = hasDevice;
		el('import-target-new').checked = !hasDevice;
		el('import-new-name').value = file.name.replace(/\.pdf$/i, '').slice(0, 256);
		el('import-new-name').disabled = hasDevice;
		el('import-choice').hidden = false;
		el('candidates').hidden = true;
		if (!hasDevice)
			el('import-new-name').focus();
	}

	function closeImportChoice() {
		state.importFile = null;
		el('import-choice').hidden = true;
		el('import-new-name').value = '';
		el('import-target-current').checked = false;
		el('import-target-new').checked = false;
		el('candidates').hidden = !el('candidates').children.length;
	}

	function confirmImportChoice() {
		const file = state.importFile;
		if (!file) {
			closeImportChoice();
			return;
		}
		let candidate;
		if (el('import-target-current').checked) {
			if (!state.device?.model) {
				status('请先选择要导入的器件。', true);
				return;
			}
			candidate = { name: state.device.model, supplierId: state.device.supplierId || '', links: [] };
		}
		else {
			const name = el('import-new-name').value.trim().replace(/\s+/g, ' ');
			if (!name) {
				status('请输入新器件名称。', true);
				el('import-new-name').focus();
				return;
			}
			if (name.length > 256) {
				status('新器件名称不能超过 256 个字符。', true);
				return;
			}
			candidate = { name, supplierId: '', links: [] };
		}
		closeImportChoice();
		void importLocalDatasheet(file, candidate);
	}

	function showList() {
		finishJob();
		clearManualCardClick();
		const old = state.doc;
		state.doc = null;
		if (old)
			void old.reader.destroy().catch(() => {});
		el('import-choice').hidden = true;
		state.importFile = null;
		el('list-view').hidden = false;
		el('doc-view').hidden = true;
		state.dialog.classList.remove('is-doc-view');
		el('doc-pages').replaceChildren();
		el('doc-scroll').scrollTop = 0;
		el('doc-scroll').scrollLeft = 0;
		el('doc-scroll').classList.remove('is-pan-ready', 'is-panning');
		el('doc-zoom').textContent = '';
		el('ai-ask').disabled = true;
		for (const id of ['doc-title', 'doc-meta', 'version-warning'])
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
		state.doc = { meta, reader, allSaved, page: 0, search: 0, view: 0, zoom: 1, rendered: new Map() };
		state.dialog.classList.add('is-doc-view');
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
		setDocZoom(1);
		renderDocPages(focus.page || 1);
	}

	function renderDocPages(targetPage) {
		const doc = state.doc;
		if (!doc)
			return;
		const box = el('doc-pages');
		box.replaceChildren();
		box.style.setProperty('--pb-doc-zoom', String(doc.zoom || 1));
		for (let page = 1; page <= doc.reader.pageCount; page++) {
			const wrap = make('div', 'pb-ds-doc-page', '');
			wrap.dataset.page = String(page);
			const img = document.createElement('img');
			img.alt = `第 ${page} 页`;
			img.hidden = true;
			img.dataset.page = String(page);
			img.onload = () => { if (state.doc === doc) syncDocScroll(); };
			const placeholder = make('div', 'pb-ds-doc-page-placeholder', `第 ${page} 页`);
			wrap.append(img, placeholder);
			box.append(wrap);
		}
		doc.page = 0;
		const page = Math.max(1, Math.min(doc.reader.pageCount, Math.round(Number(targetPage)) || 1));
		el('page-total').textContent = `/ ${doc.reader.pageCount}`;
		el('page-input').max = String(doc.reader.pageCount);
		el('page-input').value = String(page);
		el('prev').disabled = page === 1;
		el('next').disabled = page === doc.reader.pageCount;
		el('doc-scroll').scrollTop = 0;
		el('doc-scroll').scrollLeft = 0;
		window.setTimeout(() => {
			if (state.doc !== doc)
				return;
			const wrap = box.children[page - 1];
			el('doc-scroll').scrollTop = Math.max(0, (wrap?.offsetTop || 0) - 4);
			syncDocScroll();
		}, 0);
	}

	// 与阅读小窗一致：滚动到哪页就加载相邻页，页码输入/上一页/下一页仅作为跳转快捷键。
	function goPage(value) {
		const doc = state.doc;
		if (!doc)
			return;
		const page = Math.max(1, Math.min(doc.reader.pageCount, Math.round(Number(value)) || doc.page || 1));
		const wrap = el('doc-pages').children[page - 1];
		if (!wrap)
			return;
		el('doc-scroll').scrollTop = Math.max(0, (wrap.offsetTop || 0) - 4);
		syncDocScroll();
	}

	function syncDocScroll() {
		const doc = state.doc;
		if (!doc || el('doc-view').hidden)
			return;
		const scroll = el('doc-scroll');
		const pages = [...el('doc-pages').children];
		if (!pages.length)
			return;
		const rect = scroll.getBoundingClientRect();
		const middle = rect.top + rect.height / 2;
		let page = 1;
		let best = Infinity;
		for (const wrap of pages) {
			const bounds = wrap.getBoundingClientRect();
			if (bounds.top <= middle && bounds.bottom >= middle) {
				page = Number(wrap.dataset.page);
				break;
			}
			const distance = Math.min(Math.abs(bounds.top - middle), Math.abs(bounds.bottom - middle));
			if (distance < best) {
				best = distance;
				page = Number(wrap.dataset.page);
			}
		}
		doc.page = page;
		el('page-input').value = String(page);
		el('page-total').textContent = `/ ${doc.reader.pageCount}`;
		el('prev').disabled = page === 1;
		el('next').disabled = page === doc.reader.pageCount;
		for (let number = Math.max(1, page - 1); number <= Math.min(doc.reader.pageCount, page + 1); number++)
			loadDocPage(number);
	}

	function loadDocPage(number) {
		const doc = state.doc;
		const wrap = el('doc-pages').children[number - 1];
		if (!doc || !wrap || wrap.dataset.state === 'loading' || wrap.dataset.state === 'loaded')
			return;
		const img = wrap.querySelector('img');
		const placeholder = wrap.querySelector('.pb-ds-doc-page-placeholder');
		const apply = (url) => {
			if (state.doc !== doc)
				return;
			img.src = url;
			img.hidden = false;
			if (placeholder)
				placeholder.hidden = true;
			wrap.dataset.state = 'loaded';
		};
		const cached = doc.rendered?.get(number);
		if (cached) {
			apply(cached);
			return;
		}
		wrap.dataset.state = 'loading';
		doc.reader.render(number, 1600).then((url) => {
			if (state.doc !== doc)
				return;
			doc.rendered?.set(number, url);
			apply(url);
		}).catch((error) => {
			if (state.doc !== doc)
				return;
			wrap.dataset.state = 'error';
			if (placeholder)
				placeholder.textContent = `第 ${number} 页渲染失败：${message(error)}`;
		});
	}

	function setDocZoom(value) {
		const doc = state.doc;
		if (!doc)
			return;
		const zoom = Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));
		doc.zoom = zoom;
		el('doc-pages').style.setProperty('--pb-doc-zoom', String(zoom));
		el('doc-zoom').textContent = `缩放 ${Math.round(zoom * 100)}%`;
		el('doc-scroll').classList.toggle('is-pan-ready', zoom > 1.001);
	}

	function docAnchorAt(clientX, clientY) {
		const pages = [...el('doc-pages').children];
		let target = null;
		let best = Infinity;
		for (const wrap of pages) {
			const img = wrap.querySelector('img');
			const visible = img && !img.hidden && img.getBoundingClientRect().width > 0;
			const rect = visible ? img.getBoundingClientRect() : wrap.getBoundingClientRect();
			const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
			if (dy < best) {
				best = dy;
				target = { wrap, img: visible ? img : null, rect };
			}
		}
		if (!target || !target.rect.width || !target.rect.height)
			return null;
		return {
			wrap: target.wrap,
			img: target.img,
			ratioX: Math.min(1, Math.max(0, (clientX - target.rect.left) / target.rect.width)),
			ratioY: Math.min(1, Math.max(0, (clientY - target.rect.top) / target.rect.height)),
		};
	}

	function keepDocAnchor(anchor, clientX, clientY) {
		if (!anchor)
			return;
		const img = anchor.img;
		const visible = img && !img.hidden && img.getBoundingClientRect().width > 0;
		const rect = visible ? img.getBoundingClientRect() : anchor.wrap.getBoundingClientRect();
		const scroll = el('doc-scroll');
		scroll.scrollLeft += rect.left + anchor.ratioX * rect.width - clientX;
		scroll.scrollTop += rect.top + anchor.ratioY * rect.height - clientY;
	}

	function readerDocKey(meta) {
		return [meta.projectId, meta.model || '', meta.supplierId || '', meta.id].join('\u0000');
	}

	function setReaderStatus(text = '', error = false) {
		const node = el('reader-status');
		node.textContent = text;
		node.classList.toggle('pb-ds-error', Boolean(error));
	}

	function setReaderZoom(value) {
		const readerState = state.reader;
		if (!readerState)
			return;
		const zoom = Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));
		readerState.zoom = zoom;
		el('reader-pages').style.setProperty('--pb-reader-zoom', String(zoom));
		el('reader-scroll').classList.toggle('is-pan-ready', zoom > 1.001);
		setReaderStatus(`PDF 缩放：${Math.round(zoom * 100)}%`);
	}

	function readerAnchorAt(clientX, clientY) {
		const pages = [...el('reader-pages').children];
		let target = null;
		let best = Infinity;
		for (const wrap of pages) {
			const img = wrap.querySelector('img');
			const visible = img && !img.hidden && img.getBoundingClientRect().width > 0;
			const rect = visible ? img.getBoundingClientRect() : wrap.getBoundingClientRect();
			const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
			if (dy < best) {
				best = dy;
				target = { wrap, img: visible ? img : null, rect };
			}
		}
		if (!target || !target.rect.width || !target.rect.height)
			return null;
		return {
			wrap: target.wrap,
			img: target.img,
			ratioX: Math.min(1, Math.max(0, (clientX - target.rect.left) / target.rect.width)),
			ratioY: Math.min(1, Math.max(0, (clientY - target.rect.top) / target.rect.height)),
		};
	}

	function keepReaderAnchor(anchor, clientX, clientY) {
		if (!anchor)
			return;
		const img = anchor.img;
		const visible = img && !img.hidden && img.getBoundingClientRect().width > 0;
		const rect = visible ? img.getBoundingClientRect() : anchor.wrap.getBoundingClientRect();
		const scroll = el('reader-scroll');
		scroll.scrollLeft += rect.left + anchor.ratioX * rect.width - clientX;
		scroll.scrollTop += rect.top + anchor.ratioY * rect.height - clientY;
	}

	function toggleReaderSearch() {
		const box = el('reader-searchbox');
		box.hidden = !box.hidden;
		el('reader-results').replaceChildren();
		el('reader-results').hidden = true;
		if (!box.hidden)
			el('reader-query').focus();
	}

	function closeReaderSearch() {
		el('reader-searchbox').hidden = true;
		el('reader-results').replaceChildren();
		el('reader-results').hidden = true;
	}

	async function renderReaderSelect() {
		const select = el('reader-select');
		select.replaceChildren();
		for (const [index, meta] of state.reader.docs.entries()) {
			const option = document.createElement('option');
			option.value = String(index);
			option.textContent = [meta.model || meta.title, meta.supplierId].filter(Boolean).join(' · ');
			option.title = meta.title || '';
			if (meta.projectId === state.env.projectId) {
				option.className = 'is-current-project';
				option.dataset.currentProject = 'true';
			}
			select.add(option);
		}
		const currentIndex = state.reader.doc ? state.reader.docs.findIndex(meta => readerDocKey(meta) === readerDocKey(state.reader.doc.meta)) : -1;
		if (currentIndex >= 0)
			select.value = String(currentIndex);
	}

	async function refreshReaderDocs(preferredMeta = null) {
		const all = (await host('listSaved')).filter(meta => !meta.temporary);
		const projectId = state.env.projectId;
		const docs = [...all.filter(meta => meta.projectId === projectId), ...all.filter(meta => meta.projectId !== projectId)];
		if (preferredMeta && !docs.some(meta => readerDocKey(meta) === readerDocKey(preferredMeta)))
			docs.unshift(preferredMeta);
		state.reader.docs = docs;
		await renderReaderSelect();
	}

	async function enterReaderMode(targetMeta = null, options = {}) {
		if (state.reader)
			return;
		const previousMeta = targetMeta || state.doc?.meta || state.docs.find(meta => !meta.temporary) || null;
		const previousPage = targetMeta ? 1 : state.doc?.page || 1;
		let resized = false;
		try {
			resized = await state.env.request('enterReaderWindow', {}, 15000);
			if (!resized)
				throw new Error('无法切换到 PDF 阅读窗口');
			state.reader = { docs: [], doc: null, page: previousPage, token: 0, busy: false, zoom: 1, closeOnExpand: options.closeOnExpand === true };
			el('reader-scroll').classList.remove('is-pan-ready', 'is-panning');
			state.dialog.classList.add('is-reading');
			document.body.classList.add('pb-ds-reading');
			el('reader').hidden = false;
			setReaderStatus('正在打开 PDF…');
			await refreshReaderDocs(previousMeta);
			let target = previousMeta ? state.reader.docs.find(meta => readerDocKey(meta) === readerDocKey(previousMeta)) : null;
			if (!target) {
				const firstSavedForDevice = state.docs.find(meta => !meta.temporary);
				if (firstSavedForDevice)
					target = state.reader.docs.find(meta => readerDocKey(meta) === readerDocKey(firstSavedForDevice)) || null;
			}
			if (!target) {
				for (const device of state.devices.values()) {
					target = state.reader.docs.find(meta => meta.projectId === state.env.projectId && meta.model === device.model && (!device.supplierId || meta.supplierId === device.supplierId));
					if (target)
						break;
				}
			}
			target ||= state.reader.docs[0];
			if (!target)
				throw new Error('没有可阅读的本地数据手册。');
			el('reader-pages').style.setProperty('--pb-reader-zoom', '1');
			await openReaderDoc(target, previousPage);
		}
		catch (error) {
			state.reader = null;
			state.dialog.classList.remove('is-reading');
			document.body.classList.remove('pb-ds-reading');
			el('reader').hidden = true;
			if (resized)
				await state.env.request('restoreWindow', {}).catch(() => {});
			status(message(error), true);
		}
	}

	async function openReaderDoc(meta, targetPage = 1) {
		const readerState = state.reader;
		if (!readerState)
			return;
		const token = ++readerState.token;
		setReaderStatus('正在打开 PDF…');
		try {
			const data = await readDocument('pdf', meta, {}, 120000, true);
			if (state.reader !== readerState || token !== readerState.token)
				return;
			const reader = await readerFor(base64ToBytes(data));
			if (state.reader !== readerState || token !== readerState.token) {
				await reader.destroy().catch(() => {});
				return;
			}
			const old = readerState.doc;
			readerState.doc = { meta, reader, pageCount: reader.pageCount, page: 0, view: 0 };
			if (old)
				void old.reader.destroy().catch(() => {});
			renderReaderPages(Math.max(1, Math.min(reader.pageCount, Math.round(Number(targetPage)) || 1)));
			await renderReaderSelect();
			setReaderStatus('');
		}
		catch (error) {
			if (state.reader === readerState && token === readerState.token)
				setReaderStatus(`打开失败：${message(error)}`, true);
		}
	}

	async function selectReaderManual(index) {
		const meta = state.reader?.docs[index];
		if (!meta || state.reader.busy)
			return;
		await openReaderDoc(meta, 1);
	}

	function renderReaderPages(targetPage) {
		const readerState = state.reader;
		const doc = readerState?.doc;
		if (!doc)
			return;
		const box = el('reader-pages');
		box.replaceChildren();
		box.style.setProperty('--pb-reader-zoom', String(readerState.zoom || 1));
		for (let page = 1; page <= doc.pageCount; page++) {
			const wrap = make('div', 'pb-ds-reader-page', '');
			wrap.dataset.page = String(page);
			const img = document.createElement('img');
			img.alt = `第 ${page} 页`;
			img.hidden = true;
			img.dataset.page = String(page);
			img.onload = () => { if (state.reader === readerState) syncReaderScroll(); };
			const placeholder = make('div', 'pb-ds-reader-page-placeholder', `第 ${page} 页`);
			wrap.append(img, placeholder);
			box.append(wrap);
		}
		readerState.page = 0;
		el('reader-page-indicator').textContent = `第 ${targetPage} 页 / 共 ${doc.pageCount} 页`;
		el('reader-scroll').scrollTop = 0;
		window.setTimeout(() => {
			if (state.reader !== readerState || readerState.doc !== doc)
				return;
			const wrap = box.children[targetPage - 1];
			el('reader-scroll').scrollTop = Math.max(0, (wrap?.offsetTop || 0) - 4);
			syncReaderScroll();
		}, 0);
	}

	function syncReaderScroll() {
		const readerState = state.reader;
		const doc = readerState?.doc;
		if (!doc || el('reader').hidden)
			return;
		const scroll = el('reader-scroll');
		const pages = [...el('reader-pages').children];
		if (!pages.length)
			return;
		const rect = scroll.getBoundingClientRect();
		const middle = rect.top + rect.height / 2;
		let page = 1;
		let best = Infinity;
		for (const wrap of pages) {
			const bounds = wrap.getBoundingClientRect();
			if (bounds.top <= middle && bounds.bottom >= middle) {
				page = Number(wrap.dataset.page);
				break;
			}
			const distance = Math.min(Math.abs(bounds.top - middle), Math.abs(bounds.bottom - middle));
			if (distance < best) {
				best = distance;
				page = Number(wrap.dataset.page);
			}
		}
		readerState.page = page;
		el('reader-page-indicator').textContent = `第 ${page} 页 / 共 ${doc.pageCount} 页`;
		for (let number = Math.max(1, page - 1); number <= Math.min(doc.pageCount, page + 1); number++)
			void loadReaderPage(number);
	}

	function loadReaderPage(number) {
		const readerState = state.reader;
		const doc = readerState?.doc;
		const wrap = el('reader-pages').children[number - 1];
		if (!doc || !wrap || wrap.dataset.state === 'loading' || wrap.dataset.state === 'loaded')
			return;
		wrap.dataset.state = 'loading';
		doc.reader.render(number, 1600).then((url) => {
			if (state.reader !== readerState || readerState.doc !== doc)
				return;
			const img = wrap.querySelector('img');
			const placeholder = wrap.querySelector('.pb-ds-reader-page-placeholder');
			img.src = url;
			img.hidden = false;
			if (placeholder)
				placeholder.hidden = true;
			wrap.dataset.state = 'loaded';
		}).catch((error) => {
			if (state.reader !== readerState || readerState.doc !== doc)
				return;
			wrap.dataset.state = 'error';
			const placeholder = wrap.querySelector('.pb-ds-reader-page-placeholder');
			if (placeholder)
				placeholder.textContent = `第 ${number} 页渲染失败：${message(error)}`;
		});
	}

	async function exitReaderMode() {
		const readerState = state.reader;
		if (!readerState)
			return;
		setReaderStatus('正在展开编辑器…');
		try {
			const restored = await state.env.request('restoreWindow', {}, 15000);
			if (!restored)
				throw new Error('无法恢复编辑器窗口');
		}
		catch (error) {
			setReaderStatus(message(error), true);
			return;
		}
		if (readerState.doc)
			await readerState.doc.reader.destroy().catch(() => {});
		if (state.reader !== readerState)
			return;
		state.reader = null;
		state.dialog.classList.remove('is-reading');
		document.body.classList.remove('pb-ds-reading');
		el('reader').hidden = true;
		el('reader-pages').replaceChildren();
		closeReaderSearch();
		setReaderStatus('');
		if (readerState.closeOnExpand && state.dialog?.open)
			state.dialog.close();
	}

	async function importReaderCandidate(candidate) {
		const readerState = state.reader;
		if (!readerState || readerState.busy)
			return;
		readerState.busy = true;
		setReaderStatus(`正在下载并导入 ${candidate.name} 的手册…`);
		try {
			const { saved, warning } = await downloadLibraryCandidate(candidate, text => setReaderStatus(text));
			if (state.reader !== readerState)
				return;
			await refreshReaderDocs(saved);
			await openReaderDoc(saved, 1);
			closeReaderSearch();
			setReaderStatus(`已导入并打开：${saved.title}${warning ? `。${warning}` : ''}`);
		}
		catch (error) {
			if (state.reader === readerState) {
				showLibraryFallback(candidate, error, 'reader');
				setReaderStatus(`导入失败：${message(error)}`, true);
			}
		}
		finally {
			if (state.reader === readerState)
				readerState.busy = false;
		}
	}

	async function importReaderLocalPdf(file, candidate) {
		const readerState = state.reader;
		if (!readerState || readerState.busy)
			return;
		readerState.busy = true;
		setReaderStatus(`正在读取本地 PDF：${file.name}…`);
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const { pages, warning } = await extractPdfIndex(bytes, text => setReaderStatus(text));
			setReaderStatus('正在保存资料…');
			const saved = await saveCandidatePdf(candidate, {
				title: file.name,
				url: preferredLibraryDatasheetUrl(candidate),
				base64: bytesToBase64(bytes),
				pages,
			});
			if (state.reader !== readerState)
				return;
			await refreshReaderDocs(saved);
			await openReaderDoc(saved, 1);
			closeReaderSearch();
			setReaderStatus(`已导入并打开本地 PDF：${saved.title}${warning ? `。${warning}` : ''}`);
		}
		catch (error) {
			if (state.reader === readerState) {
				showLibraryFallback(candidate, error, 'reader');
				setReaderStatus(`本地导入失败：${message(error)}`, true);
			}
		}
		finally {
			if (state.reader === readerState)
				readerState.busy = false;
		}
	}

	async function searchReaderManuals() {
		const query = el('reader-query').value.trim();
		if (!query) {
			setReaderStatus('请输入器件型号、C 编号或关键词，如 8MHz 晶振。', true);
			return;
		}
		const readerState = state.reader;
		if (!readerState || readerState.busy)
			return;
		readerState.busy = true;
		setReaderStatus('正在搜索嘉立创器件库…');
		try {
			const result = await state.env.request('datasheet', { projectId: state.env.projectId, action: 'librarySearch', query }, 60000);
			if (state.reader !== readerState)
				return;
			const results = (result.results || []).filter(item => item?.name);
			const box = el('reader-results');
			if (!results.length) {
				box.replaceChildren(make('div', 'pb-ds-hit-note', `${query} 当前无数据手册`));
				box.hidden = false;
				setReaderStatus(`${query} 当前无数据手册`, true);
				return;
			}
			const exact = results.find(item => item.supplierId?.toUpperCase() === query.toUpperCase() || (!/\s/.test(query) && item.name.toUpperCase() === query.toUpperCase()));
			const target = exact || (results.length === 1 ? results[0] : null);
			if (target) {
				if (!target.links?.length) {
					const text = `${target.name} 当前无数据手册${target.supplierId ? ` · ${target.supplierId}` : ''}`;
					box.replaceChildren(make('div', 'pb-ds-hit-note', text));
					box.hidden = false;
					setReaderStatus(text, true);
					return;
				}
				readerState.busy = false;
				await importReaderCandidate(target);
				return;
			}
			renderLibraryCandidates(box, results, candidate => {
				box.hidden = true;
				void importReaderCandidate(candidate);
			});
			setReaderStatus('找到多个嘉立创器件：带手册的点击即可下载导入；无手册的显示当前无数据手册。');
		}
		catch (error) {
			if (state.reader === readerState)
				setReaderStatus(`搜索失败：${message(error)}`, true);
		}
		finally {
			if (state.reader === readerState)
				readerState.busy = false;
		}
	}

	function setAskAccess(node, meta) {
		node.disabled = state.allSaved || meta.allowAi !== true;
		node.title = state.allSaved ? '全部手册视图仅供本地查看' : node.disabled ? '请先在列表中允许 Agent 读取此资料' : '只预填分析任务，不自动发送';
	}

	async function aiAsk(meta) {
		if (state.allSaved || meta.allowAi !== true || !state.device)
			return;
		const { model, supplierId, nodeId } = state.device;
		const draft = `请依据 ${model} 的数据手册（资料ID ${meta.id}）分析典型应用电路、推荐参数与引脚连接。引用时标注 PDF 页码，不确定的部分请明确说明。`;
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
		enterReader: () => enterReaderMode(null, { closeOnExpand: true }),
	};
})();
