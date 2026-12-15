(() => {
	const app = document.querySelector('#app');
	const diagram = document.querySelector('#diagram');
	const viewport = document.querySelector('#canvas-viewport');
	const tabsElement = document.querySelector('#tabs');
	const visibilityButton = document.querySelector('#toggle-muted');
	const visibilityIcon = visibilityButton.innerHTML;
	const inspector = document.querySelector('#inspector');
	const connectionProperties = document.querySelector('#connection-properties');
	const connectionTitle = document.querySelector('#connection-title');
	const connectionLayerField = document.querySelector('#connection-layer');
	const connectionDirectionField = document.querySelector('#connection-direction');
	const aiPanel = document.querySelector('#ai-panel');
	const toolsMenu = document.querySelector('#tools-menu');
	const nodeContextMenu = document.querySelector('#node-context-menu');
	const toast = document.querySelector('#toast');
	const toolStatus = document.querySelector('#tool-status');
	const selectedTitle = document.querySelector('#selected-title');
	const nodeType = document.querySelector('#node-type');
	const inspectorProperties = document.querySelector('#inspector-properties');
	const treeItems = document.querySelector('#tree-items');
	const definitions = diagram.querySelector('defs').outerHTML;
	const history = [];
	const redoHistory = [];
	const documents = [{ id: 1, title: '流程图1', scene: emptyScene(), empty: true, filePath: null, dirty: false, imported: false }];
	const defaultViewBox = { x: 0, y: 0, width: 1080, height: 700 };
	let activeDocument = documents[0];
	let nextDocumentId = 2;
	let nextFlowNodeId = 1;
	let nextConnectionId = 1;
	let activeTool = 'select';
	let placementType = null;
	let placementPreview = null;
	let activeLayer = 'power';
	let mutedOtherLayer = false;
	let connectionDirection = 'one-way';
	let connectionDraft = null;
	let contextNode = null;
	let selectedNodeId = null;
	let selectedConnectionId = null;
	let inspectorMode = 'tree';
	let panOrigin = null;
	let currentViewBox = { ...defaultViewBox };
	let toastTimer;
	let textPromptResolver = null;
	raiseConnectionLayers();

	function notify(message) {
		toast.textContent = message;
		toast.classList.add('visible');
		window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2100);
	}

	function showConnectionAnchor(point) {
		const anchor = diagram.querySelector('#connection-anchor-preview');
		if (!anchor)
			return;
		anchor.setAttribute('transform', `translate(${point.x} ${point.y})`);
		anchor.setAttribute('visibility', 'visible');
	}

	function hideConnectionAnchor() {
		diagram.querySelector('#connection-anchor-preview')?.setAttribute('visibility', 'hidden');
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

	function diagramNodeLayers() {
		let groundLayer = diagram.querySelector('.ground-layer');
		let flowLayer = diagram.querySelector('.flow-layer');
		const caption = diagram.querySelector('.canvas-caption');
		if (!groundLayer) {
			groundLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			groundLayer.setAttribute('class', 'ground-layer');
			diagram.insertBefore(groundLayer, flowLayer || caption || null);
		}
		if (!flowLayer) {
			flowLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			flowLayer.setAttribute('class', 'flow-layer');
			diagram.insertBefore(flowLayer, caption || null);
		}
		// 兼容旧结构：把直接挂在 SVG 上的节点收进对应图层
		for (const child of [...diagram.children]) {
			if (!child.matches('.flow-node:not(.placement-preview)'))
				continue;
			(child.classList.contains('ground-node') ? groundLayer : flowLayer).append(child);
		}
		return { groundLayer, flowLayer };
	}

	function raiseConnectionLayers() {
		const { groundLayer, flowLayer } = diagramNodeLayers();
		const caption = diagram.querySelector('.canvas-caption');
		const layers = [...diagram.querySelectorAll('.connections')];
		// 固定节点组顺序：地网络在下，普通节点在上
		diagram.insertBefore(groundLayer, caption || null);
		diagram.insertBefore(flowLayer, caption || null);
		const active = layers.filter(layer => layer.classList.contains(`${activeLayer}-layer`));
		const inactive = layers.filter(layer => !layer.classList.contains(`${activeLayer}-layer`));
		// 非当前层连线位于地网络之下
		for (const layer of inactive)
			diagram.insertBefore(layer, groundLayer);
		// 当前层连线位于普通节点之上
		for (const layer of active)
			diagram.insertBefore(layer, caption || null);
	}

	function setViewBox(box) {
		currentViewBox = box;
		diagram.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
	}

	function fitCanvas() {
		setViewBox({ ...defaultViewBox });
		notify('画布已适应窗口');
	}

	function snapshot() {
		const scene = serializedScene();
		history.push(scene);
		if (history.length > 30)
			history.shift();
		redoHistory.length = 0;
		activeDocument.scene = scene;
		pbMarkDirty();
	}

	function saveScene() {
		activeDocument.scene = serializedScene();
	}

	function serializedScene() {
		const previewIsAttached = placementPreview?.parentNode === diagram;
		const anchorPreview = diagram.querySelector('#connection-anchor-preview');
		const anchorWasVisible = anchorPreview?.getAttribute('visibility') === 'visible';
		if (previewIsAttached)
			placementPreview.remove();
		if (anchorWasVisible)
			anchorPreview.setAttribute('visibility', 'hidden');
		const scene = diagram.innerHTML;
		if (previewIsAttached)
			diagram.append(placementPreview);
		if (anchorWasVisible)
			anchorPreview.setAttribute('visibility', 'visible');
		return scene;
	}

	function replaceScene(scene) {
		diagram.innerHTML = scene;
		raiseConnectionLayers();
		if (placementPreview && placementType)
			diagram.append(placementPreview);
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
			close.setAttribute('aria-label', `关闭${documentState.title}`);
			close.textContent = '×';
			close.addEventListener('click', (event) => {
				event.stopPropagation();
				closeDocument(documentState);
			});
			tab.append(title);
			if (documentState.dirty) {
				const star = document.createElement('span');
				star.className = 'tab-dirty';
				star.textContent = '*';
				star.title = '有未保存的修改';
				tab.append(star);
			}
			tab.append(close);
			tab.addEventListener('click', () => activateDocument(documentState));
			tab.addEventListener('contextmenu', event => openTabContextMenu(documentState, event));
			tabsElement.append(tab);
		}
		const activeTab = tabsElement.querySelector('.tab.active');
		if (activeTab) {
			const index = Array.from(tabsElement.querySelectorAll('.tab')).indexOf(activeTab);
			const targetScroll = index * activeTab.offsetWidth;
			tabsElement.scrollLeft = Math.min(targetScroll, tabsElement.scrollWidth - tabsElement.clientWidth);
		}
		document.querySelector('#document-name').textContent = pbDocumentLabel(activeDocument);
	}

	function pbDocumentLabel(documentState) {
		return `${documentState?.title || '流程图'}${documentState?.dirty ? '*' : ''}`;
	}

	function pbRefreshDocumentLabels() {
		const tabElements = tabsElement.querySelectorAll('.tab');
		tabElements.forEach((tab, index) => {
			const documentState = documents[index];
			if (!documentState)
				return;
			const title = tab.querySelector('.tab-title');
			if (title) {
				title.textContent = documentState.title;
				title.title = documentState.title;
			}
			let star = tab.querySelector('.tab-dirty');
			if (documentState.dirty && !star) {
				star = document.createElement('span');
				star.className = 'tab-dirty';
				star.textContent = '*';
				star.title = '有未保存的修改';
				const close = tab.querySelector('.tab-close');
				tab.insertBefore(star, close || null);
			}
			else if (!documentState.dirty && star) {
				star.remove();
			}
			tab.title = pbDocumentLabel(documentState);
		});
		const documentName = document.querySelector('#document-name');
		if (documentName)
			documentName.textContent = pbDocumentLabel(activeDocument);
		if (document.body.classList.contains('pb-collapsed')) {
			const collapsedTitle = document.querySelector('.pb-collapsed-title');
			if (collapsedTitle)
				collapsedTitle.textContent = pbCollapsedText();
		}
	}

	function pbMarkDirty(documentState = activeDocument) {
		if (!documentState || documentState.dirty)
			return;
		documentState.dirty = true;
		pbRefreshDocumentLabels();
	}

	function pbClearDirty(documentState = activeDocument) {
		if (!documentState || !documentState.dirty)
			return;
		documentState.dirty = false;
		pbRefreshDocumentLabels();
	}

	function setEmptyCanvas(empty) {
		diagram.setAttribute('aria-label', empty ? '空白流程图画布' : '流程图画布');
	}

	function activateDocument(documentState) {
		if (documentState.id === activeDocument.id)
			return;
		saveScene();
		activeDocument = documentState;
		replaceScene(activeDocument.scene || emptyScene());
		resetHistory();
		renderTabs();
		setEmptyCanvas(activeDocument.empty);
		updateSelection(null);
		applyLayer();
		setViewBox({ ...defaultViewBox });
	}

	function createDocument() {
		saveScene();
		const title = `流程图${nextDocumentId - 1}`;
		const documentState = { id: nextDocumentId++, title, scene: emptyScene(), empty: true, filePath: null, dirty: false, imported: false };
		documents.push(documentState);
		activeDocument = documentState;
		replaceScene(documentState.scene);
		resetHistory();
		setEmptyCanvas(true);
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
			replaceScene(activeDocument.scene || emptyScene());
			resetHistory();
			setEmptyCanvas(activeDocument.empty);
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
			<g class="ground-layer"></g><g class="flow-layer"></g>
			<text class="canvas-caption" x="42" y="663">POWER BUDGET · FLOWCHART</text>
			<g class="resize-handles"></g>
			<g class="connection-anchor-preview" id="connection-anchor-preview" visibility="hidden" pointer-events="none"><circle r="4.5" /></g>`;
	}

	function resetHistory() {
		history.length = 0;
		redoHistory.length = 0;
		cancelConnection(false);
	}

	function updateSelection(node, openProperties = true) {
		diagram.querySelectorAll('.flow-node.selected').forEach(item => item.classList.remove('selected'));
		diagram.querySelectorAll('.wire.selected').forEach(item => item.classList.remove('selected'));
		selectedNodeId = node?.dataset.nodeId || null;
		selectedConnectionId = null;
		if (node)
			node.classList.add('selected');
		inspectorMode = node && openProperties ? 'properties' : 'tree';
		renderInspector();
		window.dispatchEvent(new CustomEvent('pb:selection', { detail: node?.dataset.nodeId || null }));
	}

	function updateConnectionSelection(wire) {
		diagram.querySelectorAll('.flow-node.selected, .wire.selected').forEach(item => item.classList.remove('selected'));
		selectedNodeId = null;
		selectedConnectionId = wire?.dataset.connectionId || null;
		if (wire)
			wire.classList.add('selected');
		inspectorMode = wire ? 'connection' : 'tree';
		renderInspector();
	}

	function renderInspector() {
		const nodes = diagram.querySelectorAll('.flow-node:not(.placement-preview)');
		const groups = [
			{ type: 'positive', title: '正极节点' },
			{ type: 'convert', title: '变换节点' },
			{ type: 'process', title: '处理节点' },
			{ type: 'ground', title: '地网络' },
			{ type: 'negative', title: '负极节点' },
		];
		const selectedNode = selectedNodeId
			? diagram.querySelector(`.flow-node[data-node-id="${selectedNodeId}"]`)
			: null;
		const selectedConnection = selectedConnectionId
			? diagram.querySelector(`.wire[data-connection-id="${selectedConnectionId}"]`)
			: null;
		if (!selectedNode && !selectedConnection && inspectorMode !== 'tree' && inspectorMode !== 'eda')
			inspectorMode = 'tree';
		const showEda = inspectorMode === 'eda';
		const showProperties = Boolean(selectedNode && inspectorMode === 'properties');
		const showConnection = Boolean(selectedConnection && inspectorMode === 'connection');
		inspectorProperties.hidden = !showProperties;
		connectionProperties.hidden = !showConnection;
		document.querySelector('#node-tree').hidden = showProperties || showConnection || showEda;
		const edaView = document.querySelector('#eda-view');
		if (edaView)
			edaView.hidden = !showEda;
		if (selectedNode) {
			selectedTitle.textContent = selectedNode.dataset.title || '流程节点';
			const labels = { positive: '正极节点', convert: '变换节点', process: '处理节点', negative: '负极节点', ground: '地网络' };
			nodeType.value = labels[selectedNode.dataset.node] || '处理节点';
		}
		if (selectedConnection) {
			const fromNode = diagram.querySelector(`.flow-node[data-node-id="${selectedConnection.dataset.from}"]`);
			const toNode = diagram.querySelector(`.flow-node[data-node-id="${selectedConnection.dataset.to}"]`);
			connectionTitle.textContent = `${fromNode?.dataset.title || '起点'} → ${toNode?.dataset.title || '终点'}`;
			connectionLayerField.value = selectedConnection.dataset.layer || (selectedConnection.closest('.signal-layer') ? 'signal' : 'power');
			connectionDirectionField.value = selectedConnection.dataset.direction || (selectedConnection.hasAttribute('marker-start') ? 'two-way' : 'one-way');
		}

		treeItems.replaceChildren();
		for (const [index, group] of groups.entries()) {
			const groupNodes = Array.from(nodes).filter(node => node.dataset.node === group.type);
			const section = document.createElement('section');
			section.className = `tree-group${index % 2 ? ' tree-group-alt' : ''}`;
			const heading = document.createElement('div');
			heading.className = 'tree-group-heading';
			const groupTitle = document.createElement('span');
			groupTitle.textContent = group.title;
			const groupCount = document.createElement('span');
			groupCount.textContent = String(groupNodes.length);
			heading.append(groupTitle, groupCount);
			const items = document.createElement('div');
			items.className = 'tree-group-items';
			items.setAttribute('role', 'group');
			for (const node of groupNodes) {
				const item = document.createElement('button');
				item.className = 'tree-item';
				item.type = 'button';
				item.setAttribute('role', 'treeitem');
				item.setAttribute('aria-pressed', String(node.dataset.nodeId === selectedNodeId));
				item.dataset.nodeId = node.dataset.nodeId;
				const chevron = document.createElement('span');
				chevron.className = 'tree-chevron';
				chevron.setAttribute('aria-hidden', 'true');
				chevron.textContent = '›';
				const title = document.createElement('span');
				title.textContent = node.dataset.title || '流程节点';
				item.append(chevron, title);
				item.addEventListener('click', () => updateSelection(node, false));
				item.addEventListener('dblclick', () => updateSelection(node, true));
				items.append(item);
			}
			section.append(heading, items);
			treeItems.append(section);
		}
		document.querySelector('#tree-count').textContent = String(nodes.length);
		document.querySelector('#tree-empty').hidden = nodes.length > 0;
	}

	function setTool(tool, placement) {
		if (connectionDraft && tool !== 'connect')
			cancelConnection(true);
		if (tool !== 'connect')
			hideConnectionAnchor();
		if (placementPreview && (!placement || placementPreview.dataset.node !== placement)) {
			placementPreview.remove();
			placementPreview = null;
		}
		activeTool = tool;
		placementType = placement || null;
		if (placementType && !placementPreview) {
			placementPreview = createNodeElement(placementType, true);
			placementPreview.style.visibility = 'hidden';
			diagram.append(placementPreview);
		}
		document.querySelectorAll('.tool-button[data-tool]').forEach(button => button.classList.toggle('active', button.dataset.tool === tool));
		document.querySelectorAll('.palette-button').forEach(button => button.classList.toggle('active', button.dataset.place === placementType));
		const toolLabels = {
			select: '选择工具',
			connect: connectionDirection === 'one-way' ? '单向连线工具' : '双向连线工具',
			text: '文字工具',
		};
		toolStatus.textContent = placement ? `放置${nodeTypeLabel(placement)}` : (toolLabels[tool] || '选择工具');
		diagram.style.cursor = placement || tool === 'text' ? 'crosshair' : tool === 'connect' ? 'cell' : 'default';
	}

	function cancelConnection(showPrompt) {
		if (!connectionDraft)
			return;
		connectionDraft.preview.remove();
		connectionDraft = null;
		hideConnectionAnchor();
		if (showPrompt)
			notify('请连接到下一节点');
	}

	function setConnectionMode(direction) {
		if (connectionDraft)
			cancelConnection(true);
		connectionDirection = direction;
		document.querySelector('#connect-one-way').classList.toggle('active', direction === 'one-way');
		document.querySelector('#connect-one-way').setAttribute('aria-pressed', String(direction === 'one-way'));
		document.querySelector('#connect-two-way').classList.toggle('active', direction === 'two-way');
		document.querySelector('#connect-two-way').setAttribute('aria-pressed', String(direction === 'two-way'));
		document.querySelector('#connect-one-way').title = direction === 'one-way' ? '单向连线（已选 · ` 切换）' : '单向连线（` 切换）';
		document.querySelector('#connect-two-way').title = direction === 'two-way' ? '双向连线（已选 · ` 切换）' : '双向连线（` 切换）';
		setTool('connect');
	}

	function toggleConnectionDirection() {
		const next = connectionDirection === 'one-way' ? 'two-way' : 'one-way';
		if (connectionDraft)
			cancelConnection(true);
		connectionDirection = next;
		document.querySelector('#connect-one-way').classList.toggle('active', next === 'one-way');
		document.querySelector('#connect-one-way').setAttribute('aria-pressed', String(next === 'one-way'));
		document.querySelector('#connect-two-way').classList.toggle('active', next === 'two-way');
		document.querySelector('#connect-two-way').setAttribute('aria-pressed', String(next === 'two-way'));
		notify(next === 'one-way' ? '连线方向：单向' : '连线方向：双向');
	}

	function startConnection(node, point) {
		const layer = activeLayer;
		const preview = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		const startPoint = pointOnNodeEdge(node, point);
		connectionDraft = {
			startNode: node,
			startPoint,
			waypoints: [],
			direction: connectionDirection,
			layer,
			preview,
		};
		diagram.querySelector(layer === 'signal' ? '.signal-layer' : '.power-layer').append(preview);
		updateConnectionPreview({ x: startPoint.x, y: startPoint.y });
		notify('点击画布添加折点，点击目标节点完成连线');
	}

	function updateConnectionPreview(endPoint) {
		if (!connectionDraft)
			return;
		const draft = connectionDraft;
		const path = draft.preview;
		path.setAttribute('class', `wire connection-preview${draft.layer === 'signal' ? ' signal-wire' : ''}`);
		const atStart = !draft.waypoints.length
			&& endPoint.x === draft.startPoint.x
			&& endPoint.y === draft.startPoint.y
			&& !endPoint.edgeAxis;
		path.setAttribute('visibility', atStart ? 'hidden' : 'visible');
		path.setAttribute('d', connectionPathData(draft.startPoint, draft.waypoints, endPoint));
		path.setAttribute('marker-end', `url(#arrow-${draft.layer})`);
		if (draft.direction === 'two-way')
			path.setAttribute('marker-start', `url(#arrow-${draft.layer})`);
		else
			path.removeAttribute('marker-start');
	}

	function connectionPathData(startPoint, waypoints, endPoint) {
		const startLead = nodeEdgeLead(startPoint);
		const endLead = nodeEdgeLead(endPoint);
		const points = [
			startPoint,
			...(startLead ? [startLead] : []),
			...waypoints,
			...(endLead ? [endLead] : []),
			endPoint,
		];
		const commands = [`M ${startPoint.x} ${startPoint.y}`];
		for (let index = 1; index < points.length; index++) {
			const previous = points[index - 1];
			const point = points[index];
			const dx = point.x - previous.x;
			const dy = point.y - previous.y;
			if (startLead && index === 1) {
				commands.push(startPoint.edgeAxis === 'vertical' ? `V ${point.y}` : `H ${point.x}`);
			}
			else if (endLead && index === points.length - 1) {
				commands.push(endPoint.edgeAxis === 'vertical' ? `V ${point.y}` : `H ${point.x}`);
			}
			else if (Math.abs(dx) < 0.001) {
				commands.push(`V ${point.y}`);
			}
			else if (Math.abs(dy) < 0.001) {
				commands.push(`H ${point.x}`);
			}
			else if (Math.abs(dx) >= Math.abs(dy)) {
				commands.push(`V ${point.y}`, `H ${point.x}`);
			}
			else {
				commands.push(`H ${point.x}`, `V ${point.y}`);
			}
		}
		return commands.join(' ');
	}

	function nodeEdgeLead(point) {
		if (!point.edgeAxis || !point.outward)
			return null;
		const distance = 15;
		return point.edgeAxis === 'vertical'
			? { x: point.x, y: point.y + point.outward * distance }
			: { x: point.x + point.outward * distance, y: point.y };
	}

	function updatePlacementPreview(point) {
		if (!placementPreview || !placementType)
			return;
		const definition = nodeDefinition(placementType);
		const x = snap(point.x - definition.w / 2);
		const y = snap(point.y - definition.h / 2);
		const position = clampNodePosition(placementPreview, x, y, definition.w, definition.h);
		placementPreview.setAttribute('transform', `translate(${position.x} ${position.y})`);
		placementPreview.style.visibility = 'visible';
	}

	function pointOnNodeEdge(node, point) {
		const shape = node.querySelector('.node-shape, .network-box');
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		const toWorld = localPoint => ({
			x: localPoint.x * (matrix?.a || 1) + localPoint.y * (matrix?.c || 0) + (matrix?.e || 0),
			y: localPoint.x * (matrix?.b || 0) + localPoint.y * (matrix?.d || 1) + (matrix?.f || 0),
			localX: localPoint.x,
			localY: localPoint.y,
		});
		const bounds = shape.getBBox();
		let nearest = null;
		let nearestAxis = null;
		let nearestOutward = 0;
		let closestDistance = Infinity;
		const consider = (localPoint, localNormal) => {
			const candidate = toWorld(localPoint);
			const distance = Math.hypot(candidate.x - point.x, candidate.y - point.y);
			if (distance < closestDistance) {
				nearest = candidate;
				closestDistance = distance;
				if (localNormal) {
					const normalX = localNormal.x * (matrix?.a || 1) + localNormal.y * (matrix?.c || 0);
					const normalY = localNormal.x * (matrix?.b || 0) + localNormal.y * (matrix?.d || 1);
					nearestAxis = Math.abs(normalX) > Math.abs(normalY) ? 'horizontal' : 'vertical';
					nearestOutward = Math.sign(nearestAxis === 'horizontal' ? normalX : normalY);
				}
			}
		};
		if (typeof shape.getTotalLength === 'function') {
			const length = shape.getTotalLength();
			for (let at = 0; at < length; at += 7.5) {
				const localPoint = shape.getPointAtLength(at);
				const before = shape.getPointAtLength(Math.max(0, at - 0.5));
				const after = shape.getPointAtLength(Math.min(length, at + 0.5));
				const tangentX = after.x - before.x;
				const tangentY = after.y - before.y;
				let normal = { x: -tangentY, y: tangentX };
				const centerX = bounds.x + bounds.width / 2;
				const centerY = bounds.y + bounds.height / 2;
				if (normal.x * (localPoint.x - centerX) + normal.y * (localPoint.y - centerY) < 0)
					normal = { x: -normal.x, y: -normal.y };
				consider(localPoint, normal);
			}
			const localPoint = shape.getPointAtLength(length);
			const before = shape.getPointAtLength(Math.max(0, length - 0.5));
			let normal = { x: -(localPoint.y - before.y), y: localPoint.x - before.x };
			const centerX = bounds.x + bounds.width / 2;
			const centerY = bounds.y + bounds.height / 2;
			if (normal.x * (localPoint.x - centerX) + normal.y * (localPoint.y - centerY) < 0)
				normal = { x: -normal.x, y: -normal.y };
			consider(localPoint, normal);
		}
		else {
			for (let offset = 0; offset <= bounds.width; offset += 7.5) {
				const x = Math.min(bounds.x + offset, bounds.x + bounds.width);
				consider({ x, y: bounds.y }, { x: 0, y: -1 });
				consider({ x, y: bounds.y + bounds.height }, { x: 0, y: 1 });
			}
			for (let offset = 0; offset <= bounds.height; offset += 7.5) {
				const y = Math.min(bounds.y + offset, bounds.y + bounds.height);
				consider({ x: bounds.x, y }, { x: -1, y: 0 });
				consider({ x: bounds.x + bounds.width, y }, { x: 1, y: 0 });
			}
		}
		nearest.edgeAxis = nearestAxis;
		nearest.outward = nearestOutward;
		return nearest;
	}

	function isConnectionAllowed(start, end) {
		if (start === end) {
			notify('请选择另一个节点作为连线终点');
			return false;
		}
		if ((start.dataset.node === 'ground' && end.dataset.node !== 'negative')
			|| (end.dataset.node === 'ground' && start.dataset.node !== 'negative')) {
			notify('地网络只能与负极节点连线');
			return false;
		}
		return true;
	}

	function finishConnection(endNode, endPoint) {
		const draft = connectionDraft;
		if (!isConnectionAllowed(draft.startNode, endNode))
			return;
		draft.preview.remove();
		connectionDraft = null;
		snapshot();
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('class', `wire${draft.layer === 'signal' ? ' signal-wire' : ''}`);
		const targetPoint = pointOnNodeEdge(endNode, endPoint);
		path.setAttribute('d', connectionPathData(draft.startPoint, draft.waypoints, targetPoint));
		initializeConnectionWire(path, draft.startNode, draft.startPoint, endNode, targetPoint, draft.waypoints, draft.layer, draft.direction);
		setConnectionMarkers(path);
		diagram.querySelector(draft.layer === 'signal' ? '.signal-layer' : '.power-layer').append(path);
		saveScene();
		notify('已创建流程图连线');
	}

	function setConnectionMarkers(wire) {
		const layer = wire.dataset.layer || (wire.closest('.signal-layer') ? 'signal' : 'power');
		wire.setAttribute('marker-end', `url(#arrow-${layer})`);
		if (wire.dataset.direction === 'two-way')
			wire.setAttribute('marker-start', `url(#arrow-${layer})`);
		else
			wire.removeAttribute('marker-start');
	}

	function updateConnectionProperty(property, value) {
		const wire = selectedConnectionId
			? diagram.querySelector(`.wire[data-connection-id="${selectedConnectionId}"]`)
			: null;
		if (!wire)
			return;
		snapshot();
		if (property === 'layer') {
			const targetLayer = diagram.querySelector(value === 'signal' ? '.signal-layer' : '.power-layer');
			targetLayer.append(wire);
			wire.classList.toggle('signal-wire', value === 'signal');
			wire.dataset.layer = value;
		}
		else {
			wire.dataset.direction = value;
		}
		setConnectionMarkers(wire);
		renderInspector();
		saveScene();
	}

	function deleteConnection(wire) {
		if (!wire)
			return;
		snapshot();
		wire.remove();
		updateConnectionSelection(null);
		saveScene();
		notify('已删除连线');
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

	function nodeDefinition(type) {
		const definitions = {
			positive: { title: '电源输入', cls: 'source-node', w: 105, h: 30, titleX: 64, titleY: 20, shape: `<path class="node-shape" d="M 6 0 H 99 Q 105 0 105 6 V 30 H 0 V 6 Q 0 0 6 0 Z"/><circle class="node-icon" cx="14" cy="15" r="6.5"/><path class="icon-mark" d="M 14 11 V 19 M 10 15 H 18"/>` },
			convert: { title: '电压变换', cls: 'convert-node', w: 135, h: 45, titleX: 67.5, titleY: 27, shape: `<path class="node-shape" d="M 0 22.5 L 15 0 H 120 L 135 22.5 L 120 45 H 15 Z"/>` },
			process: { title: '处理环节', cls: 'process-node', w: 135, h: 60, titleX: 67.5, titleY: 35, shape: `<rect class="node-shape" width="135" height="60"/>` },
			negative: { title: '负极回流', cls: 'return-node', w: 105, h: 30, titleX: 64, titleY: 20, shape: `<path class="node-shape" d="M 0 0 H 105 V 24 Q 105 30 99 30 H 6 Q 0 30 0 24 Z"/><circle class="return-icon" cx="14" cy="15" r="6.5"/><path class="return-mark" d="M 10 15 H 18 M 12 12 L 16 18 M 16 12 L 12 18"/>` },
			ground: { title: '地网络', cls: 'ground-node', w: 165, h: 90, titleX: 15, titleY: 22, shape: `<rect class="network-box" width="165" height="90" rx="10"/><text class="network-label" x="15" y="22">地网络</text>` },
		};
		return definitions[type] || definitions.process;
	}

	function createNodeElement(type, preview = false) {
		const node = nodeDefinition(type);
		const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
		group.setAttribute('class', `flow-node ${node.cls}${preview ? ' placement-preview' : ''}`);
		group.dataset.node = type;
		group.dataset.title = node.title;
		group.dataset.status = 'pending';
		group.dataset.width = String(node.w);
		group.dataset.height = String(node.h);
		if (!preview) {
			group.dataset.nodeId = `node-${nextFlowNodeId}`;
			nextFlowNodeId += 1;
			group.setAttribute('tabindex', '0');
		}
		group.innerHTML = type === 'ground'
			? node.shape
			: `${node.shape}<text class="node-title" x="${node.titleX}" y="${node.titleY}" text-anchor="middle">${node.title}</text>`;
		if (type === 'ground')
			group.querySelector('.network-label').setAttribute('y', String(node.h - 8));
		return group;
	}

	function createNode(type, x, y) {
		const node = nodeDefinition(type);
		const group = createNodeElement(type);
		const position = clampNodePosition(group, x - node.w / 2, y - node.h / 2, node.w, node.h);
		group.setAttribute('transform', `translate(${position.x} ${position.y})`);
		snapshot();
		const { groundLayer, flowLayer } = diagramNodeLayers();
		(type === 'ground' ? groundLayer : flowLayer).append(group);
		raiseConnectionLayers();
		if (type === 'ground')
			createGroundResizeHandle(group);
		activeDocument.empty = false;
		setEmptyCanvas(false);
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

	function clampNodePosition(node, x, y, width, height) {
		const bounds = width && height ? { x: 0, y: 0, width, height } : node.getBBox();
		const minX = 16 - bounds.x;
		const minY = 12 - bounds.y;
		const maxX = 1064 - bounds.x - bounds.width;
		const maxY = 688 - bounds.y - bounds.height;
		return {
			x: Math.max(minX, Math.min(maxX, snap(x))),
			y: Math.max(minY, Math.min(maxY, snap(y))),
		};
	}

	function resizeGroundNode(node, width, height) {
		const box = node.querySelector('.network-box');
		box.setAttribute('width', String(width));
		box.setAttribute('height', String(height));
		node.dataset.width = String(width);
		node.dataset.height = String(height);
		node.querySelector('.network-label').setAttribute('y', String(height - 8));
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

	function parseWireVertices(wire) {
		const commands = wire.getAttribute('d').match(/[a-z][^a-z]*/gi) || [];
		const points = [];
		let current = { x: 0, y: 0 };
		for (const segment of commands) {
			const command = segment[0].toUpperCase();
			const values = segment.slice(1).trim().split(/[\s,]+/).filter(Boolean).map(Number);
			if (command === 'M' || command === 'L') {
				current = { x: values[0], y: values[1] };
			}
			else if (command === 'H') {
				current = { ...current, x: values[0] };
			}
			else if (command === 'V') {
				current = { ...current, y: values[0] };
			}
			else {
				continue;
			}
			const previous = points[points.length - 1];
			if (!previous || previous.x !== current.x || previous.y !== current.y)
				points.push(current);
		}
		return points;
	}

	function storeWireEndpoint(wire, endpoint, node, point) {
		if (!node)
			return;
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		const edge = point.edgeAxis ? point : pointOnNodeEdge(node, point);
		wire.dataset[`${endpoint}X`] = String(point.localX ?? point.x - (matrix?.e || 0));
		wire.dataset[`${endpoint}Y`] = String(point.localY ?? point.y - (matrix?.f || 0));
		wire.dataset[`${endpoint}Axis`] = edge.edgeAxis || '';
		wire.dataset[`${endpoint}Outward`] = String(edge.outward || 0);
	}

	function initializeConnectionWire(wire, startNode, startPoint, endNode, endPoint, waypoints, layer, direction) {
		wire.dataset.connectionId = `connection-${nextConnectionId}`;
		nextConnectionId += 1;
		wire.dataset.from = startNode.dataset.nodeId;
		wire.dataset.to = endNode.dataset.nodeId;
		wire.dataset.layer = layer;
		wire.dataset.direction = direction;
		wire.dataset.waypoints = JSON.stringify(waypoints);
		storeWireEndpoint(wire, 'from', startNode, startPoint);
		storeWireEndpoint(wire, 'to', endNode, endPoint);
	}

	function storedWireEndpoint(wire, endpoint, node) {
		const matrix = node.transform.baseVal.consolidate()?.matrix;
		const axis = wire.dataset[`${endpoint}Axis`];
		const outward = Number(wire.dataset[`${endpoint}Outward`]);
		let localX = Number(wire.dataset[`${endpoint}X`]);
		let localY = Number(wire.dataset[`${endpoint}Y`]);
		if (node.dataset.node === 'ground') {
			const bounds = node.querySelector('.network-box').getBBox();
			if (axis === 'vertical')
				localY = outward < 0 ? bounds.y : bounds.y + bounds.height;
			else if (axis === 'horizontal')
				localX = outward < 0 ? bounds.x : bounds.x + bounds.width;
			wire.dataset[`${endpoint}X`] = String(localX);
			wire.dataset[`${endpoint}Y`] = String(localY);
		}
		return {
			x: localX * (matrix?.a || 1) + localY * (matrix?.c || 0) + (matrix?.e || 0),
			y: localX * (matrix?.b || 0) + localY * (matrix?.d || 1) + (matrix?.f || 0),
			localX,
			localY,
			edgeAxis: axis,
			outward,
		};
	}

	function updateConnectedWires(node) {
		const nodeId = node.dataset.nodeId;
		diagram.querySelectorAll('.wire[data-connection-id]').forEach((wire) => {
			if (wire.dataset.from !== nodeId && wire.dataset.to !== nodeId)
				return;
			const fromNode = diagram.querySelector(`.flow-node[data-node-id="${wire.dataset.from}"]`);
			const toNode = diagram.querySelector(`.flow-node[data-node-id="${wire.dataset.to}"]`);
			if (!fromNode || !toNode)
				return;
			const start = storedWireEndpoint(wire, 'from', fromNode);
			const end = storedWireEndpoint(wire, 'to', toNode);
			const waypoints = JSON.parse(wire.dataset.waypoints || '[]');
			wire.setAttribute('d', connectionPathData(start, waypoints, end));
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
		const label = node.querySelector('.node-title, .network-label');
		if (label)
			label.textContent = updated;
		renderInspector();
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
		visibilityButton.innerHTML = visibilityIcon;
		const visibilityLabel = mutedOtherLayer ? '显示非选中图层' : '隐藏非选中图层';
		visibilityButton.classList.toggle('active', !mutedOtherLayer);
		visibilityButton.setAttribute('aria-label', visibilityLabel);
		visibilityButton.setAttribute('aria-pressed', String(!mutedOtherLayer));
		visibilityButton.title = visibilityLabel;
		raiseConnectionLayers();
	}

	function syncDocumentState() {
		activeDocument.empty = diagram.querySelectorAll('.flow-node:not(.placement-preview), .canvas-user-text').length === 0;
		setEmptyCanvas(activeDocument.empty);
		updateSelection(null);
		saveScene();
		applyLayer();
	}

	function undo() {
		if (connectionDraft)
			cancelConnection(true);
		if (!history.length) {
			notify('没有可撤销的操作');
			return;
		}
		redoHistory.push(diagram.innerHTML);
		replaceScene(history.pop());
		syncDocumentState();
		pbMarkDirty();
		notify('已撤销');
	}

	function redo() {
		if (connectionDraft)
			cancelConnection(true);
		if (!redoHistory.length) {
			notify('没有可重做的操作');
			return;
		}
		history.push(diagram.innerHTML);
		replaceScene(redoHistory.pop());
		syncDocumentState();
		pbMarkDirty();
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
	document.querySelector('#connect-one-way').addEventListener('click', () => setConnectionMode('one-way'));
	document.querySelector('#connect-two-way').addEventListener('click', () => setConnectionMode('two-way'));

	diagram.addEventListener('click', (event) => {
		const node = event.target.closest('.flow-node');
		const wire = event.target.closest('.wire:not(.connection-preview)');
		if (placementType)
			return;
		if (activeTool === 'select' && !node) {
			if (wire) {
				updateConnectionSelection(wire);
				notify('已选中连线，可在右侧调整属性');
				return;
			}
			updateSelection(null);
			return;
		}
		if (!node)
			return;
		if (activeTool === 'connect') {
			const point = toSvgPoint(event);
			if (!connectionDraft) {
				startConnection(node, point);
			}
			else {
				finishConnection(node, point);
			}
		}
		else if (activeTool === 'select') {
			updateSelection(node);
			notify(`已选中「${node.dataset.title || '流程节点'}」`);
		}
	});

	diagram.addEventListener('click', (event) => {
		if ((event.target.closest('.flow-node') && !placementType) || (!placementType && activeTool !== 'text' && activeTool !== 'connect')) {
			return;
		}
		const point = toSvgPoint(event);
		if (placementType) {
			createNode(placementType, point.x, point.y);
		}
		else if (activeTool === 'connect' && connectionDraft) {
			const waypoint = { x: snap(point.x, 7.5), y: snap(point.y, 7.5) };
			connectionDraft.waypoints.push(waypoint);
			updateConnectionPreview(waypoint);
		}
		else if (activeTool === 'text') {
			createText(point.x, point.y);
		}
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
		const point = toSvgPoint(event);
		if (placementPreview)
			updatePlacementPreview(point);
		if (connectionDraft) {
			const targetNode = event.target.closest('.flow-node');
			const endpoint = targetNode
				? pointOnNodeEdge(targetNode, point)
				: { x: snap(point.x, 7.5), y: snap(point.y, 7.5) };
			if (targetNode)
				showConnectionAnchor(endpoint);
			else
				hideConnectionAnchor();
			updateConnectionPreview(endpoint);
		}
		else if (activeTool === 'connect') {
			const targetNode = event.target.closest('.flow-node');
			if (targetNode)
				showConnectionAnchor(pointOnNodeEdge(targetNode, point));
			else
				hideConnectionAnchor();
		}
		if (resizeTarget && resizeOrigin) {
			const matrix = resizeTarget.transform.baseVal.consolidate()?.matrix;
			const maxWidth = 1064 - (matrix?.e || 0);
			const maxHeight = 688 - (matrix?.f || 0);
			const width = Math.max(165, Math.min(maxWidth, snap(resizeOrigin.width + point.x - resizeOrigin.pointerX)));
			const height = Math.max(90, Math.min(maxHeight, snap(resizeOrigin.height + point.y - resizeOrigin.pointerY)));
			if (width !== resizeOrigin.width || height !== resizeOrigin.height) {
				if (!resizeOrigin.moved) {
					snapshot();
					resizeOrigin.moved = true;
				}
				resizeGroundNode(resizeTarget, width, height);
				updateConnectedWires(resizeTarget);
			}
			return;
		}
		if (!dragTarget || !dragOrigin)
			return;
		const dx = point.x - dragOrigin.pointerX;
		const dy = point.y - dragOrigin.pointerY;
		if (!dragOrigin.moved && Math.abs(dx) + Math.abs(dy) > 3) {
			dragOrigin.moved = true;
			snapshot();
		}
		if (dragOrigin.moved) {
			const position = clampNodePosition(dragTarget, dragOrigin.x + dx, dragOrigin.y + dy);
			dragTarget.setAttribute('transform', `translate(${position.x} ${position.y})`);
			if (dragTarget.dataset.node === 'ground')
				syncGroundResizeHandle(dragTarget);
			updateConnectedWires(dragTarget);
		}
	});
	diagram.addEventListener('pointerleave', () => {
		hideConnectionAnchor();
		if (placementPreview)
			placementPreview.style.visibility = 'hidden';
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
			const wasDrawingConnection = Boolean(connectionDraft);
			setTool('select');
			document.querySelector('#modal').hidden = true;
			if (!wasDrawingConnection)
				notify('已切换到选择工具');
		}
		else if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === '`' || event.code === 'Backquote')) {
			event.preventDefault();
			toggleConnectionDirection();
		}
		else if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && '123qwertsd'.includes(event.key.toLowerCase())) {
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
				case 's':
					activeLayer = 'power';
					applyLayer();
					break;
				case 'd':
					activeLayer = 'signal';
					applyLayer();
					break;
			}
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
			const selectedConnection = selectedConnectionId
				? diagram.querySelector(`.wire[data-connection-id="${selectedConnectionId}"]`)
				: null;
			const selected = diagram.querySelector('.flow-node.selected');
			if (selectedConnection && !event.target.closest('input, textarea, select')) {
				event.preventDefault();
				deleteConnection(selectedConnection);
			}
			else if (selected && !event.target.closest('input, textarea, select')) {
				event.preventDefault();
				deleteNode(selected);
			}
		}
	});

	document.querySelector('#undo').addEventListener('click', undo);
	document.querySelector('#redo').addEventListener('click', redo);
	document.querySelector('#scroll-left').addEventListener('click', () => tabsElement.scrollBy({ left: -(tabsElement.querySelector('.tab')?.offsetWidth || 134), behavior: 'smooth' }));
	document.querySelector('#scroll-right').addEventListener('click', () => tabsElement.scrollBy({ left: tabsElement.querySelector('.tab')?.offsetWidth || 134, behavior: 'smooth' }));
	document.querySelector('#toggle-ai').addEventListener('click', () => {
		hideContextMenu();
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
	document.querySelector('#about-button')?.addEventListener('click', () => {
		pbRequest('about').catch((error) => notify(`关于信息打开失败：${error.message}`));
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
	document.querySelector('#inspector-back').addEventListener('click', () => {
		const selected = selectedNodeId
			? diagram.querySelector(`.flow-node[data-node-id="${selectedNodeId}"]`)
			: null;
		updateSelection(selected, false);
	});
	document.querySelector('.edit-name').addEventListener('click', () => {
		const node = diagram.querySelector('.flow-node.selected');
		if (node)
			renameNode(node);
		else
			notify('请先选择一个节点');
	});
	document.querySelector('#connection-back').addEventListener('click', () => updateConnectionSelection(null));
	connectionLayerField.addEventListener('change', () => updateConnectionProperty('layer', connectionLayerField.value));
	connectionDirectionField.addEventListener('change', () => updateConnectionProperty('direction', connectionDirectionField.value));
	document.querySelector('#delete-connection').addEventListener('click', () => {
		const selected = selectedConnectionId
			? diagram.querySelector(`.wire[data-connection-id="${selectedConnectionId}"]`)
			: null;
		deleteConnection(selected);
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
	updateSelection(null);
	applyLayer();

	/* ================= EDA 联动：电源树 ↔ 原理图 ================= */

	const PB_SETTINGS_KEY = 'powerBudget.editorSettings';
	const pbSearchInput = document.querySelector('#eda-search-input');
	const pbResults = document.querySelector('#eda-results');
	const pbEdaBody = document.querySelector('#eda-view-body');
	const pbPending = new Map();
	const pbLogs = [];
	let pbSeq = 0;
	let pbSelectedId = null;
	let pbContext = null;
	let pbBusy = false;
	let pbRevision = 0;
	let pbPendingGraph = null;
	let pbEdaView = 'log';
	let pbLastReportedRect = '';
	let pbProjectBound = false;
	let pbAutoBind = false;
	let pbStartupLoaded = false;
	let contextTabDocument = null;

	function pbHostApi() {
		try {
			return window.parent && window.parent !== window ? window.parent.powerBudgetHost : null;
		}
		catch {
			return null;
		}
	}

	function pbRequest(method, params = {}) {
		const host = pbHostApi();
		if (host && typeof host.invoke === 'function')
			return host.invoke(method, params);
		return new Promise((resolve, reject) => {
			const id = `pb-${++pbSeq}`;
			const timer = window.setTimeout(() => {
				pbPending.delete(id);
				reject(new Error('EDA 桥接无响应：请从嘉立创 EDA 菜单打开本编辑器'));
			}, 20000);
			pbPending.set(id, { resolve, reject, timer });
			window.parent.postMessage({ __powerBudget: 1, kind: 'request', id, method, params }, '*');
		});
	}

	window.addEventListener('message', (event) => {
		const data = event.data;
		if (!data || data.__powerBudget !== 1 || data.kind !== 'response')
			return;
		const pending = pbPending.get(data.id);
		if (!pending)
			return;
		window.clearTimeout(pending.timer);
		pbPending.delete(data.id);
		if (data.ok)
			pending.resolve(data.value);
		else
			pending.reject(new Error(data.error || 'EDA 调用失败'));
	});

	function pbLog(message) {
		pbLogs.push({ time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), message });
		if (pbLogs.length > 300)
			pbLogs.shift();
		if (inspectorMode === 'eda' && pbEdaView === 'log')
			pbRenderEdaView();
	}

	function pbEscape(value) {
		return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	}

	function pbSettings() {
		const defaults = { autoLoad: true, defaultGnd: 'GND' };
		try {
			const stored = JSON.parse(window.localStorage.getItem(PB_SETTINGS_KEY) || '{}');
			return { ...defaults, ...(stored && typeof stored === 'object' ? stored : {}) };
		}
		catch {
			return defaults;
		}
	}

	function pbSaveSettings(patch) {
		const next = { ...pbSettings(), ...patch };
		try {
			window.localStorage.setItem(PB_SETTINGS_KEY, JSON.stringify(next));
		}
		catch {
			// 本地存储不可用时仅当前会话生效
		}
		return next;
	}

	/* ---------- 场景读写 ---------- */

	function pbNode(id) {
		return id ? diagram.querySelector(`.flow-node[data-node-id="${id}"]`) : null;
	}

	function pbBindingOf(node) {
		if (!node)
			return {};
		try {
			const parsed = JSON.parse(node.dataset.binding || '{}');
			return parsed && typeof parsed === 'object' ? parsed : {};
		}
		catch {
			return {};
		}
	}

	function pbSetBinding(node, binding) {
		if (!node)
			return;
		node.dataset.binding = JSON.stringify(binding || {});
		saveScene();
		pbMarkDirty();
	}

	function pbNodeSvg(node) {
		const clone = node.cloneNode(true);
		clone.querySelectorAll('.network-resize-control, .network-resize-handle').forEach(element => element.remove());
		return clone.innerHTML;
	}

	function pbSanitizeNodeSvg(svg) {
		const holder = document.createElementNS('http://www.w3.org/2000/svg', 'g');
		holder.innerHTML = String(svg || '');
		holder.querySelectorAll('script, foreignObject').forEach(element => element.remove());
		holder.querySelectorAll('*').forEach((element) => {
			for (const attribute of [...element.attributes]) {
				if (/^on/i.test(attribute.name))
					element.removeAttribute(attribute.name);
				else if (/(^|:)href$/i.test(attribute.name) && /^\s*javascript:/i.test(attribute.value))
					element.removeAttribute(attribute.name);
			}
		});
		return holder.innerHTML;
	}

	function pbWireGeometry(wire) {
		const number = value => (Number.isFinite(Number(value)) ? Number(value) : undefined);
		let waypoints = [];
		try {
			waypoints = JSON.parse(wire.dataset.waypoints || '[]');
		}
		catch {
			waypoints = [];
		}
		const fromNode = diagram.querySelector(`.flow-node[data-node-id="${wire.dataset.from}"]`);
		const toNode = diagram.querySelector(`.flow-node[data-node-id="${wire.dataset.to}"]`);
		const fromMatrix = fromNode?.transform.baseVal.consolidate()?.matrix;
		const toMatrix = toNode?.transform.baseVal.consolidate()?.matrix;
		const fromLocal = { x: number(wire.dataset.fromX), y: number(wire.dataset.fromY) };
		const toLocal = { x: number(wire.dataset.toX), y: number(wire.dataset.toY) };
		const hasLocal = value => Number.isFinite(value.x) && Number.isFinite(value.y);
		return {
			d: wire.getAttribute('d') || undefined,
			from: hasLocal(fromLocal) ? { x: fromLocal.x + (fromMatrix?.e || 0), y: fromLocal.y + (fromMatrix?.f || 0) } : undefined,
			to: hasLocal(toLocal) ? { x: toLocal.x + (toMatrix?.e || 0), y: toLocal.y + (toMatrix?.f || 0) } : undefined,
			fromLocal: hasLocal(fromLocal) ? fromLocal : undefined,
			toLocal: hasLocal(toLocal) ? toLocal : undefined,
			fromAxis: wire.dataset.fromAxis || undefined,
			toAxis: wire.dataset.toAxis || undefined,
			fromOutward: number(wire.dataset.fromOutward),
			toOutward: number(wire.dataset.toOutward),
			waypoints: Array.isArray(waypoints) ? waypoints : [],
		};
	}

	function pbPathFromPoints(points) {
		const [start, ...rest] = points;
		let d = `M ${start.x} ${start.y}`;
		let current = start;
		for (const point of rest) {
			if (Math.abs(point.x - current.x) < 0.01)
				d += ` V ${point.y}`;
			else if (Math.abs(point.y - current.y) < 0.01)
				d += ` H ${point.x}`;
			else
				d += ` H ${point.x} V ${point.y}`;
			current = point;
		}
		return d;
	}

	function pbGraph() {
		const nodes = [...diagram.querySelectorAll('.flow-node:not(.placement-preview)')].map((node) => {
			const matrix = node.transform.baseVal.consolidate()?.matrix;
			return {
				id: node.dataset.nodeId,
				role: node.dataset.node,
				title: (node.querySelector('.node-title, .network-label')?.textContent || node.dataset.title || '').trim(),
				x: Math.round(matrix?.e || 0),
				y: Math.round(matrix?.f || 0),
				width: Number(node.dataset.width) || undefined,
				height: Number(node.dataset.height) || undefined,
				status: node.dataset.status || 'pending',
				binding: pbBindingOf(node),
				svg: pbNodeSvg(node),
			};
		});
		const edges = [...diagram.querySelectorAll('.wire[data-connection-id]')].map(wire => ({
			id: wire.dataset.connectionId,
			from: wire.dataset.from,
			to: wire.dataset.to,
			layer: wire.dataset.layer === 'signal' ? 'signal' : 'power',
			direction: wire.dataset.direction || 'one-way',
			geometry: pbWireGeometry(wire),
		})).filter(edge => edge.from && edge.to);
		return {
			nodes,
			edges,
			meta: {
				documentTitle: activeDocument.title,
				projectId: pbContext?.projectId,
				schematicName: pbContext?.schematicName,
				pageName: pbContext?.pageName,
			},
		};
	}

	function pbWirePath(fromNode, toNode) {
		const a = nodeBounds(fromNode);
		const b = nodeBounds(toNode);
		const start = { x: a.x + a.width, y: a.cy };
		const end = { x: b.x, y: b.cy };
		const midX = Math.round((start.x + end.x) / 2);
		return { start, end, d: `M ${start.x} ${start.y} H ${midX} V ${end.y} H ${end.x}` };
	}

	function pbApplyGraph(graph, documentInfo) {
		if (!graph || !Array.isArray(graph.nodes))
			return;
		snapshot();
		diagram.querySelectorAll('.flow-node:not(.placement-preview)').forEach(node => node.remove());
		diagram.querySelectorAll('.wire').forEach(wire => wire.remove());
		diagram.querySelectorAll('.resize-handles > *').forEach(handle => handle.remove());

		const caption = diagram.querySelector('.canvas-caption');
		let powerLayer = diagram.querySelector('.connections.power-layer');
		let signalLayer = diagram.querySelector('.connections.signal-layer');
		if (!powerLayer) {
			powerLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			powerLayer.setAttribute('class', 'connections power-layer');
			diagram.insertBefore(powerLayer, caption || null);
		}
		if (!signalLayer) {
			signalLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			signalLayer.setAttribute('class', 'connections signal-layer');
			diagram.insertBefore(signalLayer, caption || null);
		}
		raiseConnectionLayers();
		const { groundLayer, flowLayer } = diagramNodeLayers();
		const built = new Map();
		for (const node of graph.nodes) {
			const definition = nodeDefinition(node.role);
			const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
			group.setAttribute('class', `flow-node ${definition.cls}`);
			group.dataset.node = node.role;
			group.dataset.nodeId = node.id;
			group.dataset.title = node.title || definition.title;
			group.dataset.status = node.status || 'pending';
			group.dataset.width = String(node.width || definition.w);
			group.dataset.height = String(node.height || definition.h);
			group.dataset.binding = JSON.stringify(node.binding || {});
			group.setAttribute('tabindex', '0');
			group.setAttribute('transform', `translate(${node.x} ${node.y})`);

			const restoredSvg = node.svg ? pbSanitizeNodeSvg(node.svg) : '';
			group.innerHTML = restoredSvg || definition.shape;

			if (node.role === 'ground') {
				const box = group.querySelector('.network-box');
				box.setAttribute('width', String(node.width || definition.w));
				box.setAttribute('height', String(node.height || definition.h));
				const label = group.querySelector('.network-label');
				label.textContent = node.title || '地网络';
				label.setAttribute('y', String((node.height || definition.h) - 8));
				createGroundResizeHandle(group);
			}
			else {
				if (!group.querySelector('.node-title')) {
					const title = document.createElementNS('http://www.w3.org/2000/svg', 'text');
					title.setAttribute('class', 'node-title');
					title.setAttribute('x', String(definition.titleX));
					title.setAttribute('y', String(definition.titleY));
					title.setAttribute('text-anchor', 'middle');
					title.textContent = node.title || definition.title;
					group.append(title);
				}

				const bindingText = [node.binding?.designator, node.binding?.name].filter(Boolean).join(' · ');
				if (bindingText && !group.querySelector('.node-meta')) {
					const meta = document.createElementNS('http://www.w3.org/2000/svg', 'text');
					meta.setAttribute('class', 'node-meta');
					meta.setAttribute('x', String(definition.titleX));
					meta.setAttribute('y', String(definition.titleY + 17));
					meta.setAttribute('text-anchor', 'middle');
					meta.textContent = bindingText;
					group.append(meta);
				}
			}

			(node.role === 'ground' ? groundLayer : flowLayer).append(group);
			built.set(node.id, group);
			nextFlowNodeId = Math.max(nextFlowNodeId, Number(String(node.id).replace(/\D/g, '')) + 1 || nextFlowNodeId);
		}

		for (const edge of graph.edges || []) {
			const fromNode = built.get(edge.from);
			const toNode = built.get(edge.to);
			if (!fromNode || !toNode)
				continue;
			const layer = edge.layer === 'signal' ? 'signal' : 'power';
			const geometry = edge.geometry || {};
			const route = pbWirePath(fromNode, toNode);
			const fromMatrix = fromNode.transform.baseVal.consolidate()?.matrix;
			const toMatrix = toNode.transform.baseVal.consolidate()?.matrix;
			const start = geometry.from
				|| (geometry.fromLocal ? { x: geometry.fromLocal.x + (fromMatrix?.e || 0), y: geometry.fromLocal.y + (fromMatrix?.f || 0) } : route.start);
			const end = geometry.to
				|| (geometry.toLocal ? { x: geometry.toLocal.x + (toMatrix?.e || 0), y: geometry.toLocal.y + (toMatrix?.f || 0) } : route.end);
			const waypoints = Array.isArray(geometry.waypoints) ? geometry.waypoints : [];
			const wire = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			wire.setAttribute('class', `wire${layer === 'signal' ? ' signal-wire' : ''}`);
			wire.setAttribute('d', geometry.d || pbPathFromPoints([start, ...waypoints, end]));
			initializeConnectionWire(wire, fromNode, start, toNode, end, waypoints, layer, edge.direction || 'one-way');
			if (geometry.fromLocal) {
				wire.dataset.fromX = String(geometry.fromLocal.x);
				wire.dataset.fromY = String(geometry.fromLocal.y);
				wire.dataset.fromAxis = geometry.fromAxis || wire.dataset.fromAxis || '';
				if (geometry.fromOutward !== undefined)
					wire.dataset.fromOutward = String(geometry.fromOutward);
			}
			if (geometry.toLocal) {
				wire.dataset.toX = String(geometry.toLocal.x);
				wire.dataset.toY = String(geometry.toLocal.y);
				wire.dataset.toAxis = geometry.toAxis || wire.dataset.toAxis || '';
				if (geometry.toOutward !== undefined)
					wire.dataset.toOutward = String(geometry.toOutward);
			}
			if (edge.id)
				wire.dataset.connectionId = edge.id;
			setConnectionMarkers(wire);
			(layer === 'signal' ? signalLayer : powerLayer).append(wire);
		}

		if (documentInfo) {
			const viewBox = documentInfo.viewBox;
			if (viewBox && [viewBox.x, viewBox.y, viewBox.width, viewBox.height].every(value => Number.isFinite(Number(value))))
				setViewBox({ x: Number(viewBox.x), y: Number(viewBox.y), width: Number(viewBox.width), height: Number(viewBox.height) });
			const gridSetting = document.querySelector('#grid-setting');
			if (gridSetting && typeof documentInfo.grid === 'boolean') {
				gridSetting.checked = documentInfo.grid;
				app.classList.toggle('no-grid', !gridSetting.checked);
			}
			const snapSetting = document.querySelector('#snap-setting');
			if (snapSetting && typeof documentInfo.snap === 'boolean')
				snapSetting.checked = documentInfo.snap;
			if (documentInfo.activeLayer === 'power' || documentInfo.activeLayer === 'signal')
				activeLayer = documentInfo.activeLayer;
			if (documentInfo.title) {
				activeDocument.title = documentInfo.title;
				renderTabs();
			}
		}

		activeDocument.empty = graph.nodes.length === 0;
		setEmptyCanvas(activeDocument.empty);
		saveScene();
		resetHistory();
		updateSelection(null);
		applyLayer();
	}

	/* ---------- 节点属性面板 ---------- */

	function pbRenderBindingFields() {
		const node = pbNode(pbSelectedId);
		const binding = pbBindingOf(node);
		const designator = document.querySelector('#pb-designator');
		const device = document.querySelector('#pb-device');
		const vin = document.querySelector('#pb-vin');
		const vout = document.querySelector('#pb-vout');
		const gnd = document.querySelector('#pb-gnd');
		if (!designator)
			return;
		designator.value = binding.designator || '';
		device.value = binding.name || '';
		vin.value = binding.vin || '';
		vout.value = binding.vout || '';
		gnd.value = binding.gndNet || '';
		const info = document.querySelector('#pb-circuit-info');
		if (!info)
			return;
		const circuit = binding.circuit;
		if (circuit && circuit.count) {
			info.textContent = `已关联：${pbCircuitSummary(circuit)} · ${circuit.schematicName || ''}/${circuit.pageName || ''}`;
		}
		else {
			info.textContent = '未关联：在原理图里选中一段电路或矩形框后点「读取 EDA 当前选区」';
		}
		pbRenderCircuitPreview(circuit);
	}

	function pbCircuitSummary(circuit) {
		if (!circuit)
			return '';
		const parts = [];
		if (circuit.frames?.length)
			parts.push(`矩形框 ${circuit.frames.length} 个`);
		if (circuit.designators?.length)
			parts.push(circuit.designators.join('、'));
		return parts.join(' · ') || `${circuit.count || 0} 个图元`;
	}

	let pbPreviewKey = '';

	async function pbRenderCircuitPreview(circuit) {
		const image = document.querySelector('#pb-circuit-preview');
		if (!image)
			return;
		if (!circuit?.bbox) {
			image.hidden = true;
			image.removeAttribute('src');
			pbPreviewKey = '';
			return;
		}
		const key = `${circuit.schematicName || ''}|${circuit.pageName || ''}|${JSON.stringify(circuit.bbox)}`;
		if (key === pbPreviewKey && image.getAttribute('src'))
			return;
		pbPreviewKey = key;
		try {
			const dataUrl = await pbRequest('renderCircuitPreview', {
				bbox: circuit.bbox,
				schematicName: circuit.schematicName,
				pageName: circuit.pageName,
			});
			if (dataUrl && pbPreviewKey === key) {
				image.src = dataUrl;
				image.hidden = false;
			}
		}
		catch {
			image.hidden = true;
		}
	}

	function pbUpdateBindingField(key, input) {
		input?.addEventListener('change', () => {
			const node = pbNode(pbSelectedId);
			if (!node)
				return;
			pbSetBinding(node, { ...pbBindingOf(node), [key]: input.value.trim() });
		});
	}

	/* ---------- 元件库检索 ---------- */

	function pbRenderResults(items) {
		if (!pbResults)
			return;
		pbResults.replaceChildren();
		if (!items || !items.length) {
			pbResults.innerHTML = '<span class="eda-hint">没有匹配的器件</span>';
			return;
		}
		for (const item of items) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'eda-result';
			const title = document.createElement('strong');
			title.textContent = item.name;
			const meta = document.createElement('span');
			meta.textContent = [item.supplierId, item.manufacturer].filter(Boolean).join(' · ') || item.footprintName || '';
			button.append(title, meta);
			button.addEventListener('click', () => {
				const node = pbNode(pbSelectedId);
				if (!node) {
					notify('先在画布上选择一个节点');
					return;
				}
				const binding = pbBindingOf(node);
				pbSetBinding(node, {
					...binding,
					libraryUuid: item.libraryUuid,
					name: item.name,
					symbolUuid: item.symbolUuid,
					symbolLibraryUuid: item.symbolLibraryUuid,
					designator: binding.designator || 'U?',
				});
				pbRenderBindingFields();
				pbLog(`节点已绑定器件：${item.name}`);
			});
			pbResults.append(button);
		}
	}

	async function pbSearch() {
		const keyword = (pbSearchInput?.value || '').trim();
		if (!keyword)
			return;
		if (pbResults)
			pbResults.innerHTML = '<span class="eda-hint">检索中…</span>';
		try {
			const items = await pbRequest('search', { keyword, limit: 20 });
			pbRenderResults(items);
		}
		catch (error) {
			if (pbResults)
				pbResults.innerHTML = `<span class="eda-hint">检索失败：${pbEscape(error.message)}</span>`;
		}
	}

	/* ---------- 关联电路 ---------- */

	async function pbCaptureCircuit() {
		const node = pbNode(pbSelectedId);
		if (!node) {
			notify('先在画布上选择一个节点');
			return;
		}
		try {
			const selection = await pbRequest('captureSelection');
			if (!selection || !selection.count) {
				notify('请先在原理图里选中一段电路');
				pbLog('读取选区为空：先在原理图框选，再回来绑定');
				return;
			}
			pbSetBinding(node, { ...pbBindingOf(node), circuit: selection });
			pbRenderBindingFields();
			pbLog(`已关联电路：${pbCircuitSummary(selection)}`);
		}
		catch (error) {
			pbLog(`读取选区失败：${error.message}`);
		}
	}

	async function pbFocusCircuit() {
		const node = pbNode(pbSelectedId);
		const circuit = node && pbBindingOf(node).circuit;
		if (!circuit?.primitiveIds?.length) {
			notify('该节点还没有关联电路');
			return;
		}
		try {
			await pbRequest('focusCircuit', {
				primitiveIds: circuit.primitiveIds,
				bbox: circuit.bbox,
				schematicName: circuit.schematicName,
				pageName: circuit.pageName,
			});
			pbLog(`已定位到关联电路：${pbCircuitSummary(circuit)}`);
		}
		catch (error) {
			pbLog(`定位失败：${error.message}`);
		}
	}

	function pbClearCircuit() {
		const node = pbNode(pbSelectedId);
		if (!node)
			return;
		const binding = { ...pbBindingOf(node) };
		delete binding.circuit;
		pbSetBinding(node, binding);
		pbRenderBindingFields();
		pbLog('已解除节点与电路的关联');
	}

	let pbCollapsedNodeTitle = null;

	function pbCollapsedText() {
		const doc = activeDocument ? pbDocumentLabel(activeDocument) : '流程图';
		return pbCollapsedNodeTitle ? `${doc}：${pbCollapsedNodeTitle}` : doc;
	}

	function pbPrepareCollapsed(nodeTitle) {
		pbCollapsedNodeTitle = nodeTitle || null;
		const title = document.querySelector('.pb-collapsed-title');
		if (title)
			title.textContent = pbCollapsedText();
	}

	function pbCurrentRect() {
		try {
			const frame = window.frameElement;
			if (!frame)
				return null;
			const rect = frame.getBoundingClientRect();
			return {
				x: Math.round(rect.left),
				y: Math.round(rect.top),
				width: Math.round(rect.width),
				height: Math.round(rect.height),
			};
		}
		catch {
			return null;
		}
	}

	async function pbReportWindowRect() {
		const rect = pbCurrentRect();
		if (!rect)
			return;
		const collapsed = window.innerHeight < 320;
		const key = `${rect.x}|${rect.y}|${rect.width}|${rect.height}|${collapsed ? 1 : 0}`;
		if (key === pbLastReportedRect)
			return;
		pbLastReportedRect = key;
		try {
			await pbRequest('saveWindowRect', { rect, collapsed });
		}
		catch {
			// 忽略上报失败
		}
	}

	async function pbJumpToCircuit(circuit, nodeTitle = null) {
		try {
			pbPrepareCollapsed(nodeTitle);
			await pbRequest('collapseWindow', { width: window.innerWidth, height: window.innerHeight, rect: pbCurrentRect() });
			await pbRequest('focusCircuit', {
				primitiveIds: circuit.primitiveIds,
				bbox: circuit.bbox,
				schematicName: circuit.schematicName,
				pageName: circuit.pageName,
			});
		}
		catch (error) {
			notify(`跳转失败：${error.message}`);
		}
	}

	let pbPickCircuit = null;

	async function pbEnterPickCircuit(selection) {
		if (!selection?.count)
			return false;
		pbPickCircuit = selection;
		if (document.body.classList.contains('pb-collapsed')) {
			try {
				await pbRequest('restoreWindow', { rect: pbCurrentRect() });
				window.setTimeout(pbSyncCollapsedState, 150);
				window.setTimeout(pbSyncCollapsedState, 500);
			}
			catch {
				// 展开失败时仍保留待绑定状态，用户可手动点「展开」
			}
		}
		document.body.classList.add('pb-picking');
		notify('已捕获电路：选择目标流程图并点击节点完成绑定');
		pbLog(`待绑定电路：${pbCircuitSummary(selection)}；选择目标流程图并点击节点完成绑定`);
		if (inspectorMode !== 'tree') {
			inspectorMode = 'tree';
			renderInspector();
		}
		return true;
	}

	async function pbPollPendingBind() {
		if (pbPickCircuit)
			return;
		try {
			const pending = await pbRequest('takePendingBind');
			if (!pending?.count)
				return;
			await pbEnterPickCircuit(pending);
		}
		catch {
			// 轮询失败静默处理
		}
	}

	/* ---------- EDA 编辑器视图 ---------- */

	function pbOpenEdaView(view) {
		pbEdaView = view;
		inspectorMode = 'eda';
		renderInspector();
		pbRenderEdaView();
	}

	function pbCloseEdaView() {
		inspectorMode = 'tree';
		renderInspector();
	}

	function pbRenderEdaView() {
		if (!pbEdaBody)
			return;
		if (pbEdaView === 'log')
			pbRenderLogView();
		else if (pbEdaView === 'agent')
			pbRenderAgentView();
		else
			pbRenderSchematicView();
	}

	function pbRenderLogView() {
		const lines = pbLogs.map(item => `<div class="eda-log-line"><span>${pbEscape(item.time)}</span> ${pbEscape(item.message)}</div>`).join('');
		pbEdaBody.innerHTML = `
			<div class="eda-view-title">系统日志</div>
			<div class="eda-log" id="eda-log-view">${lines || '<span class="eda-hint">暂无日志</span>'}</div>
			<div class="eda-binding-actions">
				<button type="button" id="eda-log-clear">清空日志</button>
				<button type="button" id="eda-log-refresh">刷新</button>
			</div>`;
		const box = pbEdaBody.querySelector('#eda-log-view');
		if (box)
			box.scrollTop = box.scrollHeight;
		pbEdaBody.querySelector('#eda-log-clear')?.addEventListener('click', () => {
			pbLogs.length = 0;
			pbRenderLogView();
		});
		pbEdaBody.querySelector('#eda-log-refresh')?.addEventListener('click', pbRenderLogView);
	}

	function pbRenderAgentView() {
		const settings = pbSettings();
		pbEdaBody.innerHTML = `
			<div class="eda-view-title">Agent 生成流程图</div>
			<p class="eda-view-hint">Agent 通过 <code>powerBudgetApplyFlow</code> 写入流程图。编辑器每 5 秒检查修订号，空白画布会自动载入。</p>
			<label class="eda-check"><input type="checkbox" id="pb-auto-load" ${settings.autoLoad ? 'checked' : ''} /> 空白画布自动载入</label>
			<label class="form-field"><span>默认参考地</span><input id="pb-default-gnd" value="${pbEscape(settings.defaultGnd)}" /></label>
			<div class="eda-binding-actions">
				<button type="button" id="pb-load-flow">载入 Agent 流程图</button>
				<button type="button" id="pb-refresh-rev">刷新状态</button>
			</div>
			<div class="eda-view-meta" id="pb-agent-meta">当前修订：${pbRevision || 0}${pbPendingGraph ? ' · 有未载入的更新' : ''}</div>`;
		pbEdaBody.querySelector('#pb-auto-load')?.addEventListener('change', (event) => {
			pbSaveSettings({ autoLoad: event.target.checked });
			pbLog(`空白画布自动载入：${event.target.checked ? '开' : '关'}`);
		});
		pbEdaBody.querySelector('#pb-default-gnd')?.addEventListener('change', (event) => {
			pbSaveSettings({ defaultGnd: event.target.value.trim() || 'GND' });
			pbLog(`默认参考地：${event.target.value.trim() || 'GND'}`);
		});
		pbEdaBody.querySelector('#pb-load-flow')?.addEventListener('click', pbLoadAgentFlow);
		pbEdaBody.querySelector('#pb-refresh-rev')?.addEventListener('click', async () => {
			await pbRefreshContext();
			pbRenderEdaView();
		});
	}

	async function pbRenderSchematicView() {
		pbEdaBody.innerHTML = '<div class="eda-view-title">当前原理图</div><div class="eda-view-meta">读取中…</div>';
		try {
			const info = await pbRequest('status');
			pbContext = info.context;
			pbRevision = Number(info.revision) || 0;
			pbEdaBody.innerHTML = `
				<div class="eda-view-title">当前原理图</div>
				<dl class="eda-info-list">
					<dt>工程</dt><dd>${pbEscape(pbContext.projectName)}</dd>
					<dt>原理图</dt><dd>${pbEscape(pbContext.schematicName)}</dd>
					<dt>图页</dt><dd>${pbEscape(pbContext.pageName)}</dd>
					<dt>修订</dt><dd>${pbRevision}</dd>
				</dl>
				<div class="eda-binding-actions">
					<button type="button" id="pb-open-sch">打开原理图</button>
					<button type="button" id="pb-sync">从原理图同步</button>
					<button type="button" id="pb-generate">生成到原理图</button>
					<button type="button" id="pb-capture-here">读取当前选区</button>
				</div>
				<div class="eda-view-meta" id="pb-schematic-meta">在原理图选中一段电路后，可到节点属性里绑定。</div>`;
			pbEdaBody.querySelector('#pb-open-sch')?.addEventListener('click', async () => {
				try {
					await pbRequest('openSchematic');
					pbLog('已定位到原理图图页');
				}
				catch (error) {
					pbLog(`打开原理图失败：${error.message}`);
				}
			});
			pbEdaBody.querySelector('#pb-sync')?.addEventListener('click', pbSync);
			pbEdaBody.querySelector('#pb-generate')?.addEventListener('click', pbGenerate);
			pbEdaBody.querySelector('#pb-capture-here')?.addEventListener('click', async () => {
				try {
					const selection = await pbRequest('captureSelection');
					const meta = pbEdaBody.querySelector('#pb-schematic-meta');
					if (meta) {
						meta.textContent = selection?.count
							? `当前选区 ${selection.count} 个图元：${(selection.designators || []).join('、') || '无位号'}`
							: '当前没有选中任何图元';
					}
				}
				catch (error) {
					pbLog(`读取选区失败：${error.message}`);
				}
			});
		}
		catch (error) {
			pbEdaBody.innerHTML = `<div class="eda-view-title">当前原理图</div><div class="eda-view-meta">读取失败：${pbEscape(error.message)}</div>`;
		}
	}

	/* ---------- 连接与同步 ---------- */

	async function pbRefreshContext() {
		try {
			const info = await pbRequest('status');
			pbContext = info.context;
			pbRevision = Number(info.revision) || 0;
			pbLog(`已连接：${info.context.projectName} · ${info.context.schematicName}/${info.context.pageName}`);
			return true;
		}
		catch (error) {
			pbLog(`连接失败：${error.message}`);
			return false;
		}
	}

	async function pbRefreshRevision() {
		try {
			const payload = await pbRequest('load');
			pbRevision = Number(payload?.revision) || 0;
		}
		catch {
			// 读取失败时保持当前修订号
		}
	}

	async function pbLoadAgentFlow() {
		try {
			const payload = await pbRequest('load');
			if (!payload?.graph?.nodes?.length) {
				pbLog('没有可载入的流程图：让 Agent 先用 powerBudgetApplyFlow 写入');
				return;
			}
			pbApplyGraph(payload.graph);
			pbRevision = Number(payload.revision) || 0;
			pbPendingGraph = null;
			pbLog(`已载入 Agent 流程图（修订 ${pbRevision}）：${payload.graph.nodes.length} 个节点、${payload.graph.edges?.length || 0} 条连线`);
			if (inspectorMode === 'eda')
				pbRenderEdaView();
		}
		catch (error) {
			pbLog(`载入失败：${error.message}`);
		}
	}

	async function pbCheckUpdates(initial = false) {
		try {
			const payload = await pbRequest('load');
			const revision = Number(payload?.revision) || 0;
			const hasGraph = Boolean(payload?.graph?.nodes?.length);
			if (initial) {
				pbRevision = revision;
				const empty = !diagram.querySelectorAll('.flow-node:not(.placement-preview)').length;
				if (hasGraph && empty && pbSettings().autoLoad) {
					pbApplyGraph(payload.graph);
					pbLog(`已自动载入 Agent 流程图（修订 ${revision}）`);
				}
				return;
			}
			if (!hasGraph || revision === pbRevision)
				return;
			pbRevision = revision;
			const empty = !diagram.querySelectorAll('.flow-node:not(.placement-preview)').length;
			if (empty && pbSettings().autoLoad) {
				pbApplyGraph(payload.graph);
				pbLog(`已自动载入 Agent 流程图（修订 ${revision}）`);
			}
			else {
				pbPendingGraph = payload.graph;
				pbLog(`检测到 Agent 流程图更新（修订 ${revision}），到「EDA 编辑器 → Agent 生成流程图」载入`);
			}
			if (inspectorMode === 'eda')
				pbRenderEdaView();
		}
		catch {
			// 轮询失败静默处理
		}
	}

	async function pbSync() {
		if (pbBusy)
			return;
		pbBusy = true;
		pbLog('正在读取原理图…');
		try {
			const graph = await pbRequest('sync');
			pbApplyGraph(graph);
			pbLog(`同步完成：${graph.nodes.length} 个节点、${graph.edges.length} 条连线`);
			await pbRefreshRevision();
		}
		catch (error) {
			pbLog(`同步失败：${error.message}`);
		}
		finally {
			pbBusy = false;
		}
	}

	async function pbGenerate() {
		if (pbBusy)
			return;
		const graph = pbGraph();
		const settings = pbSettings();
		const bindable = graph.nodes.filter(node => node.binding?.name);
		if (!bindable.length) {
			pbLog('没有已绑定器件的节点：先在节点属性里检索并绑定器件');
			notify('请先为节点绑定器件');
			return;
		}
		for (const node of bindable) {
			if (!node.binding.gndNet)
				node.binding.gndNet = settings.defaultGnd || 'GND';
		}
		pbBusy = true;
		pbLog(`正在生成 ${bindable.length} 个器件…`);
		try {
			const result = await pbRequest('generate', { graph });
			for (const created of result.created || []) {
				const node = pbNode(created.nodeId);
				if (node)
					pbSetBinding(node, { ...pbBindingOf(node), designator: created.designator, primitiveId: created.primitiveId });
			}
			saveScene();
			pbRenderBindingFields();
			pbLog(`生成完成：新建 ${result.created.length} 个器件，跳过 ${result.skipped.length} 个节点`);
			for (const warning of result.warnings || [])
				pbLog(`提示：${warning}`);
			for (const skipped of result.skipped || [])
				pbLog(`跳过 ${skipped.nodeId}：${skipped.reason}`);
			await pbRefreshRevision();
		}
		catch (error) {
			pbLog(`生成失败：${error.message}`);
		}
		finally {
			pbBusy = false;
		}
	}

	/* ---------- 文件：导入 / 导出 ---------- */

	function pbBuildFlowPayload() {
		const graph = pbGraph();
		return {
			format: 'power-budget-flow',
			version: 2,
			exportedAt: new Date().toISOString(),
			project: pbContext
				? { projectId: pbContext.projectId, schematicName: pbContext.schematicName, pageName: pbContext.pageName }
				: undefined,
			document: {
				title: activeDocument.title,
				viewBox: { ...currentViewBox },
				activeLayer,
				grid: document.querySelector('#grid-setting')?.checked ?? true,
				snap: document.querySelector('#snap-setting')?.checked ?? true,
			},
			graph,
		};
	}

	function pbExportFlow() {
		const payload = pbBuildFlowPayload();
		const name = `${(activeDocument.title || 'power-budget').replace(/[\\/:*?"<>|\s]+/g, '-')}.powerbudget.json`;
		try {
			const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
			const url = URL.createObjectURL(blob);
			const link = document.createElement('a');
			link.href = url;
			link.download = name;
			document.body.append(link);
			link.click();
			link.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			pbLog(`已导出流程图工程：${name}`);
			notify('已导出流程图工程');
		}
		catch (error) {
			pbLog(`导出失败：${error.message}`);
		}
	}

	function pbImportFlow(file) {
		if (!file)
			return;
		const reader = new FileReader();
		reader.onload = async () => {
			try {
				const payload = JSON.parse(String(reader.result || '{}'));
				const graph = payload.graph ?? payload;
				if (!graph || !Array.isArray(graph.nodes))
					throw new Error('不是有效的流程图工程文件');
				const result = await pbRequest('applyFlow', { graph, mode: 'replace' });
				pbApplyGraph(graph, payload.document);
				// 导入的内容来自外部，不再指向原来的本地路径；绑定时由“另存为/工程副本”落盘
				activeDocument.filePath = null;
				activeDocument.imported = true;
				pbRevision = Number(result.revision) || 0;
				pbLog(`已导入流程图工程：${graph.nodes.length} 个节点、${(graph.edges || []).length} 条连线（含 ${(graph.edges || []).filter(edge => edge.geometry?.d).length} 条还原布线）`);
				notify('流程图工程已导入');
			}
			catch (error) {
				pbLog(`导入失败：${error.message}`);
				notify('导入失败，详见 EDA 编辑器日志');
			}
			finally {
				const input = document.querySelector('#file-import-input');
				if (input)
					input.value = '';
			}
		};
		reader.readAsText(file, 'utf-8');
	}

	/* ---------- 本地文件与工程绑定 ---------- */

	function pbFlowTitleFromPath(path) {
		const name = String(path || '').split(/[\\/]/).pop() || '';
		return name.replace(/\.powerbudget\.json$/i, '').replace(/\.json$/i, '') || '流程图';
	}

	function pbOpenFlowPayload(payload, path, fallbackTitle) {
		const graph = payload?.graph ?? payload;
		if (!graph || !Array.isArray(graph.nodes))
			throw new Error('不是有效的流程图工程文件');
		const title = payload?.document?.title || fallbackTitle || pbFlowTitleFromPath(path);
		let doc = null;
		const first = documents[0];
		const canReuse = documents.length === 1 && first.empty && !first.filePath;
		if (canReuse) {
			doc = first;
			activeDocument = doc;
			doc.title = title;
			doc.filePath = path || null;
			doc.scene = emptyScene();
			replaceScene(doc.scene);
			resetHistory();
			setEmptyCanvas(true);
		}
		else {
			doc = { id: nextDocumentId++, title, scene: emptyScene(), empty: true, filePath: path || null, dirty: false, imported: false };
			documents.push(doc);
			activateDocument(doc);
		}
		const info = { ...(payload?.document || {}), title };
		pbApplyGraph(graph, info);
		doc.empty = graph.nodes.length === 0;
		doc.filePath = path || null;
		doc.dirty = false;
		doc.imported = false;
		setEmptyCanvas(doc.empty);
		saveScene();
		renderTabs();
		return doc;
	}

	function pbOpenFlowRecord(record) {
		if (!record || record.error)
			throw new Error(record?.error || '读取失败');
		const payload = JSON.parse(record.content || '{}');
		if (!payload || typeof payload !== 'object')
			throw new Error('不是有效的流程图工程文件');
		if (record.title) {
			payload.document = payload.document || {};
			payload.document.title = record.title;
		}
		return pbOpenFlowPayload(payload, record.path, record.title);
	}

	async function pbOpenLocalFlows(kind) {
		try {
			const response = await pbRequest(kind === 'folder' ? 'openFlowFolder' : 'openLocalFlow');
			const files = Array.isArray(response) ? response : (response?.files || []);
			if (!files.length)
				return;
			let opened = 0;
			for (const file of files) {
				try {
					if (!file || file.error)
						throw new Error(file?.error || '读取失败');
					const payload = JSON.parse(file.content || '{}');
					const graph = payload.graph ?? payload;
					if (!graph || !Array.isArray(graph.nodes))
						throw new Error('不是有效的流程图工程文件');
					const existing = documents.find(doc => doc.filePath && doc.filePath === file.path);
					if (existing) {
						activateDocument(existing);
					}
					else {
						pbOpenFlowPayload(payload, file.path, file.title);
					}
					opened++;
					if (pbAutoBind) {
						const title = existing ? existing.title : activeDocument.title;
						try {
							const addResult = await pbRequest('startupAdd', { flowchart: { path: file.path, title } });
							if (addResult?.bound) {
								pbProjectBound = true;
								pbUpdateBindButton();
							}
						}
						catch {
							// 绑定更新失败不阻断打开
						}
					}
				}
				catch (error) {
					pbLog(`打开失败：${file?.path || ''} ${error.message}`);
				}
			}
			if (opened) {
				notify(`已打开 ${opened} 张本地流程图`);
				pbLog(`已打开 ${opened} 张本地流程图`);
			}
		}
		catch (error) {
			notify(`打开失败：${error.message}`);
			pbLog(`打开本地流程图失败：${error.message}`);
		}
	}

	async function pbSaveDocument(doc = activeDocument, saveAs = false) {
		if (!doc)
			return false;
		const previous = activeDocument;
		if (doc !== activeDocument)
			activateDocument(doc);
		else
			saveScene();
		const payload = pbBuildFlowPayload();
		let result;
		try {
			result = await pbRequest('saveFlowFile', {
				path: saveAs ? undefined : (doc.filePath || undefined),
				title: doc.title,
				content: JSON.stringify(payload, null, 2),
			});
		}
		catch (error) {
			pbLog(`保存失败：${error.message}`);
			if (doc !== activeDocument && documents.includes(previous))
				activateDocument(previous);
			return false;
		}
		if (!result?.ok) {
			if (!result?.cancelled) {
				notify(`保存失败：${result?.error || '未知错误'}`);
				pbLog(`保存失败：${result?.error || '未知错误'}`);
			}
			if (doc !== activeDocument && documents.includes(previous))
				activateDocument(previous);
			return false;
		}
		doc.filePath = result.path;
		pbClearDirty(doc);
		if (pbAutoBind) {
			try {
				const addResult = await pbRequest('startupAdd', { flowchart: { path: result.path, title: doc.title } });
				if (addResult?.bound) {
					pbProjectBound = true;
					pbUpdateBindButton();
				}
			}
			catch {
				// 绑定更新失败不阻断保存
			}
		}
		if (doc !== activeDocument && documents.includes(previous))
			activateDocument(previous);
		notify(`已保存：${result.path}`);
		pbLog(`已保存流程图：${result.path}`);
		return true;
	}

	function pbUpdateBindButton() {
		const button = document.querySelector('#pb-bind-toggle');
		if (!button)
			return;
		button.textContent = pbProjectBound ? '断联' : '联动';
		button.classList.toggle('active', pbProjectBound);
		button.title = pbProjectBound ? '当前工程已联动，点击断开' : '点击将当前打开的流程图联动到当前工程';
		button.setAttribute('aria-pressed', String(pbProjectBound));
	}

	async function pbBindProject() {
		const original = activeDocument;
		const flowcharts = [];
		const managedCopies = [];
		for (const doc of [...documents]) {
			let filePath = doc.filePath || '';
			if (!filePath) {
				if (doc.imported) {
					// 从别处导入的流程图：直接保存一份工程副本，不弹目录选择
					if (doc !== activeDocument)
						activateDocument(doc);
					else
						saveScene();
					const result = await pbRequest('saveImportedFlow', {
						title: doc.title,
						content: JSON.stringify(pbBuildFlowPayload()),
					});
					if (result?.ok && result.path) {
						doc.filePath = result.path;
						pbClearDirty(doc);
						managedCopies.push(result.path);
						pbLog(`已为导入的流程图保存工程副本：${result.path}`);
					}
					else {
						pbLog(`保存工程副本失败：${result?.error || '未知错误'}`);
						// 兜底：退回另存为
						const saved = await pbSaveDocument(doc, true);
						if (!saved)
							continue;
					}
					filePath = doc.filePath || '';
				}
				else {
					// 新流程图：显示另存为，保存后再绑定
					const saved = await pbSaveDocument(doc, true);
					if (!saved)
						continue;
					filePath = doc.filePath || '';
				}
			}
			if (filePath)
				flowcharts.push({ path: filePath, title: doc.title });
		}
		if (documents.includes(original) && activeDocument !== original)
			activateDocument(original);
		if (!flowcharts.length) {
			notify('没有可绑定的流程图');
			return;
		}
		try {
			const result = await pbRequest('startupBind', { flowcharts });
			if (result?.ok) {
				pbProjectBound = true;
				pbAutoBind = true;
				pbUpdateBindButton();
				const extra = managedCopies.length ? '（导入的流程图已自动保存工程副本）' : '';
				notify(`已绑定 ${flowcharts.length} 张流程图到当前工程${extra}`);
				pbLog(`已绑定 ${flowcharts.length} 张流程图到当前工程${extra}`);
			}
		}
		catch (error) {
			notify(`绑定失败：${error.message}`);
			pbLog(`绑定失败：${error.message}`);
		}
	}

	async function pbUnbindProject() {
		try {
			const result = await pbRequest('startupUnbind');
			if (result?.ok) {
				pbProjectBound = false;
				pbAutoBind = false;
				pbUpdateBindButton();
				notify('已解绑当前工程');
				pbLog('已解绑当前工程');
			}
		}
		catch (error) {
			notify(`解绑失败：${error.message}`);
			pbLog(`解绑失败：${error.message}`);
		}
	}

	async function pbStartupLoad() {
		if (pbStartupLoaded)
			return;
		pbStartupLoaded = true;
		try {
			const result = await pbRequest('startupLoad');
			pbProjectBound = !result?.error && Boolean(result?.bound);
			pbAutoBind = !result?.error && result?.autoBind !== false;
			pbUpdateBindButton();
			const files = result?.flowcharts || [];
			if (!files.length) {
				if (result?.bound)
					pbLog('当前工程已绑定，但没有可打开的流程图');
				return;
			}
			let opened = 0;
			for (const file of files) {
				try {
					pbOpenFlowRecord(file);
					opened++;
				}
				catch (error) {
					pbLog(`自动打开失败：${file?.path || ''} ${error.message}`);
				}
			}
			if (opened) {
				notify(`已自动打开 ${opened} 张流程图`);
				pbLog(`已自动打开 ${opened} 张绑定流程图`);
			}
		}
		catch (error) {
			pbLog(`读取工程绑定失败：${error.message}`);
		}
	}

	/* ---------- Tab 右键菜单 ---------- */

	function hideTabContextMenu() {
		const menu = document.querySelector('#tab-context-menu');
		if (menu)
			menu.hidden = true;
	}

	function openTabContextMenu(documentState, event) {
		event.preventDefault();
		event.stopPropagation();
		contextTabDocument = documentState;
		const menu = document.querySelector('#tab-context-menu');
		if (!menu)
			return;
		menu.hidden = false;
		const bounds = menu.getBoundingClientRect();
		menu.style.left = `${Math.min(event.clientX, window.innerWidth - bounds.width - 8)}px`;
		menu.style.top = `${Math.min(event.clientY, window.innerHeight - bounds.height - 8)}px`;
	}

	async function renameDocument(documentState) {
		if (!documentState)
			return;
		const updated = await requestText('重命名流程图', documentState.title);
		const title = (updated || '').trim();
		if (!title)
			return;
		documentState.title = title;
		pbMarkDirty(documentState);
		renderTabs();
		if (pbAutoBind && documentState.filePath) {
			try {
				const addResult = await pbRequest('startupAdd', { flowchart: { path: documentState.filePath, title } });
				if (addResult?.bound) {
					pbProjectBound = true;
					pbUpdateBindButton();
				}
			}
			catch {
				// 绑定标题更新失败不影响重命名
			}
		}
		notify(`已重命名为「${title}」`);
	}

	/* ---------- 导出 → 导入自检 ---------- */

	function pbRoundTripCheck() {
		const before = pbGraph();
		const beforeDoc = {
			title: activeDocument.title,
			viewBox: { ...currentViewBox },
			activeLayer,
			grid: document.querySelector('#grid-setting')?.checked ?? true,
			snap: document.querySelector('#snap-setting')?.checked ?? true,
		};
		const sceneBackup = serializedScene();
		const diffs = [];
		try {
			pbApplyGraph(JSON.parse(JSON.stringify(before)), beforeDoc);
			const after = pbGraph();
			if (before.nodes.length !== after.nodes.length)
				diffs.push(`节点数量 ${before.nodes.length} → ${after.nodes.length}`);
			for (const node of before.nodes) {
				const match = after.nodes.find(item => item.id === node.id);
				if (!match) {
					diffs.push(`缺少节点 ${node.id}`);
					continue;
				}
				if (match.x !== node.x || match.y !== node.y)
					diffs.push(`节点「${node.title}」位置 ${node.x},${node.y} → ${match.x},${match.y}`);
				if ((match.svg || '') !== (node.svg || ''))
					diffs.push(`节点「${node.title}」外观变化`);
				if (JSON.stringify(match.binding || {}) !== JSON.stringify(node.binding || {}))
					diffs.push(`节点「${node.title}」绑定信息变化`);
			}
			if (before.edges.length !== after.edges.length)
				diffs.push(`连线数量 ${before.edges.length} → ${after.edges.length}`);
			for (const edge of before.edges) {
				const match = after.edges.find(item => item.id === edge.id);
				if (!match) {
					diffs.push(`缺少连线 ${edge.id}`);
					continue;
				}
				if ((match.geometry?.d || '') !== (edge.geometry?.d || ''))
					diffs.push(`连线 ${edge.id} 路径变化`);
				if (match.direction !== edge.direction)
					diffs.push(`连线 ${edge.id} 方向变化`);
			}
			const children = [...diagram.children];
			const groundLayer = diagram.querySelector('.ground-layer');
			const flowLayer = diagram.querySelector('.flow-layer');
			const groundIndex = children.indexOf(groundLayer);
			const flowIndex = children.indexOf(flowLayer);
			if (groundIndex < 0 || flowIndex < 0 || groundIndex >= flowIndex)
				diffs.push('节点图层顺序异常（地网络应在普通节点之下）');
			const layerElements = [...diagram.querySelectorAll('.connections')];
			const activeLayerElement = layerElements.find(element => element.classList.contains(`${activeLayer}-layer`));
			if (!activeLayerElement)
				diffs.push('缺少当前连线图层');
			for (const element of layerElements) {
				const index = children.indexOf(element);
				if (element === activeLayerElement) {
					if (index < 0 || index <= flowIndex)
						diffs.push('当前层连线没有位于普通节点之上');
				}
				else if (groundIndex >= 0 && (index < 0 || index >= groundIndex)) {
					diffs.push('非当前层连线没有位于地网络之下');
				}
			}
		}
		catch (error) {
			diffs.push(`导入异常：${error.message}`);
		}
		finally {
			replaceScene(sceneBackup);
			activeDocument.title = beforeDoc.title;
			setViewBox(beforeDoc.viewBox);
			activeLayer = beforeDoc.activeLayer;
			const gridSetting = document.querySelector('#grid-setting');
			if (gridSetting) {
				gridSetting.checked = beforeDoc.grid;
				app.classList.toggle('no-grid', !gridSetting.checked);
			}
			const snapSetting = document.querySelector('#snap-setting');
			if (snapSetting)
				snapSetting.checked = beforeDoc.snap;
			renderTabs();
			resetHistory();
			updateSelection(null);
			applyLayer();
			saveScene();
		}
		if (diffs.length) {
			for (const diff of diffs.slice(0, 10))
				pbLog(`自检差异：${diff}`);
			pbLog(`导出 → 导入自检完成：${diffs.length} 处差异`);
			notify(`自检发现 ${diffs.length} 处差异`);
		}
		else {
			pbLog('导出 → 导入自检通过：节点、外观、绑定、连线与折点完全一致');
			notify('自检通过：导出/导入一致');
		}
		document.querySelector('#file-menu').hidden = true;
		return diffs;
	}

	/* ---------- 事件绑定 ---------- */

	pbUpdateBindingField('designator', document.querySelector('#pb-designator'));
	pbUpdateBindingField('vin', document.querySelector('#pb-vin'));
	pbUpdateBindingField('vout', document.querySelector('#pb-vout'));
	pbUpdateBindingField('gndNet', document.querySelector('#pb-gnd'));

	document.querySelector('#pb-capture-circuit')?.addEventListener('click', pbCaptureCircuit);
	document.querySelector('#pb-focus-circuit')?.addEventListener('click', pbFocusCircuit);
	document.querySelector('#pb-clear-circuit')?.addEventListener('click', pbClearCircuit);
	document.querySelector('#eda-search-button')?.addEventListener('click', pbSearch);
	pbSearchInput?.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			event.preventDefault();
			pbSearch();
		}
	});
	document.querySelector('#eda-back')?.addEventListener('click', pbCloseEdaView);
	document.querySelector('#eda-tree')?.addEventListener('click', (event) => {
		const button = event.target.closest('[data-eda-view]');
		if (button)
			pbOpenEdaView(button.dataset.edaView);
	});

	const treeCollapseButton = document.querySelector('#tree-collapse');
	treeCollapseButton?.addEventListener('click', () => {
		const tree = document.querySelector('#node-tree');
		const collapsed = !tree.classList.contains('collapsed');
		tree.classList.toggle('collapsed', collapsed);
		treeCollapseButton.textContent = collapsed ? '展开' : '收起';
	});

	const fileMenu = document.querySelector('#file-menu');
	const fileMenuButton = document.querySelector('#file-menu-button');
	fileMenuButton?.addEventListener('click', (event) => {
		event.stopPropagation();
		fileMenu.hidden = !fileMenu.hidden;
		fileMenuButton.setAttribute('aria-expanded', String(!fileMenu.hidden));
	});
	document.addEventListener('click', (event) => {
		if (fileMenu && !event.target.closest('#file-menu-button')) {
			fileMenu.hidden = true;
			fileMenuButton?.setAttribute('aria-expanded', 'false');
		}
	});
	document.querySelector('#file-export')?.addEventListener('click', () => {
		fileMenu.hidden = true;
		pbExportFlow();
	});
	document.querySelector('#file-import')?.addEventListener('click', () => {
		fileMenu.hidden = true;
		document.querySelector('#file-import-input')?.click();
	});
	document.querySelector('#file-import-input')?.addEventListener('change', event => pbImportFlow(event.target.files?.[0]));
	document.querySelector('#file-save')?.addEventListener('click', () => {
		fileMenu.hidden = true;
		pbSaveDocument(activeDocument, false);
	});
	document.querySelector('#file-save-as')?.addEventListener('click', () => {
		fileMenu.hidden = true;
		pbSaveDocument(activeDocument, true);
	});
	document.querySelector('#pb-bind-toggle')?.addEventListener('click', () => {
		if (pbProjectBound)
			pbUnbindProject();
		else
			pbBindProject();
	});
	document.querySelector('#tab-context-rename')?.addEventListener('click', () => {
		const doc = contextTabDocument;
		hideTabContextMenu();
		renameDocument(doc);
	});
	document.querySelector('#tab-context-close')?.addEventListener('click', () => {
		const doc = contextTabDocument;
		hideTabContextMenu();
		if (doc)
			closeDocument(doc);
	});
	document.addEventListener('click', (event) => {
		if (!event.target.closest('#tab-context-menu'))
			hideTabContextMenu();
	});
	document.addEventListener('contextmenu', (event) => {
		if (!event.target.closest('.tab'))
			hideTabContextMenu();
	});
	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape')
			hideTabContextMenu();
	});
	document.addEventListener('keydown', (event) => {
		if (event.repeat || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey)
			return;
		if (event.key.toLowerCase() !== 's' && event.code !== 'KeyS')
			return;
		event.preventDefault();
		event.stopPropagation();
		pbSaveDocument(activeDocument, false);
	}, true);
	document.querySelector('#pb-collapse')?.addEventListener('click', async () => {
		try {
			pbPrepareCollapsed(null);
			await pbRequest('collapseWindow', { width: window.innerWidth, height: window.innerHeight, rect: pbCurrentRect() });
			window.setTimeout(pbSyncCollapsedState, 150);
		}
		catch (error) {
			notify(`收起失败：${error.message}`);
		}
	});
	document.querySelector('#open-schematic')?.addEventListener('click', async () => {
		try {
			await pbRequest('openSchematic');
			notify('已定位到原理图图页');
		}
		catch (error) {
			notify(`定位失败：${error.message}`);
		}
	});

	window.addEventListener('pb:selection', (event) => {
		pbSelectedId = event.detail;
		pbRenderBindingFields();
		if (pbPickCircuit && pbSelectedId) {
			const node = pbNode(pbSelectedId);
			if (node) {
				pbSetBinding(node, { ...pbBindingOf(node), circuit: pbPickCircuit });
				const summary = pbCircuitSummary(pbPickCircuit);
				pbPickCircuit = null;
				document.body.classList.remove('pb-picking');
				pbRenderBindingFields();
				notify('电路已绑定到节点');
				pbLog(`已绑定电路到节点：${summary}`);
			}
		}
	});

	diagram.addEventListener('dblclick', (event) => {
		const node = event.target.closest?.('.flow-node:not(.placement-preview)');
		if (!node)
			return;
		const circuit = pbBindingOf(node).circuit;
		if (!circuit?.primitiveIds?.length)
			return;
		event.preventDefault();
		event.stopPropagation();
		const nodeTitle = (node.querySelector('.node-title, .network-label')?.textContent || node.dataset.title || '').trim();
		pbJumpToCircuit(circuit, nodeTitle);
	});

	window.setInterval(() => pbPollPendingBind(), 400);
	window.setInterval(() => pbReportWindowRect(), 500);
	window.addEventListener('resize', () => window.setTimeout(pbReportWindowRect, 60));
	window.setInterval(() => pbCheckUpdates(false), 5000);

	function pbSyncCollapsedState() {
		const collapsed = window.innerHeight < 320;
		document.body.classList.toggle('pb-collapsed', collapsed);
		if (collapsed) {
			const title = document.querySelector('.pb-collapsed-title');
			if (title)
				title.textContent = pbCollapsedText();
		}
	}
	window.addEventListener('resize', pbSyncCollapsedState);
	pbSyncCollapsedState();

	function pbSetCollapsedMessage(message) {
		const title = document.querySelector('.pb-collapsed-title');
		if (title)
			title.textContent = message;
	}

	document.querySelector('#pb-bind-selection')?.addEventListener('click', async () => {
		try {
			const selection = await pbRequest('captureSelection');
			if (!selection?.count)
				return;
			await pbEnterPickCircuit(selection);
		}
		catch {
			// 读取选区失败时不展开、不改变现有状态
		}
	});
	document.querySelector('#pb-expand')?.addEventListener('click', async () => {
		try {
			const restored = await pbRequest('restoreWindow', { rect: pbCurrentRect() });
			window.setTimeout(pbSyncCollapsedState, 150);
			window.setTimeout(pbSyncCollapsedState, 500);
			if (restored === false) {
				pbSetCollapsedMessage('展开失败：窗口未响应，请从菜单重开');
			}
			else {
				pbCollapsedNodeTitle = null;
			}
		}
		catch (error) {
			pbSetCollapsedMessage(`展开失败：${error.message}`);
		}
	});
	pbRenderBindingFields();
	pbUpdateBindButton();
	pbRequest('setWindowTitle', { title: '电源树驱动的硬件开发' }).catch(() => {});
	pbRefreshContext().then(async (connected) => {
		if (!connected)
			return;
		await pbStartupLoad();
		if (pbAutoBind)
			pbCheckUpdates(true);
	});

	window.powerBudgetDebug = {
		graph: pbGraph,
		apply: pbApplyGraph,
		roundTrip: pbRoundTripCheck,
	};

	// 无头自检：file://.../iframe/index.html?selftest=1 会跑一次导出→导入并把结果写进 DOM
	if (new URLSearchParams(window.location.search).has('selftest')) {
		window.setTimeout(() => {
			try {
				const results = {};
				for (const layer of ['power', 'signal']) {
					activeLayer = layer;
					applyLayer();
					results[layer] = pbRoundTripCheck();
				}
				activeLayer = 'power';
				applyLayer();
				const diffs = [...(results.power || []), ...(results.signal || [])];
				const report = document.createElement('pre');
				report.id = 'pb-selftest-report';
				report.textContent = JSON.stringify({ ok: diffs.length === 0, results }, null, 2);
				document.body.append(report);
				document.title = diffs.length ? `SELFTEST_FAIL_${diffs.length}` : 'SELFTEST_OK';
			}
			catch (error) {
				document.title = 'SELFTEST_ERROR';
				const report = document.createElement('pre');
				report.id = 'pb-selftest-report';
				report.textContent = String(error && error.stack ? error.stack : error);
				document.body.append(report);
			}
		}, 300);
	}
})();
