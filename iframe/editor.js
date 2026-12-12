(() => {
	const app = document.querySelector('#app');
	const diagram = document.querySelector('#diagram');
	const viewport = document.querySelector('#canvas-viewport');
	const tabsElement = document.querySelector('#tabs');
	const inspector = document.querySelector('#inspector');
	const aiPanel = document.querySelector('#ai-panel');
	const toolsMenu = document.querySelector('#tools-menu');
	const nodeContextMenu = document.querySelector('#node-context-menu');
	const toast = document.querySelector('#toast');
	const toolStatus = document.querySelector('#tool-status');
	const selectedTitle = document.querySelector('#selected-title');
	const nodeType = document.querySelector('#node-type');
	const definitions = diagram.querySelector('defs').outerHTML;
	const history = [];
	const redoHistory = [];
	const documents = [{ id: 1, title: 'AGV 小车电源树', scene: null }];
	const defaultViewBox = { x: 0, y: 0, width: 1080, height: 700 };
	const sampleNodes = diagram.querySelectorAll('.flow-node');
	let activeDocument = documents[0];
	let nextDocumentId = 2;
	let nextFlowNodeId = 1;
	let activeTool = 'select';
	let placementType = null;
	let activeLayer = 'power';
	let mutedOtherLayer = false;
	let connectionStart = null;
	let contextNode = null;
	let panOrigin = null;
	let currentViewBox = { ...defaultViewBox };
	let toastTimer;
	let textPromptResolver = null;
	sampleNodes.forEach((node) => {
		node.dataset.nodeId = `node-${nextFlowNodeId}`;
		nextFlowNodeId += 1;
		node.dataset.status = node.querySelector('.status-badge') ? 'complete' : 'pending';
	});
	associateStaticWires();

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

	function snap(value, step = 15) {
		if (!document.querySelector('#snap-setting').checked)
			return value;
		return Math.round(value / step) * step;
	}

	function setViewBox(box) {
		currentViewBox = box;
		diagram.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
	}

	function fitCanvas() {
		setViewBox({ ...defaultViewBox });
		notify('画布已适应窗口');
	}

	function toggleTransparency() {
		const enabled = document.body.classList.toggle('transparency-mode');
		const button = document.querySelector('#toggle-transparency');
		button.classList.toggle('active', enabled);
		button.setAttribute('aria-pressed', String(enabled));
		button.title = enabled ? '恢复编辑区不透明显示' : '透明化 (4)：将下方编辑区设为 15% 透明';
	}

	async function toggleFullscreen() {
		try {
			if (!document.fullscreenElement)
				await app.requestFullscreen();
			else
				await document.exitFullscreen();
		}
		catch {
			notify('请使用窗口标题栏的最大化按钮');
		}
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
			title.title = documentState.title;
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
		const activeTab = tabsElement.querySelector('.tab.active');
		if (activeTab) {
			const index = Array.from(tabsElement.querySelectorAll('.tab')).indexOf(activeTab);
			const targetScroll = index * activeTab.offsetWidth;
			tabsElement.scrollLeft = Math.min(targetScroll, tabsElement.scrollWidth - tabsElement.clientWidth);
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
		setViewBox({ ...defaultViewBox });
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
		setViewBox({ ...defaultViewBox });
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
			setViewBox({ ...defaultViewBox });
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
			<text class="canvas-caption" x="42" y="663">POWER BUDGET · FLOWCHART</text>
			<g class="resize-handles"></g>`;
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
			positive: { title: '电源输入', cls: 'source-node', w: 105, h: 30, titleX: 64, titleY: 20, shape: `<path class="node-shape" d="M 6 0 H 99 Q 105 0 105 6 V 30 H 0 V 6 Q 0 0 6 0 Z"/><circle class="node-icon" cx="14" cy="15" r="6.5"/><path class="icon-mark" d="M 14 11 V 19 M 10 15 H 18"/>` },
			convert: { title: '电压变换', cls: 'convert-node', w: 135, h: 45, titleX: 67.5, titleY: 27, shape: `<path class="node-shape" d="M 0 22.5 L 15 0 H 120 L 135 22.5 L 120 45 H 15 Z"/>` },
			process: { title: '处理环节', cls: 'process-node', w: 135, h: 60, titleX: 67.5, titleY: 35, shape: `<rect class="node-shape" width="135" height="60"/>` },
			negative: { title: '负极回流', cls: 'return-node', w: 105, h: 30, titleX: 64, titleY: 20, shape: `<path class="node-shape" d="M 0 0 H 105 V 24 Q 105 30 99 30 H 6 Q 0 30 0 24 Z"/><circle class="return-icon" cx="14" cy="15" r="6.5"/><path class="return-mark" d="M 10 15 H 18 M 12 12 L 16 18 M 16 12 L 12 18"/>` },
			ground: { title: '地网络', cls: 'ground-node', w: 165, h: 90, titleX: 15, titleY: 22, shape: `<rect class="network-box" width="165" height="90" rx="10"/><text class="network-label" x="15" y="22">地网络</text>` },
		};
		const node = labels[type] || labels.process;
		const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
		group.setAttribute('class', `flow-node ${node.cls}`);
		group.dataset.node = type;
		group.dataset.nodeId = `node-${nextFlowNodeId}`;
		nextFlowNodeId += 1;
		group.dataset.title = node.title;
		group.dataset.status = 'pending';
		group.dataset.width = String(node.w);
		group.dataset.height = String(node.h);
		group.setAttribute('transform', `translate(${snap(Math.max(28, Math.min(912, x - node.w / 2)))} ${snap(Math.max(50, Math.min(590, y - node.h / 2)))})`);
		group.setAttribute('tabindex', '0');
		group.innerHTML = type === 'ground'
			? node.shape
			: `${node.shape}<text class="node-title" x="${node.titleX}" y="${node.titleY}" text-anchor="middle">${node.title}</text>`;
		snapshot();
		const marker = type === 'ground' ? diagram.querySelector('.connections') : diagram.querySelector('.canvas-caption');
		diagram.insertBefore(group, marker || null);
		if (type === 'ground')
			createGroundResizeHandle(group);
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
		if (!start || !end || start === end) {
			notify('请选择两个不同节点进行连线');
			return false;
		}
		if ((start.dataset.node === 'ground' && end.dataset.node !== 'negative')
			|| (end.dataset.node === 'ground' && start.dataset.node !== 'negative')) {
			notify('地网络只能与负极节点连线');
			return false;
		}
		const startBox = nodeBounds(start);
		const endBox = nodeBounds(end);
		const dx = endBox.cx - startBox.cx;
		const dy = endBox.cy - startBox.cy;
		let sx = startBox.cx;
		let sy = startBox.cy;
		let ex = endBox.cx;
		let ey = endBox.cy;
		let pathData;
		if (Math.abs(dx) >= Math.abs(dy)) {
			sx += Math.sign(dx) * startBox.width / 2;
			ex -= Math.sign(dx) * endBox.width / 2;
			sx = snap(sx, 7.5);
			sy = snap(sy, 7.5);
			ex = snap(ex, 7.5);
			ey = snap(ey, 7.5);
			const middleX = snap((sx + ex) / 2, 7.5);
			pathData = `M ${sx} ${sy} H ${middleX} V ${ey} H ${ex}`;
		}
		else {
			sy += Math.sign(dy) * startBox.height / 2;
			ey -= Math.sign(dy) * endBox.height / 2;
			sx = snap(sx, 7.5);
			sy = snap(sy, 7.5);
			ex = snap(ex, 7.5);
			ey = snap(ey, 7.5);
			const middleY = snap((sy + ey) / 2, 7.5);
			pathData = `M ${sx} ${sy} V ${middleY} H ${ex} V ${ey}`;
		}
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('class', `wire ${activeLayer === 'signal' ? 'signal-wire' : ''}`);
		path.setAttribute('d', pathData);
		path.setAttribute('marker-end', `url(#arrow-${activeLayer})`);
		path.dataset.from = start.dataset.nodeId;
		path.dataset.to = end.dataset.nodeId;
		snapshot();
		const layer = diagram.querySelector(activeLayer === 'signal' ? '.signal-layer' : '.power-layer');
		layer.append(path);
		saveScene();
		return true;
	}

	function nodeBounds(node) {
		const bounds = node.getBBox();
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		const x = bounds.x + (matrix?.e || 0);
		const y = bounds.y + (matrix?.f || 0);
		return {
			x,
			y,
			width: bounds.width,
			height: bounds.height,
			cx: x + bounds.width / 2,
			cy: y + bounds.height / 2,
		};
	}

	function resizeGroundNode(node, width, height) {
		const box = node.querySelector('.network-box');
		box.setAttribute('width', String(width));
		box.setAttribute('height', String(height));
		node.dataset.width = String(width);
		node.dataset.height = String(height);
		syncGroundResizeHandle(node);
	}

	function createGroundResizeHandle(node) {
		const control = document.createElementNS('http://www.w3.org/2000/svg', 'g');
		control.setAttribute('class', 'network-resize-control');
		control.dataset.resizeId = node.dataset.nodeId;
		const handle = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
		handle.setAttribute('class', 'network-resize-handle');
		handle.setAttribute('width', '12');
		handle.setAttribute('height', '12');
		handle.setAttribute('rx', '2');
		handle.setAttribute('title', '拖动调整地网络大小');
		control.append(handle);
		diagram.querySelector('.resize-handles').append(control);
		syncGroundResizeHandle(node);
	}

	function syncGroundResizeHandle(node) {
		const control = diagram.querySelector(`.network-resize-control[data-resize-id="${node.dataset.nodeId}"]`);
		if (!control)
			return;
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		const width = Number(node.dataset.width);
		const height = Number(node.dataset.height);
		control.setAttribute('transform', `translate(${matrix?.e || 0} ${matrix?.f || 0})`);
		const handle = control.querySelector('.network-resize-handle');
		handle.setAttribute('x', String(width - 12));
		handle.setAttribute('y', String(height - 12));
	}

	function associateStaticWires() {
		diagram.querySelectorAll('.wire').forEach((wire) => {
			const length = wire.getTotalLength();
			const start = wire.getPointAtLength(0);
			const end = wire.getPointAtLength(length);
			const nearestNodeId = (point) => {
				let closestNode = null;
				let closestDistance = 24;
				sampleNodes.forEach((node) => {
					const bounds = nodeBounds(node);
					const dx = Math.max(bounds.x - point.x, 0, point.x - (bounds.x + bounds.width));
					const dy = Math.max(bounds.y - point.y, 0, point.y - (bounds.y + bounds.height));
					const distance = Math.hypot(dx, dy);
					if (distance < closestDistance) {
						closestNode = node;
						closestDistance = distance;
					}
				});
				return closestNode?.dataset.nodeId;
			};
			const from = nearestNodeId(start);
			const to = nearestNodeId(end);
			if (from)
				wire.dataset.from = from;
			if (to)
				wire.dataset.to = to;
		});
	}

	function hideContextMenu() {
		nodeContextMenu.hidden = true;
		contextNode = null;
	}

	function openNodeContextMenu(node, event) {
		event.preventDefault();
		updateSelection(node);
		contextNode = node;
		document.querySelector('#context-status').textContent = node.dataset.status === 'complete' ? '标记为待检查' : '标记为通过';
		nodeContextMenu.hidden = false;
		const menuBounds = nodeContextMenu.getBoundingClientRect();
		nodeContextMenu.style.left = `${Math.min(event.clientX, window.innerWidth - menuBounds.width - 8)}px`;
		nodeContextMenu.style.top = `${Math.min(event.clientY, window.innerHeight - menuBounds.height - 8)}px`;
	}

	async function renameNode(node) {
		const updated = await requestText('编辑节点名称', node.dataset.title || '流程节点');
		if (!updated)
			return;
		snapshot();
		node.dataset.title = updated;
		const label = node.querySelector('.node-title');
		if (label)
			label.textContent = updated;
		selectedTitle.textContent = updated;
		saveScene();
	}

	function toggleNodeStatus(node) {
		snapshot();
		node.dataset.status = node.dataset.status === 'complete' ? 'pending' : 'complete';
		let badge = node.querySelector('.status-badge');
		if (!badge) {
			const bounds = node.getBBox();
			badge = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
			badge.setAttribute('class', 'status-badge');
			badge.setAttribute('cx', String(bounds.x + bounds.width - 12));
			badge.setAttribute('cy', String(bounds.y + 12));
			badge.setAttribute('r', '5');
			node.append(badge);
		}
		badge.classList.toggle('complete', node.dataset.status === 'complete');
		badge.classList.toggle('pending', node.dataset.status !== 'complete');
		saveScene();
	}

	function deleteNode(node) {
		const nodeId = node.dataset.nodeId;
		snapshot();
		diagram.querySelector(`.network-resize-control[data-resize-id="${nodeId}"]`)?.remove();
		diagram.querySelectorAll('.wire[data-from], .wire[data-to]').forEach((wire) => {
			if (wire.dataset.from === nodeId || wire.dataset.to === nodeId)
				wire.remove();
		});
		node.remove();
		updateSelection(null);
		syncDocumentState();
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
		if (!node || placementType)
			return;
		if (activeTool === 'connect') {
			if (!connectionStart) {
				connectionStart = node;
				notify('已选择起点，请再选择一个节点');
			}
			else {
				const connected = connectNodes(connectionStart, node);
				connectionStart = null;
				if (connected)
					notify('已创建流程图连线');
			}
		}
		else if (activeTool === 'select') {
			updateSelection(node);
			notify(`已选中「${node.dataset.title || '流程节点'}」`);
		}
	});

	diagram.addEventListener('click', (event) => {
		if ((event.target.closest('.flow-node') && !placementType) || (!placementType && activeTool !== 'text'))
			return;
		const point = toSvgPoint(event);
		if (placementType)
			createNode(placementType, point.x, point.y);
		else if (activeTool === 'text')
			createText(point.x, point.y);
	});

	let dragTarget = null;
	let dragOrigin = null;
	let resizeTarget = null;
	let resizeOrigin = null;
	diagram.addEventListener('pointerdown', (event) => {
		if (event.button !== 0 || activeTool !== 'select' || placementType)
			return;
		const resizeHandle = event.target.closest('.network-resize-handle');
		if (resizeHandle) {
			const control = resizeHandle.closest('.network-resize-control');
			resizeTarget = diagram.querySelector(`.flow-node[data-node-id="${control.dataset.resizeId}"]`);
			if (!resizeTarget)
				return;
			const point = toSvgPoint(event);
			resizeOrigin = {
				pointerX: point.x,
				pointerY: point.y,
				width: Number(resizeTarget.dataset.width),
				height: Number(resizeTarget.dataset.height),
				moved: false,
			};
			event.preventDefault();
			resizeHandle.setPointerCapture?.(event.pointerId);
			return;
		}
		const node = event.target.closest('.flow-node');
		if (!node)
			return;
		dragTarget = node;
		const point = toSvgPoint(event);
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		dragOrigin = { pointerX: point.x, pointerY: point.y, x: matrix?.e || 0, y: matrix?.f || 0, moved: false };
		node.setPointerCapture?.(event.pointerId);
	});
	diagram.addEventListener('pointermove', (event) => {
		if (resizeTarget && resizeOrigin) {
			const point = toSvgPoint(event);
			const width = Math.max(165, snap(resizeOrigin.width + point.x - resizeOrigin.pointerX));
			const height = Math.max(90, snap(resizeOrigin.height + point.y - resizeOrigin.pointerY));
			if (width !== resizeOrigin.width || height !== resizeOrigin.height) {
				if (!resizeOrigin.moved) {
					snapshot();
					resizeOrigin.moved = true;
				}
				resizeGroundNode(resizeTarget, width, height);
			}
			return;
		}
		if (!dragTarget || !dragOrigin)
			return;
		const point = toSvgPoint(event);
		const dx = point.x - dragOrigin.pointerX;
		const dy = point.y - dragOrigin.pointerY;
		if (!dragOrigin.moved && Math.abs(dx) + Math.abs(dy) > 3) {
			dragOrigin.moved = true;
			snapshot();
		}
		if (dragOrigin.moved) {
			dragTarget.setAttribute('transform', `translate(${snap(dragOrigin.x + dx)} ${snap(dragOrigin.y + dy)})`);
			if (dragTarget.dataset.node === 'ground')
				syncGroundResizeHandle(dragTarget);
		}
	});
	diagram.addEventListener('pointerup', () => {
		if (resizeTarget && resizeOrigin?.moved)
			saveScene();
		resizeTarget = null;
		resizeOrigin = null;
		if (dragTarget && dragOrigin?.moved) {
			saveScene();
		}
		dragTarget = null;
		dragOrigin = null;
	});

	viewport.addEventListener('wheel', (event) => {
		event.preventDefault();
		if (event.shiftKey) {
			const scale = currentViewBox.height / viewport.clientHeight;
			setViewBox({ ...currentViewBox, y: currentViewBox.y + event.deltaY * scale });
			return;
		}
		if (event.altKey) {
			const scale = currentViewBox.width / viewport.clientWidth;
			setViewBox({ ...currentViewBox, x: currentViewBox.x + event.deltaY * scale });
			return;
		}
		const point = toSvgPoint(event);
		const zoomRate = event.ctrlKey ? 0.00035 : 0.0014;
		const zoom = Math.exp(event.deltaY * zoomRate);
		const width = Math.max(360, Math.min(3240, currentViewBox.width * zoom));
		const height = width * defaultViewBox.height / defaultViewBox.width;
		const x = point.x - (point.x - currentViewBox.x) * width / currentViewBox.width;
		const y = point.y - (point.y - currentViewBox.y) * height / currentViewBox.height;
		setViewBox({ x, y, width, height });
	}, { passive: false });

	viewport.addEventListener('pointerdown', (event) => {
		if ((event.button !== 1 && event.button !== 2) || (event.button === 1 && event.target.closest('.flow-node')))
			return;
		event.preventDefault();
		hideContextMenu();
		toolsMenu.hidden = true;
		panOrigin = {
			clientX: event.clientX,
			clientY: event.clientY,
			viewBox: { ...currentViewBox },
			button: event.button,
			node: event.button === 2 ? event.target.closest('.flow-node') : null,
			moved: false,
		};
		viewport.classList.add('is-panning');
		viewport.setPointerCapture(event.pointerId);
	});
	viewport.addEventListener('pointermove', (event) => {
		if (!panOrigin)
			return;
		const dx = event.clientX - panOrigin.clientX;
		const dy = event.clientY - panOrigin.clientY;
		if (!panOrigin.moved && Math.abs(dx) + Math.abs(dy) <= 3)
			return;
		panOrigin.moved = true;
		const scaleX = panOrigin.viewBox.width / viewport.clientWidth;
		const scaleY = panOrigin.viewBox.height / viewport.clientHeight;
		const x = panOrigin.viewBox.x - dx * scaleX;
		const y = panOrigin.viewBox.y - dy * scaleY;
		setViewBox({ ...panOrigin.viewBox, x, y });
	});
	viewport.addEventListener('pointerup', (event) => {
		if (!panOrigin)
			return;
		const completedPan = panOrigin;
		panOrigin = null;
		viewport.classList.remove('is-panning');
		if (completedPan.button === 2 && !completedPan.moved && completedPan.node) {
			openNodeContextMenu(completedPan.node, {
				preventDefault() {},
				clientX: event.clientX,
				clientY: event.clientY,
			});
		}
	});
	viewport.addEventListener('pointercancel', () => {
		panOrigin = null;
		viewport.classList.remove('is-panning');
	});
	viewport.addEventListener('contextmenu', (event) => {
		event.preventDefault();
	});

	document.addEventListener('keydown', (event) => {
		if (event.target.closest('input, textarea, select') && event.key !== 'Escape')
			return;
		if (event.key === 'Escape') {
			closeTextPrompt(null);
			hideContextMenu();
			toolsMenu.hidden = true;
			setTool('select');
			document.querySelector('#modal').hidden = true;
			notify('已切换到选择工具');
		}
		else if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && '1234qwert'.includes(event.key.toLowerCase())) {
			event.preventDefault();
			switch (event.key.toLowerCase()) {
				case '1':
					setTool('select');
					break;
				case '2':
					setTool('connect');
					break;
				case '3':
					setTool('text');
					break;
				case '4':
					toggleTransparency();
					break;
				case 'q':
					setTool('place', 'positive');
					break;
				case 'w':
					setTool('place', 'convert');
					break;
				case 'e':
					setTool('place', 'process');
					break;
				case 'r':
					setTool('place', 'negative');
					break;
				case 't':
					setTool('place', 'ground');
					break;
			}
		}
		else if (event.key === 'F11') {
			event.preventDefault();
			toggleFullscreen();
		}
		else if (event.key === 'Tab' || event.key.toLowerCase() === 'f') {
			event.preventDefault();
			fitCanvas();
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
		else if (event.key === 'Delete' || event.key === 'Backspace') {
			const selected = diagram.querySelector('.flow-node.selected');
			if (selected && !event.target.closest('input, textarea, select')) {
				event.preventDefault();
				deleteNode(selected);
			}
		}
	});

	document.querySelector('#undo').addEventListener('click', undo);
	document.querySelector('#redo').addEventListener('click', redo);
	document.querySelector('#scroll-left').addEventListener('click', () => tabsElement.scrollBy({ left: -(tabsElement.querySelector('.tab')?.offsetWidth || 179), behavior: 'smooth' }));
	document.querySelector('#scroll-right').addEventListener('click', () => tabsElement.scrollBy({ left: tabsElement.querySelector('.tab')?.offsetWidth || 179, behavior: 'smooth' }));
	document.querySelector('#toggle-ai').addEventListener('click', () => {
		hideContextMenu();
		const opening = aiPanel.hidden;
		aiPanel.hidden = !opening;
		inspector.hidden = opening;
		document.querySelector('#toggle-ai').classList.toggle('active', opening);
	});
	document.querySelector('#toggle-transparency').addEventListener('click', toggleTransparency);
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
	document.querySelector('#tools-menu-button').addEventListener('click', () => {
		toolsMenu.hidden = !toolsMenu.hidden;
	});
	document.querySelector('#tool-fit').addEventListener('click', () => {
		toolsMenu.hidden = true;
		fitCanvas();
	});
	document.querySelector('#tool-maximize').addEventListener('click', () => {
		toolsMenu.hidden = true;
		toggleFullscreen();
	});
	document.querySelector('#tool-grid').addEventListener('click', () => {
		const checkbox = document.querySelector('#grid-setting');
		checkbox.checked = !checkbox.checked;
		app.classList.toggle('no-grid', !checkbox.checked);
		toolsMenu.hidden = true;
	});
	document.addEventListener('click', (event) => {
		if (!event.target.closest('#node-context-menu'))
			hideContextMenu();
		if (!event.target.closest('.tools-menu-anchor'))
			toolsMenu.hidden = true;
	});
	document.querySelector('#context-rename').addEventListener('click', () => {
		const node = contextNode;
		hideContextMenu();
		if (node)
			renameNode(node);
	});
	document.querySelector('#context-status').addEventListener('click', () => {
		if (contextNode) {
			toggleNodeStatus(contextNode);
			hideContextMenu();
		}
	});
	document.querySelector('#context-delete').addEventListener('click', () => {
		if (contextNode) {
			const node = contextNode;
			hideContextMenu();
			deleteNode(node);
		}
	});
	document.querySelector('#open-schematic').addEventListener('click', () => notify('原理图绑定入口已预留，后续接入 EDA 原理图页面'));
	document.querySelector('.edit-name').addEventListener('click', () => {
		const node = diagram.querySelector('.flow-node.selected');
		if (node)
			renameNode(node);
		else
			notify('请先选择一个节点');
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
