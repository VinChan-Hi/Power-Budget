(() => {
	const app = document.querySelector('#app');
	const diagram = document.querySelector('#diagram');
	const tabsElement = document.querySelector('#tabs');
	const inspector = document.querySelector('#inspector');
	const aiPanel = document.querySelector('#ai-panel');
	const toast = document.querySelector('#toast');
	const toolStatus = document.querySelector('#tool-status');
	const selectedTitle = document.querySelector('#selected-title');
	const nodeType = document.querySelector('#node-type');
	const definitions = diagram.querySelector('defs').outerHTML;
	const history = [];
	const redoHistory = [];
	const documents = [{ id: 1, title: 'AGV 小车电源树', scene: null }];
	let activeDocument = documents[0];
	let nextDocumentId = 2;
	let activeTool = 'select';
	let placementType = null;
	let activeLayer = 'power';
	let mutedOtherLayer = false;
	let connectionStart = null;
	let toastTimer;
	let textPromptResolver = null;

	function notify(message) {
		toast.textContent = message;
		toast.classList.add('visible');
		window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2100);
	}

	function requestText(title, initialValue) {
		return new Promise((resolve) => {
			document.querySelector('#text-modal-title').textContent = title;
			const input = document.querySelector('#text-input');
			input.value = initialValue;
			textPromptResolver = resolve;
			document.querySelector('#text-modal').hidden = false;
			input.focus();
			input.select();
		});
	}

	function closeTextPrompt(value) {
		if (!textPromptResolver)
			return;
		const resolve = textPromptResolver;
		textPromptResolver = null;
		document.querySelector('#text-modal').hidden = true;
		resolve(value);
	}

	function snapshot() {
		history.push(diagram.innerHTML);
		if (history.length > 30)
			history.shift();
		redoHistory.length = 0;
		activeDocument.scene = diagram.innerHTML;
	}

	function saveScene() {
		activeDocument.scene = diagram.innerHTML;
	}

	function renderTabs() {
		tabsElement.replaceChildren();
		const addButton = document.createElement('button');
		addButton.className = 'new-tab';
		addButton.type = 'button';
		addButton.title = '新建流程图';
		addButton.setAttribute('aria-label', '新建流程图');
		addButton.textContent = '+';
		addButton.addEventListener('click', createDocument);
		tabsElement.append(addButton);

		for (const documentState of documents) {
			const tab = document.createElement('div');
			tab.className = `tab${documentState.id === activeDocument.id ? ' active' : ''}`;
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(documentState.id === activeDocument.id));
			const title = document.createElement('span');
			title.className = 'tab-title';
			title.textContent = documentState.title;
			const close = document.createElement('button');
			close.className = 'tab-close';
			close.type = 'button';
			close.title = '关闭流程图';
			close.setAttribute('aria-label', `关闭${documentState.title}`);
			close.textContent = '×';
			close.addEventListener('click', (event) => {
				event.stopPropagation();
				closeDocument(documentState);
			});
			tab.append(title, close);
			tab.addEventListener('click', () => activateDocument(documentState));
			tabsElement.append(tab);
		}
		document.querySelector('#document-name').textContent = activeDocument.title;
	}

	function activateDocument(documentState) {
		if (documentState.id === activeDocument.id)
			return;
		saveScene();
		activeDocument = documentState;
		diagram.innerHTML = activeDocument.scene || emptyScene();
		resetHistory();
		renderTabs();
		document.querySelector('#canvas-empty').hidden = !activeDocument.empty;
		updateSelection(null);
		applyLayer();
	}

	function createDocument() {
		saveScene();
		const title = `流程图${nextDocumentId - 1}`;
		const documentState = { id: nextDocumentId++, title, scene: emptyScene(), empty: true };
		documents.push(documentState);
		activeDocument = documentState;
		diagram.innerHTML = documentState.scene;
		resetHistory();
		document.querySelector('#canvas-empty').hidden = false;
		renderTabs();
		updateSelection(null);
		applyLayer();
		notify(`已新建「${title}」`);
	}

	function closeDocument(documentState) {
		if (documents.length === 1) {
			notify('至少保留一个流程图标签');
			return;
		}
		if (activeDocument.id === documentState.id)
			saveScene();
		const index = documents.indexOf(documentState);
		documents.splice(index, 1);
		if (activeDocument.id === documentState.id) {
			activeDocument = documents[Math.max(0, index - 1)];
			diagram.innerHTML = activeDocument.scene || emptyScene();
			resetHistory();
			document.querySelector('#canvas-empty').hidden = !activeDocument.empty;
			updateSelection(null);
			applyLayer();
		}
		renderTabs();
		notify(`已关闭「${documentState.title}」`);
	}

	function emptyScene() {
		return `
			${definitions}
			<rect class="paper" x="16" y="12" width="1048" height="676" rx="4" />
			<rect class="paper-grid" x="16" y="12" width="1048" height="676" rx="4" fill="url(#grid)" />
			<g class="connections power-layer"></g><g class="connections signal-layer"></g>
			<text class="canvas-caption" x="42" y="663">POWER BUDGET · FLOWCHART</text>`;
	}

	function resetHistory() {
		history.length = 0;
		redoHistory.length = 0;
		connectionStart = null;
	}

	function updateSelection(node) {
		diagram.querySelectorAll('.flow-node.selected').forEach(item => item.classList.remove('selected'));
		if (!node) {
			selectedTitle.textContent = '未选择节点';
			return;
		}
		node.classList.add('selected');
		const title = node.dataset.title || '流程节点';
		selectedTitle.textContent = title;
		const kind = node.dataset.node;
		const labels = { positive: '正极节点', convert: '变换节点', process: '处理节点', negative: '负极节点', ground: '地网络' };
		nodeType.value = labels[kind] || '处理节点';
	}

	function setTool(tool, placement) {
		activeTool = tool;
		placementType = placement || null;
		connectionStart = null;
		document.querySelectorAll('.tool-button[data-tool]').forEach(button => button.classList.toggle('active', button.dataset.tool === tool));
		document.querySelectorAll('.palette-button').forEach(button => button.classList.toggle('active', button.dataset.place === placementType));
		toolStatus.textContent = placement ? `放置${nodeTypeLabel(placement)}` : ({ select: '选择工具', connect: '连线工具', text: '文字工具' }[tool] || '选择工具');
		diagram.style.cursor = placement || tool === 'text' ? 'crosshair' : tool === 'connect' ? 'cell' : 'default';
	}

	function nodeTypeLabel(type) {
		return ({ positive: '正极', convert: '变换', process: '处理', negative: '负极', ground: '地网络' })[type] || '节点';
	}

	function toSvgPoint(event) {
		const point = diagram.createSVGPoint();
		point.x = event.clientX;
		point.y = event.clientY;
		return point.matrixTransform(diagram.getScreenCTM().inverse());
	}

	function createNode(type, x, y) {
		const labels = {
			positive: { title: '电源输入', cls: 'source-node', w: 136, h: 56, shape: `<rect class="node-shape" width="136" height="56" rx="9"/><circle class="node-icon" cx="19" cy="28" r="10"/><path class="icon-mark" d="M 19 22 V 34 M 13 28 H 25"/>` },
			convert: { title: '电压变换', cls: 'convert-node', w: 150, h: 62, shape: `<path class="node-shape" d="M 12 0 H 130 L 150 31 L 130 62 H 12 L 0 31 Z"/>` },
			process: { title: '处理节点', cls: 'process-node', w: 150, h: 68, shape: `<rect class="node-shape" width="150" height="68" rx="8"/>` },
			negative: { title: '负极回流', cls: 'return-node', w: 132, h: 50, shape: `<rect class="node-shape" width="132" height="50" rx="7"/>` },
			ground: { title: '地网络', cls: 'ground-node', w: 200, h: 110, shape: `<rect class="network-box" width="200" height="110" rx="15"/><text class="network-label" x="14" y="22">参考地网络</text>` },
		};
		const node = labels[type] || labels.process;
		const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
		group.setAttribute('class', `flow-node ${node.cls}`);
		group.dataset.node = type;
		group.dataset.title = node.title;
		group.setAttribute('transform', `translate(${Math.max(28, Math.min(912, x - node.w / 2))} ${Math.max(50, Math.min(590, y - node.h / 2))})`);
		group.setAttribute('tabindex', '0');
		group.innerHTML = `${node.shape}<text class="node-title" x="${node.w / 2}" y="${node.h / 2 + 5}" text-anchor="middle">${node.title}</text>`;
		snapshot();
		const marker = diagram.querySelector('.canvas-caption');
		diagram.insertBefore(group, marker || null);
		activeDocument.empty = false;
		document.querySelector('#canvas-empty').hidden = true;
		updateSelection(group);
		setTool('select');
		saveScene();
		notify(`已添加${nodeTypeLabel(type)}，可拖动调整位置`);
	}

	async function createText(x, y) {
		const label = await requestText('添加画布文字', '备注');
		if (!label)
			return;
		const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
		text.setAttribute('class', 'node-title canvas-user-text');
		text.setAttribute('x', String(x));
		text.setAttribute('y', String(y));
		text.textContent = label;
		snapshot();
		diagram.append(text);
		saveScene();
		setTool('select');
	}

	function connectNodes(start, end) {
		if (!start || !end || start === end)
			return;
		const startBox = start.getBBox();
		const endBox = end.getBBox();
		const sx = startBox.x + startBox.width / 2;
		const sy = startBox.y + startBox.height / 2;
		const ex = endBox.x + endBox.width / 2;
		const ey = endBox.y + endBox.height / 2;
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('class', `wire ${activeLayer === 'signal' ? 'signal-wire' : ''}`);
		path.setAttribute('d', `M ${sx} ${sy} L ${ex} ${ey}`);
		path.setAttribute('marker-end', `url(#arrow-${activeLayer})`);
		snapshot();
		const layer = diagram.querySelector(activeLayer === 'signal' ? '.signal-layer' : '.power-layer');
		layer.append(path);
		saveScene();
	}

	function applyLayer() {
		const power = diagram.querySelector('.power-layer');
		const signal = diagram.querySelector('.signal-layer');
		if (!power || !signal)
			return;
		power.style.opacity = activeLayer === 'power' ? '1' : mutedOtherLayer ? '0' : '0.15';
		signal.style.opacity = activeLayer === 'signal' ? '1' : mutedOtherLayer ? '0' : '0.15';
		document.querySelectorAll('.layer-button').forEach(button => button.classList.toggle('active', button.dataset.layer === activeLayer));
		document.querySelector('#toggle-muted').classList.toggle('muted', mutedOtherLayer);
		document.querySelector('#toggle-muted').title = mutedOtherLayer ? '显示其他图层' : '隐藏非选中图层';
	}

	function syncDocumentState() {
		activeDocument.empty = diagram.querySelectorAll('.flow-node, .canvas-user-text').length === 0;
		document.querySelector('#canvas-empty').hidden = !activeDocument.empty;
		saveScene();
		applyLayer();
	}

	function undo() {
		if (!history.length) {
			notify('没有可撤销的操作');
			return;
		}
		redoHistory.push(diagram.innerHTML);
		diagram.innerHTML = history.pop();
		syncDocumentState();
		notify('已撤销');
	}

	function redo() {
		if (!redoHistory.length) {
			notify('没有可重做的操作');
			return;
		}
		history.push(diagram.innerHTML);
		diagram.innerHTML = redoHistory.pop();
		syncDocumentState();
		notify('已重做');
	}

	document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => setTool(button.dataset.tool)));
	document.querySelectorAll('[data-place]').forEach(button => button.addEventListener('click', () => setTool('place', button.dataset.place)));
	document.querySelectorAll('[data-layer]').forEach(button => button.addEventListener('click', () => {
		activeLayer = button.dataset.layer;
		applyLayer();
	}));
	document.querySelector('#toggle-muted').addEventListener('click', () => {
		mutedOtherLayer = !mutedOtherLayer;
		applyLayer();
	});

	diagram.addEventListener('click', (event) => {
		const node = event.target.closest('.flow-node');
		if (!node)
			return;
		if (activeTool === 'connect') {
			if (!connectionStart) {
				connectionStart = node;
				notify('已选择起点，请再选择一个节点');
			}
			else {
				connectNodes(connectionStart, node);
				connectionStart = null;
				notify('已创建流程图连线');
			}
		}
		else if (activeTool === 'select') {
			updateSelection(node);
			notify(`已选中「${node.dataset.title || '流程节点'}」`);
		}
	});

	diagram.addEventListener('click', (event) => {
		if (event.target.closest('.flow-node') || (!placementType && activeTool !== 'text'))
			return;
		const point = toSvgPoint(event);
		if (placementType)
			createNode(placementType, point.x, point.y);
		else if (activeTool === 'text')
			createText(point.x, point.y);
	});

	let dragTarget = null;
	let dragOrigin = null;
	diagram.addEventListener('pointerdown', (event) => {
		const node = event.target.closest('.flow-node');
		if (!node || activeTool !== 'select' || placementType)
			return;
		dragTarget = node;
		const point = toSvgPoint(event);
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		dragOrigin = { pointerX: point.x, pointerY: point.y, x: matrix?.e || 0, y: matrix?.f || 0, moved: false };
		node.setPointerCapture?.(event.pointerId);
	});
	diagram.addEventListener('pointermove', (event) => {
		if (!dragTarget || !dragOrigin)
			return;
		const point = toSvgPoint(event);
		const dx = point.x - dragOrigin.pointerX;
		const dy = point.y - dragOrigin.pointerY;
		if (!dragOrigin.moved && Math.abs(dx) + Math.abs(dy) > 3) {
			dragOrigin.moved = true;
			snapshot();
		}
		if (dragOrigin.moved)
			dragTarget.setAttribute('transform', `translate(${dragOrigin.x + dx} ${dragOrigin.y + dy})`);
	});
	diagram.addEventListener('pointerup', () => {
		if (dragTarget && dragOrigin?.moved) {
			saveScene();
		}
		dragTarget = null;
		dragOrigin = null;
	});

	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			closeTextPrompt(null);
			setTool('select');
			document.querySelector('#modal').hidden = true;
			notify('已切换到选择工具');
		}
		else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
			event.preventDefault();
			event.shiftKey ? redo() : undo();
		}
		else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
			event.preventDefault();
			redo();
		}
		else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
			event.preventDefault();
			createDocument();
		}
	});

	document.querySelector('#undo').addEventListener('click', undo);
	document.querySelector('#redo').addEventListener('click', redo);
	document.querySelector('#scroll-left').addEventListener('click', () => tabsElement.scrollBy({ left: -180, behavior: 'smooth' }));
	document.querySelector('#scroll-right').addEventListener('click', () => tabsElement.scrollBy({ left: 180, behavior: 'smooth' }));
	document.querySelector('#toggle-ai').addEventListener('click', () => {
		const opening = aiPanel.hidden;
		aiPanel.hidden = !opening;
		inspector.hidden = opening;
		document.querySelector('#toggle-ai').classList.toggle('active', opening);
	});
	document.querySelector('#close-ai').addEventListener('click', () => {
		aiPanel.hidden = true;
		inspector.hidden = false;
		document.querySelector('#toggle-ai').classList.remove('active');
	});
	document.querySelector('#settings').addEventListener('click', () => {
		document.querySelector('#modal').hidden = false;
	});
	document.querySelector('#close-modal').addEventListener('click', () => {
		document.querySelector('#modal').hidden = true;
	});
	document.querySelector('#done-modal').addEventListener('click', () => {
		document.querySelector('#modal').hidden = true;
	});
	document.querySelector('#text-form').addEventListener('submit', (event) => {
		event.preventDefault();
		closeTextPrompt(document.querySelector('#text-input').value.trim() || null);
	});
	document.querySelector('#cancel-text').addEventListener('click', () => closeTextPrompt(null));
	document.querySelector('#cancel-text-close').addEventListener('click', () => closeTextPrompt(null));
	document.querySelector('#grid-setting').addEventListener('change', event => app.classList.toggle('no-grid', !event.target.checked));
	document.querySelector('#edit').addEventListener('click', () => notify('双击节点可打开关联原理图（原理图绑定功能后续完善）'));
	document.querySelector('#open-schematic').addEventListener('click', () => notify('原理图绑定入口已预留，后续接入 EDA 原理图页面'));
	document.querySelector('.edit-name').addEventListener('click', async () => {
		const current = selectedTitle.textContent;
		if (current === '未选择节点')
			return notify('请先选择一个节点');
		const updated = await requestText('编辑节点名称', current);
		if (!updated)
			return;
		const node = diagram.querySelector('.flow-node.selected');
		if (!node)
			return;
		snapshot();
		node.dataset.title = updated;
		const label = node.querySelector('.node-title');
		if (label)
			label.textContent = updated;
		selectedTitle.textContent = updated;
		saveScene();
	});
	document.querySelector('#minimize').addEventListener('click', () => app.classList.toggle('minimized'));
	document.querySelector('#maximize').addEventListener('click', async () => {
		try {
			if (!document.fullscreenElement)
				await app.requestFullscreen();
			else
				await document.exitFullscreen();
			app.classList.toggle('fullscreen', Boolean(document.fullscreenElement));
		}
		catch {
			notify('当前环境不支持全屏显示');
		}
	});
	document.querySelector('#close').addEventListener('click', () => {
		app.classList.add('closed');
		notify('工作区已收起，可从扩展菜单重新打开');
	});

	document.querySelectorAll('.suggestion-list button').forEach(button => button.addEventListener('click', () => {
		document.querySelector('#chat-input').value = button.textContent;
		document.querySelector('#chat-input').focus();
	}));
	document.querySelector('#chat-form').addEventListener('submit', (event) => {
		event.preventDefault();
		const input = document.querySelector('#chat-input');
		const message = input.value.trim();
		if (!message)
			return;
		const userMessage = document.createElement('div');
		userMessage.className = 'user-message';
		userMessage.textContent = message;
		document.querySelector('#chat-messages').append(userMessage);
		const reply = document.createElement('div');
		reply.className = 'assistant-message';
		reply.innerHTML = '<span class="assistant-avatar">✦</span><div><b>电源设计助手</b><p>对话服务将在后续版本接入。当前可以先结合右侧节点参数和画布中的电源路径进行设计梳理。</p></div>';
		document.querySelector('#chat-messages').append(reply);
		input.value = '';
		document.querySelector('#chat-messages').scrollTop = document.querySelector('#chat-messages').scrollHeight;
	});

	document.querySelectorAll('.form-field input:not([disabled]), .form-field textarea, .form-field select').forEach((field) => {
		field.addEventListener('change', () => {
			document.querySelector('.panel-footer').innerHTML = '<span class="saved-indicator"></span>参数已更新 · 尚未持久化 <span class="footer-shortcut">原型</span>';
		});
	});

	renderTabs();
	applyLayer();
})();
