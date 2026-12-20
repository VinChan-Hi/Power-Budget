// 独立设计审查只渲染纯文字；不走助手的 Markdown、工具、动作卡或自动发送路径。
(() => {
	'use strict';
	const styles = `
	.pb-review { width:min(820px,94vw); max-height:90vh; margin:auto; padding:0; color-scheme:light; color:var(--panel-text,#303030); background:var(--panel-bg,#fbf9f3); border:1px solid var(--border,#ddd); border-radius:12px; box-shadow:0 18px 54px #151a2355; font-size:12px; line-height:1.65; overflow-wrap:anywhere }
	.pb-review[open] { display:flex; flex-direction:column }
	.pb-review::backdrop { background:#10151d99 }
	.pb-review header,.pb-review footer,.pb-review .rv-row { display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px }
	.pb-review header,.pb-review footer { padding:12px 18px; flex:none }
	.pb-review header { border-bottom:1px solid var(--border,#ddd) }
	.pb-review footer { border-top:1px solid var(--border,#ddd) }
	.pb-review h2 { font-size:16px; margin:0 }
	.pb-review .rv-grow { flex:1 1 200px; min-width:0 }
	.pb-review .rv-body { padding:6px 18px 14px; overflow:auto; min-height:80px }
	.pb-review .rv-muted { color:#606978 }
	.pb-review details { border:1px solid var(--border,#ddd); border-radius:8px; background:var(--card-bg,#fffdf8); margin-top:9px; padding:9px 12px }
	.pb-review summary { font-weight:700; cursor:pointer }
	.pb-review summary span { font-weight:400; margin-left:9px }
	.pb-review .rv-line { margin:6px 0 0 }
	.pb-review .rv-part { border-top:1px solid var(--border-soft,#eee); margin-top:8px; padding-top:8px }
	.pb-review .rv-risk { background:#fff0db; color:#794316; border-radius:5px; padding:5px 8px; margin-top:7px }
	.pb-review .rv-result { color:#175963; background:#eaf5f4; border-radius:7px; white-space:pre-wrap; margin-top:8px; padding:9px 12px }
	.pb-review .rv-pass { color:#206548 }
	.pb-review .rv-error { color:#a43338 }
	.pb-review button { border-radius:5px; background:var(--card-bg,#fff); border:1px solid var(--border,#ddd); padding:4px 9px; color:#304c64; cursor:pointer }
	.pb-review button:hover:enabled { border-color:#b3893d }
	.pb-review button.rv-primary { background:var(--accent,#d6a64f); border-color:transparent; color:#302510; font-weight:700 }
	.pb-review button:disabled { opacity:.55; cursor:not-allowed }
	`;
	const stateText = { pass: '通过', error: '不通过', warning: '有警告', unknown: '无法确认' };
	let active;

	function el(parent, tag, value, css) {
		const item = document.createElement(tag);
		if (css)
			item.className = css;
		if (value)
			item.textContent = value;
		parent.append(item);
		return item;
	}

	function button(parent, label, click, css) {
		const btn = el(parent, 'button', label, css);
		btn.type = 'button';
		btn.onclick = click;
		return btn;
	}

	function card(parent, node, index, env) {
		const { check, blocked } = node;
		const item = el(parent, 'details');
		item.open = index === 0 || blocked?.count >= 2 || check?.status === 'error';
		const heading = el(item, 'summary', `${index + 1}. ${node.title || node.nodeId}`);
		el(heading, 'span', node.stage, 'rv-muted');
		el(heading, 'span', check ? `网表：${stateText[check.status]}` : '网表：未核验', check?.status === 'pass' ? 'rv-pass' : check?.status === 'error' ? 'rv-error' : 'rv-muted');
		if (blocked)
			el(item, 'div', `同类方案阻断 ${blocked.count} 次 · ${blocked.reason}。${blocked.next}。${blocked.count > 1 ? '条件未变，先补齐缺口，不要重复检索。' : ''}`, 'rv-risk');
		const count = node.expected ? `${node.placed}/${node.expected}` : node.placed;
		el(item, 'div', [`绑定记录：器件 ${count} · 网络 ${node.nets}`, node.notesConfirmed ? '已记录用户条件' : '无额外条件记录', node.returnNet && `独立输入回流 ${node.returnNet}`].filter(Boolean).join('　'), 'rv-line');
		if (check) {
			const match = data => `${data.matched}/${data.total}`;
			el(item, 'div', `本次核对：器件 ${match(check.parts)} · 引脚 ${match(check.pins)} · 网络 ${match(check.nets)} · DRC ${check.drcAvailable ? '已读取' : '不可用'} · ${new Date(check.checkedAt).toLocaleTimeString()}`);
			if (node.issues.length)
				el(item, 'div', node.issues.join('；') + (check.issueCount > node.issues.length ? `（共 ${check.issueCount} 项）` : ''), 'rv-risk');
		}
		else {
			el(item, 'div', `未核验：${node.checkNote}。历史结果不作为本次结论。`, 'rv-muted');
		}
		if (node.geometryPlan !== 'unknown' || node.geometryIssues.length)
			el(item, 'div', `绘图计划：${stateText[node.geometryPlan]}。只检查几何与路由计划，不能替代实际网表和 DRC。${node.geometryIssues.join('；')}`, 'rv-muted');
		if (node.unresolved.length)
			el(item, 'div', `待确认：${node.unresolved.join('；')}`, 'rv-risk');
		if (!node.devices.length && node.evidenceToCheck.length)
			el(item, 'div', `选型后核对：${node.evidenceToCheck.join('；')}`, 'rv-line');
		for (const part of node.devices) {
			const row = el(item, 'div', '', 'rv-row rv-part');
			el(row, 'b', [part.model, part.supplierId].filter(Boolean).join(' · '));
			const summary = part.unavailable
				? '资料目录不可用'
				: !part.docs.length
						? '无已授权资料'
						: `已授权 ${part.docs.length} 本 · ${part.citations.length ? `可追溯引用 ${part.citations.length} 条` : '无有效引用'}`;
			el(row, 'span', summary, 'rv-grow rv-muted');
			if (env.openDatasheet) {
				const focus = { nodeId: node.nodeId, nodeTitle: node.title, model: part.model, supplierId: part.supplierId };
				button(row, '查看手册', () => env.openDatasheet(focus));
				for (const ref of part.citations)
					button(row, `${ref.source === 'figure' ? '图' : '正文'} P${ref.page}`, () => env.openDatasheet({ ...focus, ...ref }));
			}
			if (part.missing.length)
				el(item, 'div', `引文缺少线索：${part.missing.join('；')}`, 'rv-line');
			for (const ref of part.citations) {
				if (ref.clues.length)
					el(item, 'div', `P${ref.page} 关键词线索（仍需核对）：${ref.clues.join('；')}`, 'rv-line rv-muted');
			}
		}
		if (env.onAsk) {
			const row = el(item, 'div', '', 'rv-row rv-line');
			button(row, '预填下一步', () => {
				const gap = blocked?.next || node.unresolved[0] || (check && check.status !== 'pass' ? '区分本次网表异常与历史绘制记录' : node.evidenceToCheck[0]);
				const name = String(node.title || node.nodeId).replace(/[\r\n`<>]/g, ' ').slice(0, 72);
				active.close();
				env.onAsk(`请只分析节点「${name}」的下一步：${gap || '核对供电与回流关系'}。不重复已有检索，缺少条件时仅列出需要我确认的一项，不执行工程操作。`);
			});
			el(row, 'span', '仅填入对话框，不发送', 'rv-muted');
		}
	}

	async function open(env) {
		if (active?.open)
			return;
		const dialog = document.createElement('dialog');
		active = dialog;
		dialog.className = 'pb-review';
		dialog.setAttribute('aria-label', '节点设计进度与独立审查');
		dialog.onkeydown = event => event.stopPropagation();
		dialog.onclose = () => dialog.remove();
		el(dialog, 'style', styles);
		const head = el(dialog, 'header');
		const intro = el(head, 'div', '', 'rv-grow');
		el(intro, 'h2', '节点设计进度');
		const { graph, context, selectedNodeIds = [] } = env;
		el(intro, 'div', [context?.schematicName, context?.pageName, selectedNodeIds.length ? `已选 ${selectedNodeIds.length} 个节点` : '整棵电源树'].filter(Boolean).join(' / '), 'rv-muted');
		button(head, '关闭', () => dialog.close());
		const body = el(dialog, 'div', '', 'rv-body');
		const status = el(body, 'div', '', 'rv-line');
		status.setAttribute('role', 'status');
		const list = el(body, 'div');
		const footer = el(dialog, 'footer');
		el(footer, 'div', '仅点击独立审查才向主模型发送当前状态与已授权资料元数据。不发送 PDF、原文和对话，不调用工具或修改工程。', 'rv-grow rv-muted');
		const refresh = button(footer, '刷新本地核验', () => run('inspect'));
		const send = button(footer, '发送独立审查', () => run('review'), 'rv-primary');
		let busy = false;
		let ready = false;
		async function run(action) {
			if (busy || !dialog.open)
				return;
			busy = true;
			send.disabled = refresh.disabled = true;
			status.className = 'rv-line rv-muted';
			status.textContent = action === 'inspect' ? '正在读取绑定、授权目录与本页实际网表…' : '正在重新核对当前图页，并请求独立审查…';
			body.scrollTop = 0;
			try {
				const data = await env.request('designReview', { action, graph, selectedNodeIds, context }, 300000);
				if (!dialog.open || active !== dialog)
					return;
				list.replaceChildren();
				if (data.report)
					el(list, 'div', `独立审查 · 仅供参考\n${data.report}`, 'rv-result');
				for (const [index, node] of data.nodes.entries())
					card(list, node, index, env);
				const passes = data.nodes.filter(n => n.check?.status === 'pass').length;
				const gaps = data.nodes.filter(n => n.unresolved.length || n.blocked).length;
				status.textContent = `本次网表通过 ${passes}/${data.nodes.length} · ${gaps} 个节点有待确认条件或历史阻断。手册引用只核对出处，不代表已验证设计。`;
				ready = true;
			}
			catch (error) {
				ready = false;
				status.textContent = `${error?.message || '审查未完成'}${list.childElementCount ? ' 下方为上次快照，请刷新后再审查。' : ''}`;
				status.className = 'rv-line rv-error';
			}
			finally {
				busy = false;
				refresh.disabled = false;
				send.disabled = !ready;
			}
		}
		document.body.append(dialog);
		dialog.showModal();
		await run('inspect');
	}

	window.pbDesignReview = { open, isOpen: () => !!active?.open };
})();
