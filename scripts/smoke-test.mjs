/**
 * 电源预算 / 打包产物冒烟测试
 *
 * 在 Node 里用 mock 的 eda 对象加载 dist/index.js，验证：
 * - 扩展导出了哪些函数；
 * - 生成链路是否按「放器件 → 取引脚 → 引脚连线 → 端点放网络符号」执行；
 * - 状态查询与元件检索的返回结构。
 *
 * 运行：node scripts/smoke-test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const code = fs.readFileSync(path.join(root, 'dist/index.js'), 'utf8');
const iframeHtml = fs.readFileSync(path.join(root, 'iframe/index.html'), 'utf8');
const iframeEditor = fs.readFileSync(path.join(root, 'iframe/editor.js'), 'utf8');
const iframeCss = fs.readFileSync(path.join(root, 'iframe/editor.css'), 'utf8');
const aiSource = fs.readFileSync(path.join(root, 'src/flow/ai.ts'), 'utf8');
const aiSkillCompatSource = fs.readFileSync(path.join(root, 'src/flow/ai-skill-compat.ts'), 'utf8');
const mcpClientSource = fs.readFileSync(path.join(root, 'src/flow/mcp-client.ts'), 'utf8');
const externalApiSource = fs.readFileSync(path.join(root, 'src/flow/external-api.ts'), 'utf8');
const engineSource = fs.readFileSync(path.join(root, 'src/flow/engine.ts'), 'utf8');
const hostSource = fs.readFileSync(path.join(root, 'src/flow/host.ts'), 'utf8');
const agentPromptSource = fs.readFileSync(path.join(root, 'src/flow/agent-prompt.ts'), 'utf8');
const aiToolsSource = fs.readFileSync(path.join(root, 'src/flow/ai-tools.ts'), 'utf8');
const datasheetPanelSource = fs.readFileSync(path.join(root, 'iframe/datasheet-panel.js'), 'utf8');
const builtinSkillSources = [
	fs.readFileSync(path.join(root, 'Skill/schematic-read/SKILL.md'), 'utf8'),
	fs.readFileSync(path.join(root, 'Skill/schematic-generate/SKILL.md'), 'utf8'),
	fs.readFileSync(path.join(root, 'Skill/schematic-modify/SKILL.md'), 'utf8'),
];
const powerBudgetMcpSkillSource = fs.readFileSync(path.join(root, 'Skill/power-budget-mcp/SKILL.md'), 'utf8');
const markdownBundle = fs.readFileSync(path.join(root, 'iframe/markdown-it.min.js'), 'utf8');
const buildUtils = fs.readFileSync(path.join(root, 'build/utils.ts'), 'utf8');
const pdfSource = fs.readFileSync(path.join(root, 'src/flow/pdf.ts'), 'utf8');
const ignoreRules = fs.readFileSync(path.join(root, '.edaignore'), 'utf8');
const metaBytes = fs.readFileSync(path.join(root, 'extension.json'));
if (metaBytes[0] === 0xEF && metaBytes[1] === 0xBB && metaBytes[2] === 0xBF)
	throw new Error('extension.json 带 UTF-8 BOM，EDA 导入器会解析失败');
const calls = [];
const iframeCalls = [];
const failures = [];
const externalApiRegistrations = new Map();
// 模拟扩展更新后遗留的隐藏 iframe：close 之前 openIFrame 返回 true 但不会真正显示
let iframeExists = true;
const storage = new Map();
const openDocumentCalls = [];
const projectData = [
	{
		itemType: 'Board',
		name: 'Board1',
		schematic: { uuid: 'sch-1', name: 'Schematic1_1', parentBoardName: 'Board1', page: [{ uuid: 'page-1', name: 'P1' }] },
	},
	{
		itemType: 'Board',
		name: 'Board1_1',
		schematic: { uuid: 'sch-2', name: 'Schematic1_2', parentBoardName: 'Board1_1', page: [{ uuid: 'page-2', name: 'P1' }] },
	},
	{
		itemType: 'Schematic',
		name: 'Schematic1',
		uuid: 'sch-3',
		parentBoardName: '',
		page: [{ uuid: 'page-3', name: 'P1' }],
	},
];
const schematicRecords = projectData.flatMap(item => item.schematic ? [item.schematic] : item.itemType === 'Schematic' ? [item] : []);
const pageRecords = schematicRecords.flatMap(schematic => schematic.page.map(page => ({ ...page, schematicUuid: schematic.uuid, schematicName: schematic.name })));
let activeDocument = { documentType: 1, uuid: 'page-2', tabId: 'tab-2', parentProjectUuid: 'project-1' };

const eda = {
	dmt_Project: {
		getCurrentProjectInfo: async () => ({
			uuid: 'project-1',
			friendlyName: '冒烟测试工程',
			data: projectData,
		}),
	},
	dmt_EditorControl: {
		openDocument: async (pageUuid) => {
			openDocumentCalls.push(String(pageUuid));
			return `tab-${pageUuid}`;
		},
		waitForDocumentReady: async () => true,
		zoomToRegion: async () => true,
		zoomToSelectedPrimitives: async () => ({}),
	},
	dmt_SelectControl: {
		getCurrentDocumentInfo: async () => activeDocument,
	},
	dmt_Schematic: {
		getCurrentSchematicPageInfo: async () => {
			const page = pageRecords.find(item => item.uuid === activeDocument.uuid);
			return page
				? {
					uuid: page.uuid,
					name: page.name,
					parentSchematicUuid: page.schematicUuid,
					showTitleBlock: true,
					titleBlockData: { Width: { value: 1655 }, Height: { value: 1170 }, Size: { value: 'A3' } },
				}
				: undefined;
		},
		getCurrentSchematicInfo: async () => {
			const page = pageRecords.find(item => item.uuid === activeDocument.uuid);
			return page ? schematicRecords.find(item => item.uuid === page.schematicUuid) : undefined;
		},
	},
	lib_Device: {
		search: async () => [{
			name: 'AMS1117-3.3',
			uuid: 'dev-1',
			libraryUuid: 'lib-1',
			symbol: { uuid: 'sym-1', libraryUuid: 'lib-1', name: 'AMS1117-3.3' },
			supplierId: 'C2891839',
			manufacturer: 'YONGYUTAI',
			description: '3.3V 1A',
			footprint: { name: 'SOT-223' },
		}],
	},
	sch_SourcePrimitiveComponent: {
		add: async (options) => {
			calls.push({ type: 'component.add', options });
			return { ok: true, value: { primitiveId: 'prim-1', designator: 'U1' } };
		},
		addNetFlag: async (options) => {
			calls.push({ type: 'netFlag.add', options });
			return { ok: true, value: { primitiveId: `flag-${calls.length}` } };
		},
	},
	sch_SourcePin: {
		getGeometry: async () => ({
			ok: true,
			value: [
				{ pinName: 'VIN', pinNumber: '3', x: 100, y: 100, side: 'left' },
				{ pinName: 'VOUT', pinNumber: '4', x: 300, y: 100, side: 'right' },
				{ pinName: 'GND', pinNumber: '1', x: 200, y: 200, side: 'bottom' },
			],
		}),
	},
	sch_SourcePrimitiveWire: {
		add: async (options) => {
			calls.push({ type: 'wire.add', options });
			return { ok: true, value: { primitiveId: `wire-${calls.length}` } };
		},
	},
	sch_SourceDocument: {
		waitForPersistReady: async () => ({ ok: true, value: { notApplicable: true } }),
	},
	sch_Document: {
		waitForAllDocsConsistent: async () => ({ ok: true, value: { ok: true } }),
		renderRegion: async (options) => {
			calls.push({ type: 'renderRegion', options });
			return { ok: true, value: { size: 3, type: 'image/png', arrayBuffer: async () => new Uint8Array([137, 80, 78]).buffer } };
		},
	},
	sch_PrimitiveComponent: { getAll: async () => [] },
	sch_Netlist: { getNetlist: async () => JSON.stringify({ components: {} }) },
	sch_SelectControl: {
		getAllSelectedPrimitives_PrimitiveId: async () => ['prim-1', 'prim-2'],
		getAllSelectedPrimitives: async () => [{ getState_Designator: () => 'U1', getState_PrimitiveId: () => 'prim-1', getState_ComponentType: () => 'part', getState_Name: () => 'AMS1117-3.3', getState_SupplierId: () => 'C2891839' }],
		clearSelected: async () => true,
		doSelectPrimitives: async () => true,
	},
	sch_PrimitiveRectangle: {
		getAll: async () => [{
			getState_PrimitiveId: () => 'prim-2',
			getState_TopLeftX: () => 100,
			getState_TopLeftY: () => 200,
			getState_Width: () => 400,
			getState_Height: () => 300,
		}],
	},
	sys_Storage: {
		setExtensionUserConfig: async (key, value) => {
			storage.set(key, value);
			return true;
		},
		getExtensionUserConfig: key => storage.get(key),
	},
	sys_IFrame: {
		openIFrame: async () => {
			iframeCalls.push('open');
			if (!iframeExists)
				iframeExists = true;
			return true;
		},
		closeIFrame: async () => {
			iframeCalls.push('close');
			iframeExists = false;
			return true;
		},
		showIFrame: async () => {
			iframeCalls.push('show');
			return true;
		},
		hideIFrame: async () => {
			iframeCalls.push('hide');
			return true;
		},
		modifyIFrame: async () => {
			iframeCalls.push('modify');
			return true;
		},
		isIFrameAlreadyExist: async () => false,
	},
	sys_Dialog: { showInformationMessage: () => undefined },
	sys_ExternalApi: {
		register: (namespace, apiName, callFn, help) => {
			externalApiRegistrations.set(`${namespace}.${apiName}`, { call: callFn, help });
		},
		unregister: (namespace, apiName) => {
			externalApiRegistrations.delete(`${namespace}.${apiName}`);
			return true;
		},
	},
	sys_I18n: { text: () => '电源预算' },
};

const context = {
	eda,
	console,
	globalThis: null,
	setTimeout,
	clearTimeout,
};
context.globalThis = context;
vm.createContext(context);
vm.runInContext(code, context);

const exported = context.edaEsbuildExportName ?? {};
const names = Object.keys(exported);
const required = [
	'openFlowEditor',
	'about',
	'syncFromSchematicMenu',
	'generateSchematicMenu',
	'powerBudgetStatus',
	'powerBudgetSync',
	'powerBudgetGenerate',
	'powerBudgetSearchDevices',
	'powerBudgetApplyFlow',
	'powerBudgetGetFlow',
	'powerBudgetCaptureSelection',
	'powerBudgetFocusCircuit',
	'powerBudgetReadSchematicSnapshot',
	'powerBudgetApplySchematicOperations',
	'powerBudgetGetAiSkills',
	'powerBudgetSaveAiSkills',
];
const missing = required.filter(name => !names.includes(name));

// 回归：EDA 扩展沙箱会在 with(sandbox) 中把 Function 等浏览器全局置为 undefined。
// @pdf-lib/fontkit 依赖在模块顶层访问 Function.prototype，入口必须自带本地 Function 声明。
const sandboxBlocked = [
	'window', 'self', 'document', 'URL', 'Image', 'localStorage', 'indexedDB', 'location',
	'navigator', 'postMessage', 'sessionStorage', 'eval', 'Function', 'queueMicrotask',
	'structuredClone', 'fetch', 'alert', 'AbortController', 'AbortSignal', 'Event', 'EventTarget',
	'CustomEvent', 'Headers', 'Request', 'Response', 'WebSocket', 'XMLHttpRequest', 'BroadcastChannel',
	'Worker', 'SharedWorker', 'MessageChannel', 'MessageEvent', 'MessagePort', 'URLSearchParams',
];
const sandbox = { eda, external: {}, setTimeout, setInterval, crypto: globalThis.crypto };
for (const name of sandboxBlocked)
	sandbox[name] = undefined;
const SandboxAsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const sandboxRun = new SandboxAsyncFunction('sandbox', `with (sandbox) { ${code}\n; return Object.keys(edaEsbuildExportName); }`);
const sandboxExports = await sandboxRun(sandbox);
if (!sandboxExports.includes('openFlowEditor') || !sandboxExports.includes('powerBudgetStatus'))
	throw new Error('扩展入口在 EDA 沙箱（Function 为 undefined）中无法加载');

// 0.10.1：扩展激活时注册 external.powerBudget.*，供嘉立创 MCP invoke 调用并读取 Skills。
exported.activate();
if (!['listSkills', 'getSkill', 'askAssistant', 'applyFlow', 'generate', 'readSchematicSnapshot']
	.every(name => externalApiRegistrations.has(`powerBudget.${name}`)))
	failures.push('外部 API 未注册完整的 external.powerBudget.* 接口');
const externalSkills = await externalApiRegistrations.get('powerBudget.listSkills')?.call({});
const externalTreeSkill = await externalApiRegistrations.get('powerBudget.getSkill')?.call({ id: 'power-tree-drawing' });
const externalMcpGuide = await externalApiRegistrations.get('powerBudget.getSkill')?.call({ id: 'power-budget-mcp' });
if (!externalSkills || externalSkills.count < 5 || !externalSkills.skills?.some(skill => skill.id === 'power-tree-drawing')
	|| !externalSkills.skills?.some(skill => skill.id === 'power-budget-mcp')
	|| !externalTreeSkill?.content?.includes('powerbudget-flow')
	|| !externalMcpGuide?.content?.includes('external.powerBudget.listSkills'))
	failures.push('external.powerBudget 的 Skill 列表 / 绘制电源树 Skill / MCP 指南读取失败');

// 回归：EDA 4.1.128 的 isIFrameAlreadyExist 不可靠，首次打开必须清理残留 iframe 后再 open/show
iframeCalls.length = 0;
await exported.openFlowEditor();
if (iframeCalls[0] !== 'close' || iframeCalls.indexOf('open') === -1 || iframeCalls.indexOf('show') < iframeCalls.indexOf('open'))
	throw new Error(`openFlowEditor 未正确清理/显示残留 iframe：${iframeCalls.join(' → ')}`);
// 同一扩展实例内再次打开不应重复关闭已有窗口
iframeCalls.length = 0;
await exported.openFlowEditor();
if (iframeCalls.includes('close'))
	throw new Error(`openFlowEditor 在窗口已打开时重复 close：${iframeCalls.join(' → ')}`);

const status = await exported.powerBudgetStatus();
const devices = await exported.powerBudgetSearchDevices('AMS1117');

const graph = {
	nodes: [{
		id: 'node-1',
		role: 'convert',
		title: '降压至 3.3V',
		coreComponent: 'AMS1117-3.3',
		supplierId: 'C2891839',
		description: '3.3V LDO',
		x: 100,
		y: 100,
		binding: {
			name: 'AMS1117-3.3',
			libraryUuid: 'lib-1',
			vin: 'VIN_24V',
			vout: 'VOUT_3V3',
			gndNet: 'GND',
			designator: 'U1',
		},
		power: {
			outputConstant: true,
			outputVoltage: 12,
			outputCurrent: 2,
			outputRipple: 1,
			outputEfficiency: 100,
			ratedPower: 30,
			maxPower: 36,
			conductionResistanceEnabled: true,
			conductionResistanceOhms: 0.1,
			conductionResistanceMilliOhms: true,
			groundResistances: { 'node-2': 0.02 },
		},
	}],
	edges: [],
};
const generated = await exported.powerBudgetGenerate(graph);
const applied = await exported.powerBudgetApplyFlow(graph, { mode: 'replace' });
const merged = await exported.powerBudgetApplyFlow({
		nodes: [
			{
				id: 'node-1',
				role: 'convert',
				title: '降压至 3.3V',
				coreComponent: 'AMS1117-3.3',
				supplierId: 'C2891839',
				description: '3.3V LDO',
				x: 100,
				y: 100,
				binding: { name: 'AMS1117-3.3', libraryUuid: 'lib-1', vin: 'VIN_24V', vout: 'VOUT_3V3', gndNet: 'GND', designator: 'U1' },
			},
			{ id: 'node-2', role: 'process', title: '主控', x: 400, y: 200, binding: { vin: 'VOUT_3V3', gndNet: 'GND' } },
		],
		edges: [{ from: 'node-1', to: 'node-2' }],
	}, { mode: 'merge' });
const storedFlow = await exported.powerBudgetGetFlow();
openDocumentCalls.length = 0;
const selection = await exported.powerBudgetCaptureSelection();
if (selection.selectedPartCount !== 1 || selection.selectedDevices?.[0]?.supplierId !== 'C2891839' || selection.selectedDevices?.[0]?.name !== 'AMS1117-3.3')
	failures.push('手动选区器件清单未读到正式型号与供应商编号');
const captureOpenCalls = [...openDocumentCalls];
const focused = await exported.powerBudgetFocusCircuit(selection.primitiveIds);
const focusOpenCalls = [...openDocumentCalls];
let invalidRejected = false;
try {
	await exported.powerBudgetApplyFlow({ nodes: [{ id: 'bad', role: 'bogus', x: 0, y: 0 }] });
}
catch {
	invalidRejected = true;
}

const richGraph = {
	nodes: [
		{ id: 'rich-1', role: 'positive', title: 'A', x: 10, y: 10, power: { outputConstant: true, outputVoltage: 5, outputCurrent: 2, ratedPower: 28, maxPower: 36, groundResistances: { 'rich-2': 0.02 } }, svg: '<path class="node-shape" d="M 0 0 H 105 V 30 H 0 Z"/><text class="node-title">A</text>' },
		{ id: 'rich-2', role: 'negative', title: 'B', x: 200, y: 10, svg: '<rect class="node-shape" width="105" height="30"/>' },
	],
	edges: [
		{
			id: 'c-rich',
			from: 'rich-1',
			to: 'rich-2',
			direction: 'two-way',
			geometry: {
				d: 'M 100 20 H 150 V 20 H 200',
				from: { x: 100, y: 20 },
				to: { x: 200, y: 20 },
				fromLocal: { x: 10, y: 5 },
				toLocal: { x: 0, y: 5 },
				fromAxis: 'horizontal',
				toAxis: 'horizontal',
				fromOutward: 1,
				toOutward: -1,
				waypoints: [{ x: 150, y: 20 }],
			},
		},
		{
			id: 'c-signal',
			from: 'rich-1',
			to: 'rich-2',
			layer: 'signal',
			direction: 'two-way',
			signal: { protocol: 'spi', control: 'pwm', acquisition: 'adc', level: 5 },
		},
	],
};
await exported.powerBudgetApplyFlow(richGraph, { mode: 'replace' });
const richStored = await exported.powerBudgetGetFlow();
const richNode = richStored.graph?.nodes.find(node => node.id === 'rich-1');
const richEdge = richStored.graph?.edges.find(edge => edge.id === 'c-rich');
const richSignalEdge = richStored.graph?.edges.find(edge => edge.id === 'c-signal');

const wires = calls.filter(call => call.type === 'wire.add');
const flags = calls.filter(call => call.type === 'netFlag.add');
const component = calls.find(call => call.type === 'component.add');
const flagNets = flags.map(call => call.options.net).sort();
const flagTypes = flags.map(call => call.options.type);

if (missing.length)
	failures.push(`缺少导出：${missing.join(', ')}`);
if (status.context.projectId !== 'project-1')
	failures.push('状态查询未返回工程上下文');
if (status.context.schematicUuid !== 'sch-2' || status.context.schematicName !== 'Schematic1_2'
	|| status.context.pageUuid !== 'page-2' || status.context.pageName !== 'P1')
	failures.push('状态查询未使用当前激活的原理图图页');
if (devices.length !== 1 || devices[0].supplierId !== 'C2891839')
	failures.push('元件检索映射异常');
if (!component)
	failures.push('生成链路没有放置器件');
if (component && (component.options.x < 0 || component.options.x > 1655 || component.options.y < 0 || component.options.y > 1170))
	failures.push('生成坐标没有按当前图框尺寸放置（仍落在图框外）');
// A3(1655×1170) 1.3.0 安全区：safe X∈[50,1614]、Y∈[53,1111]；usable 为避开整条标题栏底带的
// 保守矩形 X∈[50,1614]、Y∈[322,1111]，旧 generate 路径仍居中于 usable → (832, 716.5)。
if (component && (Math.abs(component.options.x - 832) > 2 || Math.abs(component.options.y - 716.5) > 2))
	failures.push('生成未按图框安全区中心与 Y 向上坐标放置');
if (wires.length !== 3)
	failures.push(`期望 3 段引脚连线，实际 ${wires.length}`);
if (flags.length !== 3)
	failures.push(`期望 3 个网络符号，实际 ${flags.length}`);
if (JSON.stringify(flagNets) !== JSON.stringify(['GND', 'VIN_24V', 'VOUT_3V3']))
	failures.push(`网络符号网络名异常：${flagNets.join(',')}`);
if (!flagTypes.includes('Ground'))
	failures.push('地网络没有使用 Ground 符号');
if (generated.created.length !== 1 || generated.created[0].designator !== 'U1')
	failures.push('生成结果未回填位号');
if (applied.revision <= 0 || applied.nodes !== 1)
	failures.push('powerBudgetApplyFlow(replace) 结果异常');
if (merged.nodes !== 2 || merged.edges !== 1)
	failures.push('powerBudgetApplyFlow(merge) 未按 id 合并');
if (storedFlow.revision !== merged.revision)
	failures.push('powerBudgetGetFlow 修订号与写入不一致');
const storedNode1 = storedFlow.graph?.nodes.find(node => node.id === 'node-1');
if (storedNode1?.coreComponent !== 'AMS1117-3.3' || storedNode1?.supplierId !== 'C2891839' || storedNode1?.description !== '3.3V LDO')
	failures.push('节点 coreComponent / supplierId / description 没有被合并更新与保存');
if (!storedNode1?.power || storedNode1.power.maxPower !== 36 || storedNode1.power.conductionResistanceEnabled !== true
	|| storedNode1.power.groundResistances?.['node-2'] !== 0.02)
	failures.push('合并更新后未保留节点电源规格');
if (!invalidRejected)
	failures.push('非法 role 没有被拒绝');
if (!richNode?.svg?.includes('node-title'))
	failures.push('节点 SVG 外观没有被保留');
if (!richNode?.power || richNode.power.maxPower !== 36 || richNode.power.groundResistances?.['rich-2'] !== 0.02)
	failures.push('节点电源规格没有被导入导出保留');
if (richEdge?.geometry?.d !== 'M 100 20 H 150 V 20 H 200')
	failures.push('连线路径 d 没有被保留');
if (richEdge?.direction !== 'one-way')
	failures.push('电源层连线未被强制为单向');
if (richEdge?.geometry?.waypoints?.length !== 1)
	failures.push('连线折点没有被保留');
if (!richSignalEdge || richSignalEdge.layer !== 'signal' || richSignalEdge.direction !== 'two-way'
	|| richSignalEdge.signal?.protocol !== 'spi' || richSignalEdge.signal?.control !== 'pwm'
	|| richSignalEdge.signal?.acquisition !== 'adc' || richSignalEdge.signal?.level !== 5)
	failures.push('信号层连线方向或通信属性没有被保留');
if (selection.count !== 2 || selection.designators[0] !== 'U1')
	failures.push('选区捕获结果异常');
if (selection.frames?.length !== 1 || selection.bbox?.minX !== 100)
	failures.push('矩形框/包围盒捕获异常');
if (!focused)
	failures.push('电路定位失败');
if (component && (component.options.schematicName !== 'Schematic1_2' || component.options.pageName !== 'P1'))
	failures.push('生成未使用当前激活的原理图图页');
if (captureOpenCalls.length)
	failures.push('读取选区时不应切换或打开图页');
if (selection.schematicUuid !== 'sch-2' || selection.schematicName !== 'Schematic1_2'
	|| selection.pageUuid !== 'page-2' || selection.pageName !== 'P1')
	failures.push('选区未记录当前激活的原理图/图页');
if (!focusOpenCalls.includes('page-2'))
	failures.push('定位绑定电路时未打开目标图页');

// 自定义 Skills 宿主桥：保存 / 读取 / 解析 frontmatter；仅作为配置存储，不依赖当前图页。
const windowRects = [];
const modifyWindow = eda.sys_IFrame.modifyIFrame;
eda.sys_IFrame.modifyIFrame = async (_id, rect) => { windowRects.push(rect); return true; };
await context.powerBudgetHost.invoke('collapseWindow');
const rejectedCompactReset = await context.powerBudgetHost.invoke('resetWindowPositions');
await context.powerBudgetHost.invoke('restoreWindow');
await context.powerBudgetHost.invoke('resetWindowPositions');
await context.powerBudgetHost.invoke('collapseWindow');
await context.powerBudgetHost.invoke('restoreWindow');
eda.sys_IFrame.modifyIFrame = modifyWindow;
const [, , expandedReset, collapsedAfterReset] = windowRects;
if (rejectedCompactReset !== false || windowRects.length !== 5 || expandedReset?.x !== 80 || expandedReset.y !== 60 || expandedReset.width <= 380
	|| collapsedAfterReset?.x !== 80 || collapsedAfterReset.y !== 60 || collapsedAfterReset.width !== 380)
	failures.push('展开菜单复位应重设展开和收起的坐标，不改变各自尺寸');

const skillBridgeSaved = await context.powerBudgetHost.invoke('aiSaveSkills', {
	skills: [{ source: 'bridge-skill.md', content: '---\nname: bridge-skill\ndescription: bridge test\n---\n# Bridge Skill\nDo it.' }],
});
const skillBridgeRead = await context.powerBudgetHost.invoke('aiGetSkills');
if (!Array.isArray(skillBridgeSaved) || skillBridgeSaved.length !== 1 || skillBridgeSaved[0].name !== 'bridge-skill'
	|| skillBridgeSaved[0].description !== 'bridge test' || !skillBridgeRead.some(skill => skill.content.includes('Do it.'))
	|| skillBridgeSaved[0].compatibilityStatus !== 'pending' || skillBridgeSaved[0].enabled !== false
	|| skillBridgeSaved[0].originalContent !== skillBridgeSaved[0].content)
	failures.push('宿主 aiSaveSkills/aiGetSkills 桥接或 Skill frontmatter 解析失败');
await context.powerBudgetHost.invoke('aiSaveSkills', { skills: [] });

// 跨原理图绑定：当前焦点在其他图页时，按 UUID 或旧版名称仍能定位/预览绑定的图页
activeDocument = { documentType: 1, uuid: 'page-1', tabId: 'tab-1', parentProjectUuid: 'project-1' };
openDocumentCalls.length = 0;
const focusedByUuid = await exported.powerBudgetFocusCircuit(selection.primitiveIds, {
	bbox: selection.bbox,
	schematicUuid: selection.schematicUuid,
	schematicName: selection.schematicName,
	pageUuid: selection.pageUuid,
	pageName: selection.pageName,
});
if (!focusedByUuid || openDocumentCalls[openDocumentCalls.length - 1] !== 'page-2')
	failures.push('按图页 UUID 定位跨原理图绑定失败');
openDocumentCalls.length = 0;
const focusedByName = await exported.powerBudgetFocusCircuit(selection.primitiveIds, {
	schematicName: selection.schematicName,
	pageName: selection.pageName,
});
if (!focusedByName || openDocumentCalls[openDocumentCalls.length - 1] !== 'page-2')
	failures.push('按原理图/图页名称定位旧绑定失败');
const preview = await context.powerBudgetHost.invoke('renderCircuitPreview', {
	bbox: selection.bbox,
	schematicUuid: selection.schematicUuid,
	schematicName: selection.schematicName,
	pageUuid: selection.pageUuid,
	pageName: selection.pageName,
});
const previewCall = [...calls].reverse().find(call => call.type === 'renderRegion');
if (!preview || !previewCall || previewCall.options.schematicName !== 'Schematic1_2' || previewCall.options.pageName !== 'P1')
	failures.push('跨原理图预览未使用绑定图页');

// 焦点在非原理图文档时：状态回退首张图页；读取选区报错且不切换图页
activeDocument = { documentType: 3, uuid: 'pcb-1', tabId: 'tab-pcb', parentProjectUuid: 'project-1' };
const pcbStatus = await exported.powerBudgetStatus();
if (pcbStatus.context.pageUuid !== 'page-1')
	failures.push('非原理图焦点时未回退到工程首张图页');
openDocumentCalls.length = 0;
let selectionRejected = false;
try {
	await exported.powerBudgetCaptureSelection();
}
catch {
	selectionRejected = true;
}
if (!selectionRejected || openDocumentCalls.length)
	failures.push('非原理图焦点时读取选区应报错且不切换图页');

// 兼容不提供 getCurrentDocumentInfo 的宿主：按当前图页/原理图信息识别
const originalGetCurrentDocumentInfo = eda.dmt_SelectControl.getCurrentDocumentInfo;
eda.dmt_SelectControl.getCurrentDocumentInfo = undefined;
activeDocument = { documentType: 1, uuid: 'page-2', tabId: 'tab-2', parentProjectUuid: 'project-1' };
const fallbackStatus = await exported.powerBudgetStatus();
eda.dmt_SelectControl.getCurrentDocumentInfo = originalGetCurrentDocumentInfo;
if (fallbackStatus.context.pageUuid !== 'page-2')
	failures.push('缺少当前文档 API 时未按当前原理图识别图页');
activeDocument = { documentType: 1, uuid: 'page-3', tabId: 'tab-3', parentProjectUuid: 'project-1' };
const standaloneStatus = await exported.powerBudgetStatus();
if (standaloneStatus.context.pageUuid !== 'page-3' || standaloneStatus.context.schematicUuid !== 'sch-3'
	|| standaloneStatus.context.schematicName !== 'Schematic1')
	failures.push('游离原理图图页未纳入识别');
activeDocument = { documentType: 1, uuid: 'page-2', tabId: 'tab-2', parentProjectUuid: 'project-1' };
if (iframeHtml.indexOf('id="pb-collapsed-bar"') > iframeHtml.indexOf('<script src="./editor.js"></script>'))
	failures.push('紧凑栏位于脚本之后，展开按钮会失去监听');
if (iframeHtml.includes('AGV 小车电源树'))
	failures.push('默认 AGV 样例仍留在页面中');
if (!iframeHtml.includes('id="tab-context-menu"'))
	failures.push('缺少 Tab 右键菜单');
if (!iframeHtml.includes('id="pb-bind-toggle"'))
	failures.push('缺少联动 / 断联切换按钮');
if (!iframeHtml.includes('id="pb-cancel-bind"') || !iframeHtml.includes('id="pb-pick-hint"'))
	failures.push('缺少绑定取消按钮或底部绑定提示');
if (!iframeEditor.includes('function pbCancelPickCircuit') || !iframeEditor.includes('function pbSyncPickState'))
	failures.push('缺少绑定取消/提示状态逻辑');
const aiToolIndex = iframeHtml.indexOf('id="toggle-ai"');
const pdfToolIndex = iframeHtml.indexOf('id="export-pdf-button"');
const spacerToolIndex = iframeHtml.indexOf('class="toolbar-spacer"');
const arrowToolIndex = iframeHtml.indexOf('id="connect-one-way"');
if (!(pdfToolIndex > iframeHtml.indexOf('id="file-menu-button"') && pdfToolIndex < spacerToolIndex && spacerToolIndex < aiToolIndex && aiToolIndex < arrowToolIndex))
	failures.push('工具栏 AI / PDF 按钮位置不符合预期');
const windowTitle = '电源预算 | 电源树驱动的硬件开发工具';
const collapsedWindowTitle = '电源树驱动的硬件开发工具（选中原理图后点击绑定）';
if (!iframeEditor.includes(windowTitle) || !iframeEditor.includes(collapsedWindowTitle)
	|| !iframeEditor.includes("document.body.classList.contains('pb-collapsed') ? PB_WINDOW_TITLE_GUIDE : PB_WINDOW_TITLE")
	|| !iframeEditor.includes('function pbSyncWindowTitle'))
	failures.push('窗口标题未按展开/收起状态切换');
const windowTitleEscaped = [...windowTitle].map((char) => {
	const codePoint = char.codePointAt(0);
	return codePoint > 127 ? `\\u${codePoint.toString(16).toUpperCase().padStart(4, '0')}` : char;
}).join('');
if (!code.includes(windowTitle) && !code.includes(windowTitleEscaped))
	failures.push('宿主窗口标题缺失或未更新');
if (!iframeCss.includes('#pb-cancel-bind { border-color: #d9536a') || !iframeCss.includes('.pb-pick-hint'))
	failures.push('缺少取消按钮红色样式或底部绑定提示样式');
if (!iframeHtml.includes('title="添加负极 (W)"') || !iframeHtml.includes('title="添加变换 (E)"')
	|| !iframeHtml.includes('title="添加处理 (R)"') || !iframeHtml.includes('右键拖动 · 滚轮缩放 · 1-3工具 · Q-T节点 · S/D切换图层'))
	failures.push('节点快捷键提示或画布提示文案未更新');
if (iframeCss.includes('node-shadow') || iframeHtml.includes('node-shadow'))
	failures.push('节点投影未移除');
const shortcutBlock = iframeEditor.slice(iframeEditor.indexOf("case 'q':"), iframeEditor.indexOf("case 's':"));
const shortcutOrder = [...shortcutBlock.matchAll(/setTool\('place', '([^']+)'\)/g)].map(match => match[1]);
if (shortcutOrder.join(',') !== 'positive,negative,convert,process,ground')
	failures.push('节点快捷键映射未按 Q 正极 / W 负极 / E 变换 / R 处理 / T 地网络顺序');
if (!iframeHtml.includes('viewBox="0 0 1920 1244"') || !iframeHtml.includes('width="1888" height="1220"')
	|| !iframeHtml.includes('x="42" y="1207"'))
	failures.push('画布尺寸未扩展到 1920×1244');
if (!iframeEditor.includes('FLOW_CANVAS_WIDTH = 1920') || !iframeEditor.includes('FLOW_CANVAS_HEIGHT = 1244')
	|| !iframeEditor.includes('function pbNormalizeViewBox'))
	failures.push('画布边界或旧视图迁移逻辑缺失');
if (!iframeHtml.includes('id="selection-marquee"') || !iframeCss.includes('.selection-marquee'))
	failures.push('缺少框选选框元素或样式');
if (!iframeEditor.includes('selectedNodeIds') || !iframeEditor.includes('function pbApplyNodeSelection')
	|| !iframeEditor.includes('function pbClampGroupDelta') || !iframeEditor.includes('marqueeOrigin')
	|| !iframeEditor.includes('suppressCanvasClick'))
	failures.push('缺少框选或多选整体拖动逻辑');
if (!iframeEditor.includes('function pbDeleteSelection') || !iframeEditor.includes("event.key === 'Delete'")
	|| iframeEditor.includes("event.key === 'Backspace'") || !iframeEditor.includes('删除选中节点（${selectedNodeIds.size}）'))
	failures.push('缺少 Delete 快捷键或框选多节点批量删除逻辑');
if (!iframeHtml.includes('id="connection-edit-hint"') || !iframeCss.includes('.wire-edit-handle'))
	failures.push('缺少连线折点控制点或检查器提示');
if (!iframeEditor.includes('function pbWireWaypoints') || !iframeEditor.includes('function pbRefreshWirePath')
	|| !iframeEditor.includes('function pbRenderWireHandles') || !iframeEditor.includes('wireWaypointDrag')
	|| !iframeEditor.includes('wireBaselines'))
	failures.push('缺少连线跟随或折点拖动逻辑');
if (!iframeHtml.includes('id="ai-config-button"') || !iframeHtml.includes('id="ai-config-banner"') || !iframeHtml.includes('id="ai-config-modal"'))
	failures.push('缺少预算助手配置入口或配置弹窗');
if (!iframeEditor.includes('function pbLoadAiConfig') || !iframeEditor.includes('function pbSendAiMessage')
	|| !iframeEditor.includes('function pbCollectAiContext'))
	failures.push('缺少预算助手对话逻辑');
if (!code.includes('aiGetConfig') || !code.includes('aiSaveConfig') || !code.includes('aiChat')
	|| !code.includes('aiGetHistory') || !code.includes('aiSaveHistory') || !code.includes('aiGetUserProfile')
	|| !code.includes('aiGetSkills') || !code.includes('aiSaveSkills')
	|| !code.includes('aiAnalyzeSkill') || !code.includes('aiAdaptSkill') || !code.includes('aiConfirmSkill')
	|| !code.includes('aiDisableSkill') || !code.includes('aiReplaceSkill') || !code.includes('aiRestoreSkillOriginal'))
	failures.push('宿主缺少预算助手接口');
const aiCodeWithoutComments = aiSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
if (aiCodeWithoutComments.includes('globalThis'))
	failures.push('AI 主线程不应通过 globalThis 访问 EDA API');
const aiContextSelectHtml = (iframeHtml.match(/<select id="ai-context-select"[\s\S]*?<\/select>/) || [''])[0];
const aiContextOptions = [...aiContextSelectHtml.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
	.map(match => `${match[1]}:${match[2]}`);
const expectedAiContextOptions = ['agentFlow:分析绘制电源树', 'fullAccess:完全权限'];
if (JSON.stringify(aiContextOptions) !== JSON.stringify(expectedAiContextOptions) || iframeHtml.includes('value="selection"'))
	failures.push('预算助手上下文应只保留「分析绘制电源树 / 完全权限」2 个选项');
if (!iframeHtml.includes('<h2>预算助手</h2>') || iframeHtml.includes('AI预算助手') || iframeHtml.includes('上下文：')
	|| iframeHtml.includes('value="schematicFlow"') || iframeHtml.includes('仅电源分析')
	|| !iframeHtml.includes('>历史</button>')
	|| iframeHtml.includes('context-spark') || iframeCss.includes('context-spark')
	|| iframeHtml.includes('ai-heading-actions') || iframeCss.includes('ai-heading-actions'))
	failures.push('AI 面板顶部或上下文栏未按要求精简');
const aiHeaderHtml = iframeHtml.slice(iframeHtml.indexOf('<div class="panel-heading ai-panel-heading">'), iframeHtml.indexOf('<div class="ai-config-banner"'));
const aiComposeStart = iframeHtml.indexOf('<form class="chat-compose"');
const aiComposeHtml = iframeHtml.slice(aiComposeStart, iframeHtml.indexOf('</form>', aiComposeStart));
const aiPreMessagesHtml = iframeHtml.slice(iframeHtml.indexOf('<div class="chat-messages"'), aiComposeStart);
if (!aiHeaderHtml.includes('id="ai-context-select"') || !aiHeaderHtml.includes('id="ai-new-chat"')
	|| !aiHeaderHtml.includes('id="ai-history-button"') || !aiComposeHtml.includes('id="ai-dashboard"')
	|| aiPreMessagesHtml.includes('ai-design-bar') || aiPreMessagesHtml.includes('id="ai-dashboard"'))
	failures.push('预算助手顶部应仅一行，仪表盘应移入底部输入区');
const reasoningIndex = aiComposeHtml.indexOf('id="ai-reasoning-preset-select"');
const designScopeIndex = aiComposeHtml.indexOf('id="ai-design-scope"');
const dashboardIndex = aiComposeHtml.indexOf('id="ai-dashboard"');
const dashboardHtml = aiComposeHtml.slice(dashboardIndex, aiComposeHtml.indexOf('</details>', dashboardIndex));
if (reasoningIndex < 0 || designScopeIndex < 0 || reasoningIndex <= designScopeIndex || dashboardIndex <= reasoningIndex
	|| iframeHtml.includes('ai-design-bar') || iframeHtml.includes('id="ai-design-range-mode"')
	|| iframeHtml.includes('仅所选节点') || iframeHtml.includes('>整棵电源树<')
	|| !dashboardHtml.includes('ai-dashboard-divider') || !dashboardHtml.includes('id="ai-design-range-group"')
	|| !dashboardHtml.includes('data-ai-design-range="auto"') || !dashboardHtml.includes('data-ai-design-range="tree"')
	|| !dashboardHtml.includes('>跟随选择</button>') || !dashboardHtml.includes('>全树选择</button>')
	|| !iframeCss.includes('.chat-compose > .chat-compose-footer { justify-content: flex-start; }')
	|| !iframeCss.includes('.chat-compose-actions { display: flex; flex: 1 1 auto;')
	|| !iframeCss.includes('#ai-copy-conversation-button { margin-left: auto; padding: 0 4px; }')
	|| !iframeCss.includes('.ai-reasoning-select { width: 68px;') || !iframeCss.includes('appearance: none;')
	|| !iframeCss.includes('#ai-design-scope { flex: 0 0 72px; width: 72px;')
	|| !iframeEditor.includes('function pbAiShortDesignScopeText'))
	failures.push('设计写入范围应移除仅所选节点，全树提示固定宽度并位于左对齐的紧凑 High 左侧，复制会话与发送右对齐');
if (!iframeEditor.includes('designRangeMode') || !iframeEditor.includes('function pbSetAiDesignRangeMode')
	|| !iframeEditor.includes('function pbNormalizeDesignRangeMode'))
	failures.push('设计写入范围模式缺少持久化或归一逻辑');
if (!iframeHtml.includes('<button class="ai-button" id="ai-design-datasheets" type="button" title="打开数据手册">数据手册</button>')
	|| iframeHtml.indexOf('id="ai-design-datasheets"') > iframeHtml.indexOf('id="toggle-ai"')
	|| !dashboardHtml.includes('>设计审查</summary>') || dashboardHtml.includes('id="ai-design-brief"')
	|| dashboardHtml.includes('任务书') || dashboardHtml.includes('id="ai-design-datasheets"'))
	failures.push('数据手册应移到顶部 AI 按钮左侧，底部菜单改为设计审查并移除任务书/数据手册项');
if (!iframeEditor.includes('DATASHEET_BUTTON_CLICK_DELAY = 300')
	|| !iframeEditor.includes('DATASHEET_BUTTON_DOUBLE_CLICK_WINDOW = 900')
	|| !iframeEditor.includes('pbDatasheetButtonIsSecondPress')
	|| !iframeEditor.includes('enterReader: Boolean(options.enterReader)')
	|| !datasheetPanelSource.includes('if (env.enterReader)')
	|| !datasheetPanelSource.includes('enterReader: () => enterReaderMode(null, { closeOnExpand: true })'))
	failures.push('1.2.3 顶部数据手册按钮应支持下单击打开、双击直接进入 PDF 阅读模式');
if (!iframeEditor.includes("pbPowerAutoRow('输入总功率'") || !iframeEditor.includes("pbPowerAutoRow('可用功率'")
	|| !iframeEditor.includes("pbPowerAutoRow('旁路功率'") || !iframeEditor.includes('hasInputPower')
	|| !iframeEditor.includes('function pbPowerAvailablePower') || !iframeEditor.includes('function pbPowerOtherBranchPower')
	|| iframeEditor.includes('输入功率（自动）'))
	failures.push('功率面板缺少输入总功率、可用功率或旁路功率计算');
if (!iframeEditor.includes('function pbAiSchematicContext') || !iframeEditor.includes('function pbAiSchematicContextBundle')
	|| !iframeEditor.includes('async function pbCollectAiContext') || !iframeEditor.includes('captureSelection'))
	failures.push('缺少预算助手上下文构建逻辑');
if (!iframeEditor.includes('function pbAiFlowProposalFromContent') || !iframeEditor.includes('function pbAgentResolveFlowProposal')
	|| !iframeEditor.includes('function pbAgentAutoLayout') || !iframeEditor.includes('function pbAgentAutoRouteEdges')
	|| !iframeEditor.includes('function pbAiAppendFlowProposal') || !iframeEditor.includes('function pbAiApplyFlowProposal')
	|| !iframeEditor.includes('powerbudget-flow') || !iframeEditor.includes('preserveHistory')
	|| !iframeEditor.includes('function pbAiAgentFlowContext'))
	failures.push('缺少 Agent 绘图方案解析、校验或应用逻辑');
if (!iframeCss.includes('.ai-flow-proposal-apply') || !iframeCss.includes('.ai-flow-proposal-warnings')
	|| !aiSource.includes('AI_AGENT_DRAWING_PROMPT') || !code.includes('AI_AGENT_DRAWING_PROMPT')
	|| !code.includes('power-budget-flow-proposal') || !code.includes('groundGroups')
	|| !iframeCss.includes('.ai-flow-proposal-apply-current') || !iframeCss.includes('.ai-flow-proposal-target-label')
	|| !iframeEditor.includes('function pbAgentMergeBinding') || !iframeEditor.includes('function pbAgentFlowChangeSummary')
	|| !iframeEditor.includes('ai-flow-proposal-apply-new') || !iframeEditor.includes('已应用到新流程图')
	|| !iframeEditor.includes('function pbAiCompactReferenceCase') || !iframeEditor.includes('function pbAiLoadReferenceCases')
	|| !iframeEditor.includes('referenceCaseCount') || !iframeEditor.includes('referenceCases')
	|| !code.includes('referenceCases'))
	failures.push('缺少 Agent 绘图提示、样式或宿主接入');
if (iframeEditor.includes('ai-flow-proposal-hint') || iframeCss.includes('.ai-flow-proposal-hint'))
	failures.push('应用目标下方的小字提示应已移除');
if (!iframeEditor.includes('function pbAiNormalizeContextType') || !iframeEditor.includes('function pbAiFullAccessContext')
	|| !iframeEditor.includes('function pbAiContextAllowsFlowEdit') || !iframeEditor.includes('function pbAiContextAllowsSchematicEdit')
	|| !iframeEditor.includes('readSchematicSnapshot') || !iframeEditor.includes('applySchematicOperations')
	|| !iframeEditor.includes('function pbAiSchematicActionFromContent') || !iframeEditor.includes('function pbAiAppendSchematicAction')
	|| !iframeEditor.includes('function pbAiApplySchematicModify') || !iframeEditor.includes('powerbudget-schematic-action')
	|| !iframeEditor.includes('requestAnimationFrame(pbAiScrollToBottom)')
	|| !aiSource.includes('AI_FULL_ACCESS_PROMPT') || !code.includes('完全权限模式（可改流程图、改原理图）')
	|| !code.includes('readSchematicSnapshot') || !code.includes('applySchematicOperations'))
	failures.push('缺少 0.7.0 的上下文归类、原理图读取/修改或开窗滚底接入');
if (!iframeHtml.includes('connection-signal-direction-hint') || !iframeEditor.includes('connection-signal-direction-hint')
	|| !iframeEditor.includes('双向代表双方互相通信；单向代表单向通信、采集、控制'))
	failures.push('缺少信号层方向弱约束说明');
if (!iframeEditor.includes('function pbAgentOrthogonalRoute') || !iframeEditor.includes('function pbAgentSegmentCrossesRect')
	|| !iframeEditor.includes('PB_AGENT_ROUTE_CLEARANCE') || !iframeEditor.includes('未能找到完全避开节点的自动走线')
	|| !iframeEditor.includes('穿过了节点'))
	failures.push('缺少 Agent 连线的正交避障路由或走线校验');
if (!code.includes('readSchematicPageGeometry') || !code.includes('buildFlowSchematicPlacement')
	|| !code.includes('flowCenterToSchematic') || !code.includes('schematicCenterToFlow')
	|| !agentPromptSource.includes('辅助电源拓扑与压差') || !agentPromptSource.includes('压差 ≤ 2V')
	|| !agentPromptSource.includes('AI_TOOL_USE_PROMPT') || !code.includes('powerbudget-tool-call')
	|| !agentPromptSource.includes('searchDevices') || !agentPromptSource.includes('webSearch'))
	failures.push('缺少按图框/坐标放置、LDO 压差规则或 Agent 搜索工具协议');
if (!iframeHtml.includes('id="ai-skill-file"') || !iframeHtml.includes('id="ai-skill-list"')
	|| !iframeEditor.includes('function pbHandleAiSkillImport') || !iframeEditor.includes('function pbRemoveAiSkill')
	|| !iframeEditor.includes('aiSaveSkills') || !iframeEditor.includes('aiGetSkills')
	|| !iframeCss.includes('.ai-skill-config') || !aiSource.includes('buildImportedSkillsPrompt')
	|| !aiSource.includes('用户导入的自定义 Skills'))
	failures.push('缺少配置中的自定义 Skill 导入/保存/完全权限注入');
if (!iframeHtml.includes('ai-capability-device-search') || !iframeHtml.includes('ai-capability-web-access')
	|| !iframeHtml.includes('核心能力') || !iframeHtml.includes('最多 10 个')
	|| !iframeEditor.includes('AI_BUILTIN_SKILLS') || !iframeEditor.includes('function pbAiNormalizeCapabilities')
	|| !iframeEditor.includes('function pbAiSyncCapabilityControls') || !iframeEditor.includes('function pbAiSkillHandleAction')
	|| !iframeEditor.includes("data-ai-capability") || !iframeEditor.includes("data-ai-skill-action")
	|| !iframeCss.includes('.ai-capability-config') || !iframeCss.includes('.ai-skill-toggle')
	|| !builtinSkillSources[0].includes('schematic.snapshot') || !builtinSkillSources[1].includes('"action": "generate"')
	|| !builtinSkillSources[2].includes('"action": "modify"') || !aiSource.includes('getBuiltinAiSkills')
	|| !aiSource.includes('buildAiToolUsePrompt') || !aiSource.includes('normalizeAiCapabilities')
	|| !aiSource.includes('filterDisabledSchematicActionBlocks') || !aiSource.includes('sanitizeContextForCapabilities')
	|| !agentPromptSource.includes('buildAiToolUsePrompt'))
	failures.push('缺少 0.9.0 核心/可关闭能力分层、内置 Skills 文件或启停/拦截逻辑');
if (!iframeHtml.includes('id="ai-skill-modal"') || !iframeCss.includes('.ai-skill-status.is-incompatible')
	|| !iframeEditor.includes('AI_SKILL_COMPATIBILITY_LABELS') || !iframeEditor.includes('待复检')
	|| !iframeEditor.includes('运行检测') || !iframeEditor.includes('帮我修改（手输要求）')
	|| !iframeEditor.includes('重新上传') || !iframeEditor.includes('确认Skill')
	|| !iframeEditor.includes('仍然强行确认') || !iframeEditor.includes('忽略并确认')
	|| !iframeEditor.includes('function pbAiSkillOpenQuestionsDialog')
	|| !iframeEditor.includes('function pbAiSkillOpenReuploadDialog')
	|| !iframeEditor.includes('function pbAiSkillOpenDiffDialog')
	|| !iframeEditor.includes('function pbAiSkillStartAdapt')
	|| !aiSource.includes('export async function analyzeAiSkill')
	|| !aiSource.includes('export async function adaptAiSkill')
	|| !aiSource.includes('export async function confirmAiSkill')
	|| !aiSource.includes('export async function replaceAiSkill')
	|| !aiSource.includes('export async function restoreAiSkillOriginal')
	|| !aiSource.includes('getUsableAiSkills') || !aiSource.includes('invalidateAiSkillChecksOnCapabilityChange')
	|| !aiSkillCompatSource.includes('buildAiSkillAnalysisMessages')
	|| !aiSkillCompatSource.includes('buildAiSkillAdaptMessages')
	|| !aiSkillCompatSource.includes('parseAiSkillAnalysisResponse')
	|| !aiSkillCompatSource.includes('parseAiSkillAdaptResponse')
	|| !hostSource.includes("case 'aiAnalyzeSkill'") || !hostSource.includes("case 'aiAdaptSkill'")
	|| !hostSource.includes("case 'aiConfirmSkill'") || !hostSource.includes("case 'aiReplaceSkill'"))
	failures.push('缺少 0.10.0 Skill 兼容性检测、帮我修改/重新上传/确认Skill 或状态失效逻辑');
if (!iframeHtml.includes('id="ai-mcp-mode"') || !iframeHtml.includes('id="ai-mcp-url"')
	|| !iframeHtml.includes('id="ai-mcp-token"') || !iframeHtml.includes('id="ai-mcp-details"')
	|| !iframeHtml.includes('id="ai-mcp-test"') || !iframeEditor.includes('pbAiSyncMcpDetails')
	|| !iframeEditor.includes('edaConnection') || !iframeEditor.includes('edaLastRoute') || !externalApiRegistrations.has('powerBudget.dispatchEdaTask')
	|| !iframeEditor.includes('pbAiNormalizeMcpConfig')
	|| !iframeEditor.includes('mcp: savedMcp') || !iframeEditor.includes('AI_DEFAULT_MCP_URL')
	|| !mcpClientSource.includes('callJlcMcpTool') || !mcpClientSource.includes('resolveJlcMcpSession')
	|| !mcpClientSource.includes('mcpHttpEndpoint') || !aiSource.includes('confirmMcpHostAction')
	|| !aiSource.includes('normalizeAiMcpConfig') || !aiSource.includes('mcpAccess: mcpEnabled')
	|| !agentPromptSource.includes('AI_TOOL_MCP_PROMPT') || !agentPromptSource.includes('lceda-pro.call')
	|| !agentPromptSource.includes('mcpAccess')
	|| !externalApiSource.includes('registerPowerBudgetExternalApi') || !externalApiSource.includes('external.powerBudget')
	|| !externalApiSource.includes('listSkills') || !externalApiSource.includes('getSkill')
	|| !externalApiSource.includes('askAssistant') || !externalApiSource.includes('applyFlow')
	|| !externalApiSource.includes('generate') || !externalApiSource.includes('readSchematicSnapshot')
	|| !powerBudgetMcpSkillSource.includes('external.powerBudget.listSkills')
	|| !powerBudgetMcpSkillSource.includes('askAssistant'))
	failures.push('缺少 0.10.1 嘉立创 MCP HTTP 客户端桥接、external.powerBudget API 或 Skill 读取适配');
if (!engineSource.includes('export async function openFlowchartBoardSchematic')
	|| !engineSource.includes('boundPageCounts') || !hostSource.includes("case 'openFlowchartBoardSchematic'")
	|| !iframeEditor.includes("pbRequest('openFlowchartBoardSchematic'")
	|| !iframeEditor.includes('project: schematic.project || base.project')
	|| !iframeEditor.includes('schematicTarget:') || !iframeEditor.includes('schematicTargetError:'))
	failures.push('缺少 0.10.3 AI 对话读取前切换流程图绑定板子原理图的逻辑');
if (!iframeEditor.includes('function pbAiEnsureSchematicActionPage')
	|| !iframeEditor.includes('targetPageUuid: target.pageUuid')
	|| !iframeEditor.includes('dataset.aiSchematicTargetPage')
	|| !iframeEditor.includes('pbAiAppendSchematicAction(pending.body, content, schematicTarget)')
	|| !engineSource.includes('targetPageUuid?: string') || !hostSource.includes('params.context as SchematicContext')
	|| !aiSource.includes('schematicTarget?: AiMessageSchematicTarget')
	|| !aiSource.includes('preserveSchematicTarget'))
	failures.push('缺少 0.10.4 Agent 原理图动作按回复目标页切换与写入保护逻辑');
if (!iframeHtml.includes('id="node-core-component"') || !iframeHtml.includes('id="node-description-input"')
	|| !iframeHtml.includes('id="node-binding-status"') || !iframeEditor.includes('function pbNodeCoreComponent')
	|| !iframeEditor.includes('function pbRenderNodeBindingStatus') || !iframeEditor.includes('coreComponent')
	|| !engineSource.includes('coreComponent'))
	failures.push('缺少 0.10.5 节点核心器件/描述字段或 EDA 元件库绑定状态提示');
if (!iframeHtml.includes('id="node-supplier-id"') || !iframeEditor.includes('function pbLookupNodeSupplier')
	|| !iframeEditor.includes('function pbApplyLibraryItemToNode')
	|| !iframeEditor.includes('supplierId') || !engineSource.includes('supplierId'))
	failures.push('缺少 0.10.6 节点供应商编号输入或按编号查找绑定真实器件逻辑');
if (!iframeHtml.includes('id="ai-device-search-rounds"') || !iframeHtml.includes('id="ai-web-search-rounds"')
	|| !iframeEditor.includes('pbAiNormalizeSearchRoundLimits') || !iframeEditor.includes('searchRoundLimits')
	|| !aiSource.includes('normalizeAiSearchRoundLimits') || !aiSource.includes('classifyAiToolBudgetGroup')
	|| !aiSource.includes('deviceSearchRounds') || !aiSource.includes('webAccessRounds')
	|| !aiSource.includes('AI_TOOL_OTHER_MAX_ROUNDS'))
	failures.push('缺少 0.10.7 搜索轮数配置或工具循环配额实现');
if (!iframeHtml.includes('id="ai-conversation-time-limit"') || !iframeHtml.includes('id="ai-stop-generation"')
	|| !iframeEditor.includes('pbAiStopGeneration') || !iframeEditor.includes('aiChatProgress')
	|| !iframeEditor.includes('aiChatCancel') || !iframeEditor.includes('ai-thinking')
	|| !iframeEditor.includes('pbAiFormatDuration') || !iframeEditor.includes('pbAiFinalizeStoppedReply')
	|| !aiSource.includes('requestAiCompletionStreaming') || !aiSource.includes('getAiChatProgress')
	|| !aiSource.includes('cancelAiChatGeneration') || !aiSource.includes('conversationTimeLimitMinutes')
	|| !aiSource.includes('AI_DEFAULT_DEVICE_SEARCH_ROUNDS = 15') || !aiSource.includes('finishStopped')
	|| !hostSource.includes("case 'aiChatProgress'") || !hostSource.includes("case 'aiChatCancel'"))
	failures.push('缺少 0.11.0 搜索轮数默认值、单次对话时限或流式思考过程/暂停生成实现');
if (!iframeHtml.includes('id="node-core-component" type="text" maxlength="600"')
	|| !iframeEditor.includes('pbLookupNodeCoreComponents') || !iframeEditor.includes('pbNodeCoreParts')
	|| !iframeEditor.includes('coreImports') || !engineSource.includes('coreSeedsFromNode')
	|| !engineSource.includes('coreImports') || !agentPromptSource.includes('器件选型：为节点填写核心器件'))
	failures.push('缺少 0.11.1 多核心器件查询/保存或 Agent 选型实现');
if (iframeHtml.includes('id="flow-import-button"') || iframeHtml.includes('id="flow-import-dot"')
	|| iframeEditor.includes('pbRenderFlowImportFooter') || iframeEditor.includes('pbImportCoreComponentsToSchematic')
	|| iframeEditor.includes('flow-import-dot') || iframeEditor.includes('flow-import-button')
	|| !iframeHtml.includes('已接入 EDA · 流程图快照自动保存')
	|| !engineSource.includes('actualCoreImports') || !engineSource.includes("getAll?.('part', false)")
	|| !engineSource.includes('result.existing.push') || !iframeEditor.includes('deviceChanged')
	|| !iframeEditor.includes('entry.pageUuid === pbContext?.pageUuid'))
	failures.push('0.11.3 未移除页脚导入按钮/状态点或缺少旧 primitiveId 核对修复');
if (!iframeEditor.includes('pbAiPrepareSchematicModifyOperations') || !iframeEditor.includes('pbAiBindAppliedSchematicComponents')
	|| !iframeEditor.includes('PowerBudgetNodeId = node.id') || !iframeEditor.includes("node.dataset.status = 'pending'")
	|| !iframeEditor.includes('next.circuit = {') || !engineSource.includes('createdComponent')
	|| !engineSource.includes('properties[PROP.nodeId] = nodeId')
	|| !builtinSkillSources.some(source => source.includes('nodeId') && source.includes('待检测'))
	|| !agentPromptSource.includes('addComponent 操作里写上该节点的 nodeId'))
	failures.push('缺少 0.11.4 应用修改后绑定流程图节点并设为待检测的实现');
if (!iframeHtml.includes(`<span class="footer-shortcut">${JSON.parse(metaBytes.toString('utf8')).version}</span>`)
	|| !iframeEditor.includes('pbAiAppendModuleCard') || !iframeEditor.includes('pbApplyModuleCard')
	|| !code.includes('power-tree-ir') || !code.includes('PowerBudgetModuleId') || !code.includes('devicePins'))
	failures.push('0.12.0 缺少电气任务书或节点电路工作流');
if (!iframeEditor.includes('pbCoreSelectionBatch') || !iframeEditor.includes('pbMergeReselection') || !iframeEditor.includes('电源树和原理图') || !iframeEditor.includes('coreReselection') || !code.includes('overflowFrame') || !iframeEditor.includes('图框外'))
	failures.push('0.12.1 缺少核心选型重选或图框外避让放置');
if (!iframeHtml.includes('id="context-check-circuit"') || !iframeHtml.includes('id="pb-check-dialog"')
	|| !iframeEditor.includes('pbCheckAfterDrawing') || !iframeEditor.includes('pb-layout-template')
	|| !code.includes('routeCircuit') || !code.includes('circuitLayout') || !code.includes('checkNodeCircuits'))
	failures.push('0.13.0 缺少节点检查报告、模板或路由引擎');
const wrongPage = await context.powerBudgetHost.invoke('checkNodeCircuits', {
	context: { ...status.context, pageUuid: 'not-the-active-page' }, nodes: [{ id: 'isolated' }],
}).then(() => false, error => String(error).includes('检查目标已变化'));
if (!wrongPage)
	failures.push('节点检查没有阻止跨图页请求');
const treeIr = await context.powerBudgetHost.invoke('designBrief', {
	graph: { nodes: [{ id: 'src', role: 'positive', title: '5V', x: 1, y: 2 }, { id: 'load', role: 'process', title: 'MCU', x: 3, y: 4 }], edges: [{ from: 'src', to: 'load' }] },
	selectedNodeIds: ['load'],
});
if (treeIr.tasks[0]?.ports.inputs[0]?.net !== treeIr.rails[0]?.net || !treeIr.rails[0]?.net || 'x' in treeIr.nodes[0])
	failures.push('任务书端口与拓扑不一致或泄露画布坐标');
if (!iframeEditor.includes('function pbAiQuestionFromContent') || !iframeEditor.includes('function pbAiAppendQuestionCard')
	|| !iframeEditor.includes('function pbAiSetQuestionAnswered') || !iframeEditor.includes('powerbudget-question')
	|| !iframeEditor.includes('ai-question-submit') || !iframeEditor.includes('pbSendAiMessage(')
	|| !iframeCss.includes('.ai-question-card') || !iframeCss.includes('.ai-question-custom')
	|| !iframeCss.includes('.ai-question-progress') || !iframeCss.includes('.ai-question-prev')
	|| !iframeEditor.includes('ai-question-progress') || !iframeEditor.includes('ai-question-prev')
	|| !iframeEditor.includes('questions') || !code.includes('powerbudget-question') || !code.includes('allowCustom'))
	failures.push('缺少 Agent 结构化提问卡片、选项/自定义回答或提示接入');
if (!/\.signal-wire\s*\{[^}]*stroke-dasharray/.test(iframeCss))
	failures.push('信号图层导线未使用虚线样式');
if (!iframeHtml.includes('class="ai-welcome-brand"') || !iframeHtml.includes('class="ai-welcome-logo"')
	|| !iframeHtml.includes('板子设计第一步，先画电源树！')
	|| iframeHtml.includes('参考案例7，帮我绘制STM32的3.3V电源树。') || iframeHtml.includes('你好！我是预算助手')
	|| iframeHtml.includes('ai-capability-note') || iframeHtml.includes('suggestion-list')
	|| iframeEditor.includes('描述要绘制和修改的电源树，或评审当前电源树。'))
	failures.push('欢迎页应只展示 Logo 与「板子设计第一步，先画电源树！」');
if (!iframeEditor.includes('function pbPowerGroundContainedLoads') || !iframeEditor.includes('function pbPowerReturnLoadsForInput')
	|| !iframeEditor.includes('groupedClaimedLoads') || !iframeEditor.includes('hasGroupedTerm')
	|| !iframeEditor.includes('plannedGroupIds') || !iframeEditor.includes('insideGroundReturn'))
	failures.push('缺少地网络到负极的回流电流分组、独立负载去重或 ground → negative 支持');
if (!iframeHtml.includes('id="ai-new-chat"') || !iframeHtml.includes('id="ai-history-button"')
	|| !iframeHtml.includes('id="ai-history-modal"'))
	failures.push('缺少新对话 / 历史对话按钮或历史弹窗');
if (!iframeEditor.includes('function pbAiStartNewConversation') || !iframeEditor.includes('function pbAiRenderAiHistoryList')
	|| !iframeEditor.includes('aiGetHistory') || !iframeEditor.includes('aiSaveHistory'))
	failures.push('缺少历史对话读写与渲染逻辑');
if (!aiSource.includes('powerBudget.aiHistory.') || !iframeEditor.includes("aiGetHistory', { projectId")
	|| !iframeEditor.includes("aiSaveHistory', { projectId") || !iframeEditor.includes('pbAiPollProject')
	|| !iframeEditor.includes('pbAiRefreshProjectHistory({ openLatest: true })'))
	failures.push('历史对话未按 EDA 工程隔离或缺少最近会话自动打开逻辑');
if (!iframeHtml.includes('id="ai-copy-conversation-button"')
	|| !iframeHtml.includes('id="ai-edit-hint"') || !iframeHtml.includes('id="ai-edit-cancel"')
	|| !iframeHtml.includes('>复制会话</button>') || !iframeHtml.includes('>发送</button>')
	|| !iframeEditor.includes('function pbAiRegenerateReply') || !iframeEditor.includes('function pbAiAppendAssistantRegenerate')
	|| !iframeEditor.includes('assistant-message-regenerate') || !iframeEditor.includes('function pbAiCopyConversationMarkdown')
	|| !iframeEditor.includes('function pbAiBeginEditMessage') || !iframeEditor.includes('navigator.clipboard')
	|| !iframeEditor.includes('execCommand') || !iframeEditor.includes('function pbAiLoadUserProfile')
	|| !iframeEditor.includes('function pbAiCurrentUserDisplayName') || !iframeEditor.includes('user-message-name'))
	failures.push('缺少每轮重新生成 / 复制会话 / 修改输入功能');
if (iframeHtml.includes('id="ai-regenerate-button"') || iframeHtml.includes('id="ai-chat-actions"')
	|| iframeCss.includes('.ai-chat-actions'))
	failures.push('旧版全局重新生成/复制操作栏未移除');
if (!iframeCss.includes('.assistant-message-actions') || !iframeCss.includes('.assistant-message-regenerate')
	|| !iframeCss.includes('.chat-compose-actions') || !iframeCss.includes('.ai-compose-action')
	|| !iframeCss.includes('.user-message-edit') || !iframeCss.includes('.user-message-bubble'))
	failures.push('缺少会话操作按钮或用户消息编辑按钮样式');
if (iframeEditor.includes('inspector.hidden'))
	failures.push('打开或关闭 AI 面板时不应隐藏参数检查器');
if (!aiSource.includes('https://api.deepseek.com') || !aiSource.includes('deepseek-flash')
	|| !iframeEditor.includes("AI_DEFAULT_BASE_URL = 'https://api.deepseek.com'")
	|| !iframeEditor.includes("AI_DEFAULT_MODEL = 'deepseek-flash'"))
	failures.push('预算助手默认 API 地址或模型不正确');
if (!iframeCss.includes('.user-message-name') || !aiSource.includes('getAiUserProfile')
	|| !aiSource.includes('getUserInfo') || !aiSource.includes('isOfflineMode')
	|| !iframeEditor.includes('aiGetUserProfile'))
	failures.push('缺少用户昵称显示或离线回退逻辑');
if (!iframeHtml.includes('class="ai-welcome-brand"') || !iframeHtml.includes('class="ai-welcome-logo"')
	|| !iframeEditor.includes("head.className = 'assistant-message-head'") || !iframeEditor.includes("body.className = 'assistant-message-body'")
	|| !iframeHtml.includes('../images/logo.png') || !iframeEditor.includes("avatarImage.src = '../images/logo.png'"))
	failures.push('缺少预算助手 logo 头像或左侧正文消息结构');
if (!iframeCss.includes('.assistant-message-body') || !iframeCss.includes('.ai-context-select')
	|| !iframeCss.includes('flex-direction: column'))
	failures.push('缺少预算助手上下文或消息布局样式');
if (!iframeHtml.includes('./markdown-it.min.js') || !iframeEditor.includes('function pbAiSetAssistantContent')
	|| !iframeCss.includes('.ai-markdown'))
	failures.push('缺少 Markdown 渲染接入');
if (!fs.existsSync(path.join(root, 'iframe/markdown-it.min.js')))
	failures.push('缺少 Markdown 解析库文件');
if (!markdownBundle.includes('window.markdownit'))
	failures.push('Markdown 解析库未显式挂载 window.markdownit');
if (!buildUtils.includes('markdown-it.min.js') || !buildUtils.includes("file === `iframe/${script}`"))
	failures.push('打包时未内联 Markdown 解析库');
if (iframeCss.includes('../font/'))
	failures.push('界面字体仍引用打包的 font/ 文件');
const requiredSystemFonts = [
	'SourceHanSansCN-Normal',
	'SourceHanSansCN-Bold',
	'HarmonyOS_Sans_SC_Regular',
	'HarmonyOS_Sans_SC_Bold',
	'sans-serif',
];
if (!requiredSystemFonts.every(name => iframeCss.includes(name)))
	failures.push('界面字体的系统回退声明不完整');
for (const name of ['Microsoft YaHei', 'MicrosoftYaHei', '微软雅黑', 'msyh']) {
	if (iframeCss.includes(name) || pdfSource.includes(name))
		failures.push(`仍显式指定了微软雅黑字体：${name}`);
}
if (!ignoreRules.split(/\r?\n/).includes('/font/'))
	failures.push('font/ 目录未从扩展包排除');
if (!pdfSource.includes('sys_ClientUrl') || !pdfSource.includes('getDocumentsPath') || pdfSource.includes('getExtensionFile'))
	failures.push('PDF 字体加载未切换为系统字体');
if (!pdfSource.includes('signal: 0.35') || !pdfSource.includes('power: 1') || !pdfSource.includes('borderDashArray: dashed ? [8, 5] : undefined') || !pdfSource.includes('drawLayerLegend(') || !pdfSource.includes("label: '电源：'") || !pdfSource.includes("label: '信号：'") || !pdfSource.includes('flowchartPages: flow ? 1 : 0'))
	failures.push('PDF 流程图未按单页叠加日间外观导出（电源层实线 / 信号层虚线淡显）');
if (pdfSource.includes('电源层 100% · 信号层 35%') || pdfSource.includes('const layerLabel')
	|| iframeHtml.includes('电源层 100%') || iframeEditor.includes('信号层 35%'))
	failures.push('PDF 图例仍显示不应出现的图层百分比文字');
if (pdfSource.includes('drawSchematicBoardButton') || pdfSource.includes('SCHEMATIC_BOARD_BUTTON')
	|| !pdfSource.includes('schematicProjectLinkRect') || !pdfSource.includes('addBackToFlowLink')
	|| !pdfSource.includes('right - 348.921') || iframeEditor.includes("boardName: activeDocument.boardBinding?.boardName"))
	failures.push('PDF 原理图页应把返回链接放到项目名称单元格，且不再绘制左上角按钮');
if (/\.network-box\s*\{[^}]*stroke-dasharray/.test(iframeCss) || pdfSource.includes('borderDashArray: [6, 5]'))
	failures.push('地网络描边应改为实线，避免与信号层虚线冲突');
if (/\.network-resize-handle:hover\s*\{[^}]*fill-opacity/.test(iframeCss) || /\.network-resize-control\.is-selected\s+\.network-resize-handle\s*\{[^}]*fill-opacity/.test(iframeCss))
	failures.push('地网络缩放热区只应切换缩放光标，不应显示侧边高亮');
if (iframeHtml.includes('id="file-roundtrip"') || iframeHtml.includes('id="file-open-local"') || iframeHtml.includes('id="file-bind"'))
	failures.push('文件菜单仍包含应移除的项');
if (!iframeEditor.includes('tab-dirty'))
	failures.push('缺少未保存修改星标');
if (!iframeEditor.includes('event.code !== \'KeyS\''))
	failures.push('缺少 Ctrl+S 保存监听');
if (!iframeEditor.includes('async function pbSaveAllDocuments') || !iframeEditor.includes('options.silent')
	|| (iframeEditor.match(/void pbSaveAllDocuments\(\);/g) || []).length < 2
	|| !iframeHtml.includes('保存全部已编辑流程图'))
	failures.push('Ctrl+S 与文件菜单保存应共用批量保存全部已编辑流程图逻辑');
if (!iframeEditor.includes("diagram.addEventListener('dblclick'") || iframeEditor.includes('pbNodeDragMoved'))
	failures.push('节点跳转应为双击触发，且单击不应带跳转防误触状态');
if (!iframeEditor.includes("pbRequest('saveImportedFlow'"))
	failures.push('导入流程图绑定时未调用工程副本保存');
if (!iframeHtml.includes('class="ground-layer"') || !iframeHtml.includes('class="flow-layer"'))
	failures.push('缺少地网络/普通节点图层');
if (!iframeEditor.includes('function diagramNodeLayers') || !iframeEditor.includes("querySelector('.ground-layer')"))
	failures.push('缺少地网络层级处理');
const metaText = metaBytes.toString('utf8');
if (metaText.includes('bindCircuitToFlowMenu') || metaText.includes('绑定选中电路到流程图'))
	failures.push('EDA 原理图菜单仍包含绑定选中电路入口');
const bindSelectionButton = iframeHtml.match(/<button[^>]*id="pb-bind-selection"[^>]*>([\s\S]*?)<\/button>/);
if (!bindSelectionButton || !/绑定/.test(bindSelectionButton[1]) || bindSelectionButton[1].includes('<svg'))
	failures.push('紧凑栏绑定按钮应为文字“绑定”');
if (!iframeEditor.includes('const bound = pbFlowLinkedToCurrentBoard();') || !iframeEditor.includes("button.textContent = bound ? '断联' : '联动'"))
	failures.push('工程联动按钮未按状态显示联动/断联');
if (!iframeEditor.includes('function pbValidateCurrentDocumentBindings') || !iframeEditor.includes('function pbNodeCircuitCanJump')
	|| !iframeEditor.includes('function pbEnsureBoardForCircuit') || !iframeEditor.includes('function pbClearAllCircuitBindings')
	|| !iframeEditor.includes('该流程图绑定了其他板子，是否解绑？') || !iframeEditor.includes('该节点元件已消失！是否解绑？')
	|| !iframeEditor.includes('该节点发生变化，请确认！') || !iframeEditor.includes('validateCircuitBindings')
	|| !iframeEditor.includes('function pbCircuitChangedAccepted') || !iframeEditor.includes('acceptedMissingDesignators')
	|| !iframeEditor.includes('statusAutoFailed') || !iframeEditor.includes('function pbRestoreBindingStatusAfterRecovery')
	|| !iframeCss.includes('.status-option:disabled')
	|| !code.includes('validateCircuitBindings') || !code.includes('showConfirmationMessage'))
	failures.push('缺少板子级绑定校验、缺件自动不通过或解绑确认实现');
if (!iframeEditor.includes('pbBoundFlowcharts') || !iframeEditor.includes('startupRemove') || !iframeEditor.includes('张打开失败'))
	failures.push('缺少按文档联动或启动失败提示实现');
if (!iframeHtml.includes('id="flow-manager-modal"') || !iframeHtml.includes('id="flow-manager-open"'))
	failures.push('缺少流程图管理入口或弹窗');
if (!iframeCss.includes('#pb-expand { font-size: 12px; }'))
	failures.push('收起栏绑定/展开按钮字号未设为 12px');
if (!iframeCss.includes('#pb-collapse:active') || !iframeCss.includes('#pb-expand:active'))
	failures.push('展开/收起按钮缺少按下变暗反馈');
if (!iframeCss.includes('background: #3a3225') || !iframeCss.includes('border: 1px solid var(--accent)'))
	failures.push('收起栏绑定按钮未采用深底琥珀边框样式');
const metaJson = JSON.parse(metaText);
const headerMenuEntries = Object.values(metaJson.headerMenus || {}).flat();
if (!headerMenuEntries.length || headerMenuEntries.some(item => !Array.isArray(item.menuItems) || item.menuItems.length !== 1 || item.menuItems[0].registerFn !== 'openFlowEditor' || item.menuItems[0].title !== '启动电源预算'))
	failures.push('顶部菜单应通过「启动电源预算」子项打开');
if (headerMenuEntries.some(item => (item.menuItems || []).some(sub => sub.registerFn === 'about')))
	failures.push('顶部菜单仍包含关于入口');
if (!iframeHtml.includes('id="about-button"') || !iframeEditor.includes("pbRequest('about')"))
	failures.push('编辑器设置缺少关于按钮或未接入宿主 about');
if (iframeHtml.indexOf('id="pb-bind-selection"') > iframeHtml.indexOf('id="pb-expand"'))
	failures.push('紧凑栏绑定按钮应位于展开按钮左侧');
if (!iframeEditor.includes("document.querySelector('#pb-bind-selection')"))
	failures.push('缺少紧凑栏绑定按钮监听');
if (!iframeHtml.includes('id="pb-power-panel"') || !iframeHtml.includes('id="pb-power-section"'))
	failures.push('检查器缺少节点电源特性面板');
if (iframeHtml.indexOf('id="pb-power-section"') < iframeHtml.indexOf('id="inspector-properties"'))
	failures.push('节点电源特性面板应位于检查器属性区域内');
if (!iframeEditor.includes('function pbRenderPowerPanel') || !iframeEditor.includes('function pbPowerRequiredInputPower')
	|| !iframeEditor.includes('data-ground-input') || !iframeEditor.includes('groundResistances'))
	failures.push('缺少节点电源特性渲染或联动计算实现');
if (!iframeCss.includes('.pb-power-panel') || !iframeCss.includes('.pb-return-current'))
	failures.push('缺少节点电源特性样式');
if (!iframeEditor.includes('function pbPowerConductionMetrics') || !iframeEditor.includes('function pbPowerConductionLossForLoad')
	|| !iframeEditor.includes('线损功率（I²R）') || !iframeEditor.includes('输出功率（扣除线损）'))
	failures.push('缺少导通电阻自动功率链实现');
if (!iframeEditor.includes('const CONNECTION_GRID_STEP = 7.5') || !iframeEditor.includes('shape.isPointInFill'))
	failures.push('缺少半格坐标约束的连线锚点实现');
if (!iframeHtml.includes('id="pb-signal-section"') || !iframeHtml.includes('id="pb-signal-panel"') || !iframeHtml.includes('id="connection-direction-field"'))
	failures.push('连线属性缺少信号属性或方向字段');
if (iframeHtml.includes('id="connection-direction-hint"'))
	failures.push('电源层方向提示应移除');
if (!iframeHtml.includes('id="pcb-info"') || !iframeHtml.includes('id="pcb-layer-count"') || !iframeHtml.includes('id="pcb-inner-copper-field"') || !iframeHtml.includes('id="pcb-outer-copper"') || !iframeHtml.includes('id="pcb-material"')
	|| !iframeHtml.includes('id="pcb-min-trace-width"') || !iframeHtml.includes('id="pcb-min-trace-mil"') || !iframeHtml.includes('id="pcb-min-trace-mm"'))
	failures.push('缺少未选中时的 PCB 信息字段');
if (!iframeHtml.includes('id="pb-power-wire-section"') || !iframeHtml.includes('id="pb-power-wire-panel"'))
	failures.push('缺少电源层连线载流估算区域');
if (iframeHtml.includes('data-eda-view="agent"') || iframeHtml.includes('data-eda-view="schematic"'))
	failures.push('EDA 编辑器菜单仍包含已移除入口');
if (!iframeEditor.includes('pbRenderPcbInfo') || !iframeEditor.includes('pbWireAutoCurrent') || !iframeEditor.includes('traceWidth') || !iframeEditor.includes('pbNormalizePcbInfo'))
	failures.push('缺少 PCB 信息或电源线估算前端实现');
if (!iframeEditor.includes('PB_PCB_DEFAULT_MIN_TRACE_MIL = 6') || !iframeEditor.includes('pbMinTraceInputText')
	|| !iframeEditor.includes('pbPcbInfoClick') || !iframeEditor.includes('外层最低线宽') || !iframeEditor.includes('内层最低线宽')
	|| !iframeEditor.includes('minTraceMil') || iframeEditor.includes('外层建议'))
	failures.push('1.2.5 缺少最低线宽设置、单位切换或最低线宽文案');
if (!iframeEditor.includes('function pbNodeIsLoad') || !iframeEditor.includes('function pbSyncLoadMarker')
	|| !iframeEditor.includes('function pbLinkagePathFor') || !iframeEditor.includes('function pbApplyLinkageHover')
	|| !iframeEditor.includes('function pbUpdateLoadHoverFromPointer') || !iframeEditor.includes('pbLinkageHoverId')
	|| !iframeEditor.includes('pointermove\', pbUpdateLoadHoverFromPointer')
	|| !iframeEditor.includes('load-mark') || !iframeEditor.includes('is-linkage-path'))
	failures.push('1.2.6 缺少负载节点标记或悬停联动路径/状态实现');
if (!iframeCss.includes('.load-mark {') || !iframeCss.includes('.diagram.is-linkage-active')
	|| !iframeCss.includes('opacity: .85') || !iframeCss.includes('pb-linkage-flow') || !iframeCss.includes('transition: opacity .35s ease'))
	failures.push('1.2.6 缺少负载角标、85% 渐隐或导线流动样式');
if (!iframeCss.includes('.load-mark { fill: #e5a93c;') || iframeCss.includes('fill: #493b28 !important') || iframeCss.includes('fill: #3e3322 !important')
	|| !iframeEditor.includes('直接接在负载节点') || !iframeEditor.includes('有些连线直接从负载节点接到地网络或负极回流节点')
	|| !iframeCss.includes('animation: pb-linkage-flow 2.4s linear infinite'))
	failures.push('1.2.6 负载角标应为琥珀黄，深色高亮不得覆盖深色填充，并应识别负载直接接地线');
// 1.2.7: only clicking (selecting) a load starts the persistent flow animation; hovering only highlights.
if (!iframeEditor.includes('let pbLinkageSelectionPaths') || !iframeEditor.includes('function pbSyncLinkageSelection')
	|| !iframeEditor.includes("classList.toggle('is-linkage-flow', Boolean(basePath))")
	|| !iframeEditor.includes("wire.classList.add('is-linkage-flow')")
	|| !iframeEditor.includes('pbSyncLinkageSelection();'))
	failures.push('1.2.7 缺少点击选中负载触发持续电流流动的实现');
if (!iframeCss.includes('.wire.is-linkage-flow { stroke-dasharray: 10 8; animation: pb-linkage-flow 2.4s linear infinite; }')
	|| !iframeCss.includes('.diagram.is-linkage-active .wire.is-linkage-path { stroke: #d6a64f; stroke-width: 2.7; }')
	|| iframeCss.includes('.diagram.is-linkage-flow .wire.is-linkage-path')
	|| iframeCss.includes('.diagram.is-linkage-active .wire.is-linkage-path { stroke: #d6a64f; stroke-width: 2.7; stroke-dasharray'))
	failures.push('1.2.7 流动动画必须逐导线挂在选中路径的 is-linkage-flow 上，悬停路径不得被动画波及');
if (!iframeEditor.includes('is-linkage-keep') || !iframeCss.includes('.diagram.is-linkage-active .flow-node.is-linkage-keep')
	|| !iframeCss.includes('.diagram.is-linkage-active .wire.is-linkage-keep')
	|| !iframeEditor.includes("if (basePath?.nodeIds.has(id))") || !iframeEditor.includes("if (basePath?.edgeIds.has(wire.dataset.connectionId))"))
	failures.push('1.2.7 悬停态只用 is-linkage-keep 保持路径原样不去渐隐，金色高亮 is-linkage-path 只允许点击选中负载触发');
const traceWidthSource = fs.readFileSync(path.join(root, 'src/flow/trace-width.ts'), 'utf8');
if (!traceWidthSource.includes('DEFAULT_MIN_TRACE_WIDTH_MIL = 6') || !traceWidthSource.includes('minTraceMil')
	|| !traceWidthSource.includes('Math.max(pcbInfo.minTraceMil, width)'))
	failures.push('1.2.5 线宽计算未应用默认 6mil 最低线宽下限');
if (!iframeEditor.includes('connection-direction-field') || !iframeEditor.includes('wireLayer === \'power\''))
	failures.push('缺少电源层方向字段隐藏逻辑');
if (!iframeEditor.includes('function pbRenderSignalPanel') || !iframeEditor.includes('function pbSignalAutoInfo')
	|| !iframeEditor.includes('PB_SIGNAL_OPTIONS') || !iframeEditor.includes('data-signal-category'))
	failures.push('缺少信号连线属性渲染或自动电平实现');
if (!iframeCss.includes('.pb-signal-panel') || !iframeCss.includes('.connection-mode-button:disabled'))
	failures.push('缺少信号连线属性或单向模式禁用样式');
if (!iframeEditor.includes('processLoad: true'))
	failures.push('处理节点默认负载模式未改为勾选');
if (!iframeEditor.includes('电源层仅支持单向连线'))
	failures.push('缺少电源层仅支持单向连线的限制');
if (!iframeHtml.includes('id="node-summary"') || !iframeHtml.includes('id="node-location-value"') || !iframeHtml.includes('id="selected-node-type"') || !iframeHtml.includes('位于：'))
	failures.push('检查器缺少只读节点摘要或自动网络位置');
if (iframeHtml.includes('id="node-type"') || iframeHtml.includes('id="pb-designator"') || iframeHtml.includes('id="pb-device"')
	|| iframeHtml.includes('id="pb-vin"') || iframeHtml.includes('id="pb-vout"') || iframeHtml.includes('id="pb-gnd"') || iframeHtml.includes('edit-name'))
	failures.push('节点属性/网络绑定输入框或重命名铅笔未从检查器移除');
if (!iframeEditor.includes('function pbRenderNodeLocation') || !iframeEditor.includes('function pbNodeLocationNetworks')
	|| !iframeEditor.includes('function pbGroundNetworkName') || !iframeEditor.includes('pbRenderNodeLocation();'))
	failures.push('缺少节点网络位置自动识别或拖动刷新实现');
if (!iframeCss.includes('.node-summary') || !iframeCss.includes('.node-location'))
	failures.push('缺少节点摘要或自动网络位置样式');
if (!iframeEditor.includes('schematicUuid: circuit.schematicUuid') || !iframeEditor.includes('pageUuid: circuit.pageUuid'))
	failures.push('绑定预览/定位未传递跨原理图 UUID');
if (!code.includes('getCurrentDocumentInfo') || !code.includes('getActiveSchematicContext'))
	failures.push('缺少当前激活原理图页识别');

// 每个网络符号都必须落在对应导线的端点上，这是实测得出的连通性前提
for (const flag of flags) {
	const endpoint = wires.find((wire) => {
		const line = wire.options.line;
		const last = line[line.length - 1];
		return last[0] === flag.options.x && last[1] === flag.options.y;
	});
	if (!endpoint)
		failures.push(`网络符号 ${flag.options.net} 没有落在导线端点上`);
}

// generateFromFlow：调用方传入的图缺 power 时，回写已有节点应保留存储中的规格
await exported.powerBudgetGenerate({
	nodes: [{ id: 'rich-1', role: 'positive', title: 'A', x: 10, y: 10 }],
	edges: [],
});
const generatedStored = await exported.powerBudgetGetFlow();
const generatedPower = generatedStored.graph?.nodes.find(node => node.id === 'rich-1')?.power;
if (!generatedPower || generatedPower.maxPower !== 36 || generatedPower.groundResistances?.['rich-2'] !== 0.02)
	failures.push('generate 回写时未保留已有节点电源规格');

// 信号连线属性：merge / replace 未携带 signal 时保留原属性
await exported.powerBudgetApplyFlow({
	nodes: [
		{ id: 'sig-1', role: 'process', title: 'S', x: 10, y: 10 },
		{ id: 'sig-2', role: 'process', title: 'T', x: 200, y: 10 },
	],
	edges: [{
		id: 'c-sig',
		from: 'sig-1',
		to: 'sig-2',
		layer: 'signal',
		direction: 'one-way',
		signal: { protocol: 'can', level: 3.3 },
	}],
}, { mode: 'replace' });
await exported.powerBudgetApplyFlow({
	nodes: [],
	edges: [{ id: 'c-sig', from: 'sig-1', to: 'sig-2', layer: 'signal', direction: 'two-way' }],
}, { mode: 'merge' });
let signalStoredFlow = await exported.powerBudgetGetFlow();
let preservedSignalEdge = signalStoredFlow.graph?.edges.find(edge => edge.id === 'c-sig');
if (!preservedSignalEdge || preservedSignalEdge.signal?.protocol !== 'can' || preservedSignalEdge.signal?.level !== 3.3
	|| preservedSignalEdge.direction !== 'two-way')
	failures.push('merge 更新连线时未保留信号属性');
await exported.powerBudgetApplyFlow({
	nodes: [
		{ id: 'sig-1', role: 'process', title: 'S', x: 10, y: 10 },
		{ id: 'sig-2', role: 'process', title: 'T', x: 200, y: 10 },
	],
	edges: [{ id: 'c-sig', from: 'sig-1', to: 'sig-2', layer: 'signal', direction: 'one-way' }],
}, { mode: 'replace' });
signalStoredFlow = await exported.powerBudgetGetFlow();
preservedSignalEdge = signalStoredFlow.graph?.edges.find(edge => edge.id === 'c-sig');
if (!preservedSignalEdge || preservedSignalEdge.signal?.protocol !== 'can' || preservedSignalEdge.signal?.level !== 3.3)
	failures.push('replace 更新连线时未保留信号属性');
await exported.powerBudgetGenerate({
	nodes: [
		{ id: 'sig-1', role: 'process', title: 'S', x: 10, y: 10 },
		{ id: 'sig-2', role: 'process', title: 'T', x: 200, y: 10 },
	],
	edges: [{ id: 'c-sig', from: 'sig-1', to: 'sig-2', layer: 'signal', direction: 'one-way' }],
});
signalStoredFlow = await exported.powerBudgetGetFlow();
preservedSignalEdge = signalStoredFlow.graph?.edges.find(edge => edge.id === 'c-sig');
if (!preservedSignalEdge || preservedSignalEdge.signal?.protocol !== 'can' || preservedSignalEdge.signal?.level !== 3.3)
	failures.push('generate 回写时未保留信号连线属性');

// readFlowFromSchematic：从原理图回读器件节点时按 id 保留已保存的电源规格与信号连线
await exported.powerBudgetApplyFlow({
	nodes: [
		{
			id: 'sync-1',
			role: 'convert',
			title: '同步节点',
			x: 100,
			y: 100,
			binding: {
				name: 'SYNC-REG',
				libraryUuid: 'lib-sync',
				designator: 'U9',
				vin: 'VIN_SYNC',
				vout: 'VOUT_SYNC',
				gndNet: 'GND',
				circuit: {
					primitiveIds: ['prim-sync'],
					designators: ['U9'],
					count: 1,
					schematicUuid: 'sch-2',
					schematicName: 'Schematic1_2',
					pageUuid: 'page-2',
					pageName: 'P1',
				},
			},
			power: { outputConstant: true, outputVoltage: 5, outputCurrent: 2, maxPower: 12 },
		},
		{
			id: 'sync-2',
			role: 'process',
			title: '同步从机',
			x: 300,
			y: 100,
			binding: { name: 'SYNC-SLAVE', libraryUuid: 'lib-sync', designator: 'U10', vin: 'VOUT_SYNC', gndNet: 'GND' },
		},
	],
	edges: [{
		id: 'c-sync-signal',
		from: 'sync-1',
		to: 'sync-2',
		layer: 'signal',
		direction: 'two-way',
		signal: { protocol: 'uart', level: 3.3 },
	}],
}, { mode: 'replace' });
eda.sch_PrimitiveComponent.getAll = async () => [
	{
		getState_OtherProperty: () => ({
			PowerBudgetNodeId: 'sync-1',
			PowerBudgetRole: 'convert',
			PowerBudgetTitle: '同步节点',
			PowerBudgetVin: 'VIN_SYNC',
			PowerBudgetVout: 'VOUT_SYNC',
			PowerBudgetGnd: 'GND',
		}),
		getState_X: () => 1300,
		getState_Y: () => 1000,
		getState_Designator: () => 'U9',
		getState_Name: () => 'SYNC-REG',
		getState_PrimitiveId: () => 'prim-sync',
	},
	{
		getState_OtherProperty: () => ({
			PowerBudgetNodeId: 'sync-2',
			PowerBudgetRole: 'process',
			PowerBudgetTitle: '同步从机',
			PowerBudgetVin: 'VOUT_SYNC',
			PowerBudgetGnd: 'GND',
		}),
		getState_X: () => 1600,
		getState_Y: () => 1100,
		getState_Designator: () => 'U10',
		getState_Name: () => 'SYNC-SLAVE',
		getState_PrimitiveId: () => 'prim-sync-2',
	},
];
const syncedFlow = await exported.powerBudgetSync();
const syncedPower = syncedFlow.nodes.find(node => node.id === 'sync-1')?.power;
if (!syncedPower || syncedPower.maxPower !== 12 || syncedPower.outputVoltage !== 5)
	failures.push('从原理图回读时未保留节点电源规格');
const syncedCircuit = syncedFlow.nodes.find(node => node.id === 'sync-1')?.binding?.circuit;
if (!syncedCircuit || syncedCircuit.pageUuid !== 'page-2' || syncedCircuit.schematicUuid !== 'sch-2')
	failures.push('从原理图回读时未保留节点关联电路绑定');
const syncedSignal = syncedFlow.edges.find(edge => edge.id === 'c-sync-signal');
if (!syncedSignal || syncedSignal.layer !== 'signal' || syncedSignal.direction !== 'two-way'
	|| syncedSignal.signal?.protocol !== 'uart' || syncedSignal.signal?.level !== 3.3)
	failures.push('从原理图回读时未保留信号连线属性');
if (!syncedFlow.edges.some(edge => edge.layer === 'power' && edge.from === 'sync-1' && edge.to === 'sync-2'))
	failures.push('从原理图回读时未保留同端点的电源连线');

// 0.7.0：原理图快照读取（引脚/网络/导线/网络标记）与 Source API 修改操作。
const snapshotParts = [
	{
		getState_PrimitiveId: () => 'part-u1',
		getState_Designator: () => 'U1',
		getState_Name: () => 'AMS1117-3.3',
		getState_Component: () => ({ libraryUuid: 'lib-reg', uuid: 'sym-reg', name: 'AMS1117-3.3' }),
		getState_X: () => 1000,
		getState_Y: () => 800,
		getState_Rotation: () => 0,
		getState_Mirror: () => false,
		getState_SubPartName: () => undefined,
		getState_OtherProperty: () => ({ Value: '3.3V' }),
		getAllPins: async () => [
			{ getState_PrimitiveId: () => 'pin-u1-1', getState_PinNumber: () => '1', getState_PinName: () => 'VIN', getState_X: () => 900, getState_Y: () => 800, getState_NoConnected: () => false },
			{ getState_PrimitiveId: () => 'pin-u1-2', getState_PinNumber: () => '2', getState_PinName: () => 'VOUT', getState_X: () => 1100, getState_Y: () => 800, getState_NoConnected: () => false },
		],
	},
	{
		getState_PrimitiveId: () => 'part-r3',
		getState_Designator: () => 'R3',
		getState_Name: () => '10k',
		getState_Component: () => ({ libraryUuid: 'lib-res', uuid: 'sym-res', name: '10k' }),
		getState_X: () => 1200,
		getState_Y: () => 700,
		getState_Rotation: () => 90,
		getState_Mirror: () => false,
		getState_SubPartName: () => undefined,
		getState_OtherProperty: () => ({ Value: '10k' }),
		getAllPins: async () => [
			{ getState_PrimitiveId: () => 'pin-r3-1', getState_PinNumber: () => '1', getState_PinName: () => '1', getState_X: () => 1200, getState_Y: () => 650, getState_NoConnected: () => false },
			{ getState_PrimitiveId: () => 'pin-r3-2', getState_PinNumber: () => '2', getState_PinName: () => '2', getState_X: () => 1200, getState_Y: () => 750, getState_NoConnected: () => false },
		],
	},
];
const snapshotFlags = [{
	getState_PrimitiveId: () => 'flag-1',
	getState_Name: () => 'GND',
	getState_Net: () => 'GND',
	getState_Designator: () => '',
	getState_ComponentType: () => 'netflag',
	getState_X: () => 1250,
	getState_Y: () => 950,
	getState_Rotation: () => 0,
}];
// 1.3.3：网络端口通过 getAll('netport') 单独读取；未列出端口时必须返回空数组，不能把器件/网络符号当作端口。
const snapshotNetPorts = [];
eda.sch_PrimitiveComponent.getAll = async (type) => type === 'netflag' ? snapshotFlags : type === 'netport' ? snapshotNetPorts : type === 'sheet' ? [] : snapshotParts;
eda.sch_PrimitiveWire = {
	getAll: async () => [{
		getState_PrimitiveId: () => 'wire-1',
		getState_Line: () => [[900, 800], [850, 800]],
		getState_Net: () => 'VIN_5V',
	}],
};
eda.sch_Netlist.getNetlist = async () => JSON.stringify({
	components: {
		c1: { props: { Designator: 'U1' }, pinInfoMap: { 1: { net: 'VIN_5V' }, 2: { net: 'VOUT_3V3' } } },
		c2: { props: { Designator: 'R3' }, pinInfoMap: { 1: { net: 'VOUT_3V3' }, 2: { net: 'GND' } } },
	},
});
const snapshot = await exported.powerBudgetReadSchematicSnapshot();
// 0.13：通过打包后的真实桥接服务检查同一份模拟网表。仅一处错误属于该节点。
const checkContext = await context.powerBudgetHost.invoke('context');
snapshotParts[0].getState_Symbol = () => ({ uuid: 'sym-reg', libraryUuid: 'lib-reg' });
eda.sch_Drc = { check: async () => [{ type: 'warn', rule: 'OTHER', primitives: [{ primitiveId: 'part-r3' }] }] };
const checkPart = { id: 'core', primitiveId: 'part-u1', role: 'primary', name: 'AMS1117-3.3', supplierId: 'C2891839', designator: 'U1', symbolUuid: 'sym-reg', symbolLibraryUuid: 'lib-reg' };
const [mismatch] = await context.powerBudgetHost.invoke('checkNodeCircuits', {
	context: checkContext,
	nodes: [{ id: 'reg', binding: { circuit: {
		...checkContext, primitiveIds: ['part-u1'], moduleComplete: true, moduleParts: [checkPart], expectedParts: [checkPart],
		expectedNets: [{ name: 'VIN_5V', pins: ['core.1'] }, { name: 'WRONG_NET', pins: ['core.2'] }],
	} } }],
});
if (mismatch.status !== 'error' || mismatch.pins.matched !== 1 || mismatch.drc.warnings !== 1
	|| mismatch.issues.length !== 1 || mismatch.issues[0].pin !== '2' || mismatch.issues[0].actual !== 'VOUT_3V3')
	failures.push(`打包后的网表复核未定位预期错连：${JSON.stringify(mismatch)}`);
const snapshotU1 = snapshot.components.find(component => component.designator === 'U1');
if (snapshot.componentCount !== 2 || snapshot.wireCount !== 1 || snapshot.netFlagCount !== 1
	|| !snapshotU1 || snapshotU1.name !== 'AMS1117-3.3' || snapshotU1.libraryUuid !== 'lib-reg'
	|| snapshotU1.properties?.Value !== '3.3V' || snapshotU1.pins?.length !== 2
	|| snapshotU1.pins.find(pin => pin.pinNumber === '1')?.net !== 'VIN_5V'
	|| snapshot.components.find(component => component.designator === 'R3')?.rotation !== 90
	|| snapshot.wires[0]?.net !== 'VIN_5V' || snapshot.wires[0]?.line?.[0]?.[0] !== 900
	|| snapshot.netFlags[0]?.net !== 'GND' || snapshot.netFlags[0]?.primitiveId !== 'flag-1')
	failures.push('原理图快照未返回完整的器件/引脚/网络/导线/网络标记');
if ((snapshot.netPorts?.length ?? 0) !== 0 || (snapshot.netPortCount ?? 0) !== 0)
	failures.push('原理图快照 mock 的 getAll("netport") 应返回空数组，不能把器件或网络符号计入网络端口');
if (snapshot.page?.width !== 1655 || snapshot.page?.height !== 1170 || snapshot.page?.source !== 'title-block'
	|| snapshot.page?.coordinateSystem !== 'y-up' || snapshot.page?.usable?.minY <= snapshot.page?.minY
	|| snapshot.page?.usable?.maxY >= snapshot.page?.maxY
	|| snapshot.page?.usable?.minX <= snapshot.page?.minX || snapshot.page?.usable?.maxX >= snapshot.page?.maxX)
	failures.push('原理图快照未返回当前图框尺寸/安全放置区/坐标方向');

const snapshotSourceCalls = [];
eda.sch_SourcePrimitiveComponent.get = async (options) => {
	snapshotSourceCalls.push({ type: 'component.get', options });
	if (options.designator === 'U1')
		return { ok: true, value: { primitiveId: 'part-u1', designator: 'U1' } };
	if (options.designator === 'R3')
		return { ok: true, value: { primitiveId: 'part-r3', designator: 'R3' } };
	return { ok: true, value: null };
};
eda.sch_SourcePrimitiveComponent.update = async (options) => {
	snapshotSourceCalls.push({ type: 'component.update', options });
	return { ok: true, value: { primitiveId: options.primitiveId, designator: options.designator || 'U1' } };
};
eda.sch_SourcePrimitiveComponent.replace = async (options) => {
	snapshotSourceCalls.push({ type: 'component.replace', options });
	return { ok: true, value: { primitiveId: options.primitiveId } };
};
eda.sch_SourcePrimitiveComponent.remove = async (options) => {
	snapshotSourceCalls.push({ type: 'component.remove', options });
	return { ok: true, value: { primitiveId: options.primitiveId, removedWires: 1 } };
};
eda.sch_SourcePrimitiveComponent.removeNetFlag = async (options) => {
	snapshotSourceCalls.push({ type: 'netFlag.remove', options });
	return { ok: true, value: { primitiveId: options.primitiveId } };
};
eda.sch_SourcePrimitiveWire.remove = async (options) => {
	snapshotSourceCalls.push({ type: 'wire.remove', options });
	return { ok: true, value: { primitiveId: options.primitiveId } };
};
const modifyOperations = [
	{ op: 'updateComponent', designator: 'U1', newDesignator: 'U1B', properties: { Value: '3.3V' } },
	{ op: 'replaceComponent', designator: 'R3', libraryUuid: 'lib-res2', name: '1k' },
	{ op: 'removeComponent', designator: 'R3', withWires: true },
	{ op: 'addComponent', designator: 'U2', libraryUuid: 'lib-reg', name: 'AMS1117-1.8', x: 1400, y: 900, rotation: 90, properties: { Value: '1.8V' } },
	{ op: 'addWire', line: [[100, 100], [200, 100]], net: 'VOUT_1V8' },
	{ op: 'removeWire', primitiveId: 'wire-1' },
	{ op: 'addNetFlag', type: 'Ground', net: 'GND', x: 1300, y: 950 },
	{ op: 'removeNetFlag', primitiveId: 'flag-1' },
];
const sourceCallStart = calls.length;
const modified = await exported.powerBudgetApplySchematicOperations(modifyOperations);
const operationCalls = calls.slice(sourceCallStart);
const updateCall = snapshotSourceCalls.find(call => call.type === 'component.update');
const replaceCall = snapshotSourceCalls.find(call => call.type === 'component.replace');
const removeCall = snapshotSourceCalls.find(call => call.type === 'component.remove');
const addCall = operationCalls.find(call => call.type === 'component.add' && call.options.designator === 'U2');
const addWireCall = operationCalls.find(call => call.type === 'wire.add' && call.options.net === 'VOUT_1V8');
const removeWireCall = snapshotSourceCalls.find(call => call.type === 'wire.remove');
const addFlagCall = operationCalls.find(call => call.type === 'netFlag.add' && call.options.net === 'GND' && call.options.x === 1300);
const removeFlagCall = snapshotSourceCalls.find(call => call.type === 'netFlag.remove');
if (!modified.ok || modified.applied !== 8 || modified.failed !== 0
	|| !updateCall || updateCall.options.primitiveId !== 'part-u1' || updateCall.options.designator !== 'U1B'
	|| updateCall.options.properties?.Value !== '3.3V'
	|| !replaceCall || replaceCall.options.name !== '1k' || replaceCall.options.libraryUuid !== 'lib-res2'
	|| !removeCall || removeCall.options.primitiveId !== 'part-r3' || removeCall.options.withWires !== true
	|| !addCall || addCall.options.x !== 1400 || addCall.options.rotation !== 90
	|| !addWireCall || !removeWireCall || !addFlagCall || !removeFlagCall
	|| !modified.warnings.some(warning => warning.includes('位号'))
	|| !modified.warnings.some(warning => warning.includes('导线组')))
	failures.push('原理图修改未按 Source API 执行 update/replace/remove/add/wire/netFlag 操作');
const wireRemoveCountBeforeFailure = snapshotSourceCalls.filter(call => call.type === 'wire.remove').length;
const failedOperations = await exported.powerBudgetApplySchematicOperations([
	{ op: 'updateComponent', designator: 'NO-SUCH', x: 10 },
	{ op: 'removeWire', primitiveId: 'wire-never' },
]);
if (failedOperations.ok || failedOperations.applied !== 0 || failedOperations.failed !== 1
	|| failedOperations.results[0]?.ok !== false
	|| snapshotSourceCalls.filter(call => call.type === 'wire.remove').length !== wireRemoveCountBeforeFailure)
	failures.push('原理图修改遇到失败时应停止后续操作并返回失败结果');

const sampleDir = path.join(root, 'sample');
const sampleFiles = fs.existsSync(sampleDir) ? fs.readdirSync(sampleDir).filter(name => name.endsWith('.powerbudget.json')) : [];
if (sampleFiles.length < 7 || !fs.existsSync(path.join(sampleDir, 'README.md'))
	|| !fs.existsSync(path.join(root, 'docs/power-tree-modeling.md')))
	failures.push('缺少 0.6 电源树示例或建模文档');
const expectedSampleFiles = [
	'01-5V电机与单片机.powerbudget.json',
	'02-STM32-5V转3.3V.powerbudget.json',
	'03-2400W-ACDC电源树.powerbudget.json',
	'04-PMIC多路供电.powerbudget.json',
	'05-小车电源树.powerbudget.json',
	'06-具身智能48V多路降压.powerbudget.json',
	'07-全3.3V模块供电.powerbudget.json',
];
if (expectedSampleFiles.some(name => !sampleFiles.includes(name)))
	failures.push('电源树示例缺少中文命名的文件');
const sampleReadme = fs.readFileSync(path.join(sampleDir, 'README.md'), 'utf8');
if (!sampleReadme.includes('| 文件 | 标题 | 演示重点 |') || sampleReadme.includes('对应截图') || sampleReadme.includes('截图'))
	failures.push('sample/README 不应再引用未随仓库提供的截图');
const samples = await context.powerBudgetHost.invoke('getFlowSamples');
if (!Array.isArray(samples) || samples.length !== 7
	|| !expectedSampleFiles.every(name => samples.some(sample => sample.filename === name))
	|| samples.some(sample => !sample.title || !Array.isArray(sample.payload?.graph?.nodes) || !sample.payload.graph.nodes.length))
	failures.push('宿主 getFlowSamples 未返回 7 个中文命名的内置案例');
const all3v3Sample = samples.find(sample => sample.filename === '07-全3.3V模块供电.powerbudget.json');
if (!all3v3Sample || all3v3Sample.payload.graph.nodes.length !== 14
	|| all3v3Sample.payload.graph.edges.length !== 12
	|| !all3v3Sample.payload.graph.edges.some(edge => edge.layer === 'power' && edge.from === 'gnd' && edge.to === 'neg')
	|| all3v3Sample.payload.graph.nodes.filter(node => node.role === 'ground').length !== 1
	|| all3v3Sample.payload.graph.nodes.filter(node => node.role === 'process' && node.power?.processLoad).length !== 8)
	failures.push('全 3.3V 模块供电样例缺少 14 节点 / 8 负载 / GND → 负极回流汇总结构');
const importStart = iframeEditor.indexOf('function pbImportFlow(');
const importEnd = iframeEditor.indexOf('本地文件与工程绑定', importStart);
const importBlock = importStart >= 0 ? iframeEditor.slice(importStart, importEnd > importStart ? importEnd : importStart + 2600) : '';
if (!importBlock.includes('pbOpenFlowPayload(payload, null, pbFlowTitleFromPath')
	|| !importBlock.includes('已导入到新标签页')
	|| importBlock.includes('startupRemove')
	|| importBlock.includes('pbApplyGraph(graph, payload.document)'))
	failures.push('导入流程图必须打开到独立标签槽位，不能覆盖当前画布或解除当前联动');

// 0.14.0 数据手册面板与只读子智能体
if (!iframeHtml.includes('id="ai-design-datasheets"')
	|| !iframeHtml.includes('<script src="./pdf-reader.js"></script>')
	|| !iframeHtml.includes('<script src="./datasheet-panel.js"></script>')
	|| !iframeEditor.includes('function pbOpenDatasheetPanel') || !iframeEditor.includes('pbDatasheetPanelDevices')
	|| !iframeEditor.includes('pbOpenDatasheetPanel(item)') || !iframeEditor.includes('function pbAiDesignReferences')
	|| !iframeEditor.includes('function pbAiPrefillAssistantDraft')
	|| !iframeEditor.includes('document.querySelector(\'dialog[open]\')')
	|| !iframeCss.includes('.pb-ds') || !iframeCss.includes('.pb-ds-card') || !iframeCss.includes('.ai-design-references'))
	failures.push('0.14.0 缺少数据手册面板入口、脚本标签、证据展示或对话框快捷键防护');
if (!datasheetPanelSource.includes('window.pbDatasheetPanel')
	|| !datasheetPanelSource.includes('pbPdfReader.open') || !datasheetPanelSource.includes('allowAi')
	|| !datasheetPanelSource.includes('20 MiB') || !datasheetPanelSource.includes('enterReaderWindow')
	|| !datasheetPanelSource.includes('pb-ds-reader')
	|| datasheetPanelSource.includes('识别参考电路') || datasheetPanelSource.includes('自动搜索候选')
	|| datasheetPanelSource.includes('知识档案') || datasheetPanelSource.includes('视觉模型配置'))
	failures.push('1.2.0 数据手册面板应移除手动截取功能并支持 PDF 阅读模式');
if (!datasheetPanelSource.includes('class="primary-button" id="pb-ds-reader-mode"')
	|| !datasheetPanelSource.includes('class="primary-button pb-ds-reader-expand"')
	|| !iframeCss.includes('.pb-ds-scope #pb-ds-reader-mode')
	|| !iframeCss.includes('.pb-ds-viewer { display: flex; flex-direction: column;')
	|| !iframeCss.includes('width: min(1120px, calc(100vw - 24px))')
	|| datasheetPanelSource.includes('id="pb-ds-reader-mode" title="缩小为 600×425 的 PDF 阅读窗口，可边看手册边改原理图" disabled')
	|| !datasheetPanelSource.includes('function setReaderZoom') || !datasheetPanelSource.includes('--pb-reader-zoom'))
	failures.push('1.2.0 阅读模式入口应右对齐并使用主题主色，文档 PDF 应单列居中铺满');
if (!datasheetPanelSource.includes('function readerAnchorAt') || !datasheetPanelSource.includes('function keepReaderAnchor')
	|| !datasheetPanelSource.includes('>⌕</button>')
	|| !iframeCss.includes('min-height: 360px; background: var(--soft-bg); }'))
	failures.push('1.2.1 PDF 阅读模式缩放应跟随鼠标位置，阅读背景应使用主题色且搜索图标为 ⌕');
if (!datasheetPanelSource.includes('id="pb-ds-doc-scroll"') || !datasheetPanelSource.includes('id="pb-ds-doc-pages"')
	|| !datasheetPanelSource.includes('function renderDocPages') || !datasheetPanelSource.includes('function syncDocScroll')
	|| !datasheetPanelSource.includes('function loadDocPage') || !datasheetPanelSource.includes('function setDocZoom')
	|| !datasheetPanelSource.includes('function docAnchorAt') || !datasheetPanelSource.includes('is-doc-view')
	|| datasheetPanelSource.includes('id="pb-ds-page-img"')
	|| !iframeCss.includes('.pb-ds.is-doc-view { height: calc(100vh - 24px); overflow: hidden; }')
	|| !iframeCss.includes('--pb-doc-zoom')
	|| !datasheetPanelSource.includes('function bindRightDragPan')
	|| !datasheetPanelSource.includes(".classList.toggle('is-pan-ready'")
	|| !iframeCss.includes('.pb-ds-reader-scroll.is-panning'))
	failures.push('1.2.4 PDF 文档查看页应使用连续滚动、相邻页加载、Ctrl+滚轮鼠标锚点缩放与右键拖动平移，并增大查看面积');
if (!datasheetPanelSource.includes('preferredLibraryDatasheetUrl')
	|| !datasheetPanelSource.includes("action: 'deleteSaved'")
	|| !datasheetPanelSource.includes('pb-ds-card-file')
	|| !datasheetPanelSource.includes('全部已保存手册 · ${state.savedLoaded')
	|| !fs.readFileSync(path.join(root, 'src/flow/datasheet-host.ts'), 'utf8').includes("case 'deleteSaved'")
	|| !fs.readFileSync(path.join(root, 'src/flow/datasheet-host.ts'), 'utf8').includes('projectName: names.get(meta.projectId)'))
	failures.push('1.2.4 查看全部手册应显示器件/编号/工程名，支持删除并保留手册文件名行');
if (!datasheetPanelSource.includes('id="pb-ds-search-query"') || !datasheetPanelSource.includes('id="pb-ds-search"')
	|| !datasheetPanelSource.includes('当前无数据手册') || !datasheetPanelSource.includes('function importLibraryCandidate')
	|| !datasheetPanelSource.includes('function searchDatasheets') || !datasheetPanelSource.includes('function searchReaderManuals')
	|| datasheetPanelSource.includes('pb-ds-agent-enabled') || datasheetPanelSource.includes('pb-ds-custom-model')
	|| datasheetPanelSource.includes('pb-ds-custom-supplier') || datasheetPanelSource.includes('pb-ds-revision')
	|| datasheetPanelSource.includes('pb-ds-import-file') || datasheetPanelSource.includes('pb-ds-library')
	|| datasheetPanelSource.includes('pb-ds-url') || datasheetPanelSource.includes('pb-ds-download')
	|| datasheetPanelSource.includes('pb-ds-open-url') || datasheetPanelSource.includes('启用只读资料子智能体'))
	failures.push('1.2.2 数据手册应只保留立创库搜索框/搜索按钮，支持 C 编号与模糊搜索、无原理图提示');
if (!iframeEditor.includes('datasheetAgentEnabled: true') || iframeEditor.includes('pbDatasheetAgentEnabled')
	|| iframeEditor.includes('onAgentChange'))
	failures.push('1.2.2 应默认允许 Agent 读取数据手册并移除开关参数');
const pdfReaderSource = fs.readFileSync(path.join(root, 'iframe/pdf-reader.js'), 'utf8');
if (pdfReaderSource.includes('doc.getPermissions()') || !pdfReaderSource.includes('PasswordException')
	|| !pdfReaderSource.includes('这份 PDF 需要密码才能打开'))
	failures.push('1.2.3 应允许空密码可打开的只读加密 PDF，仅拒绝需要用户密码的 PDF');
if (!datasheetPanelSource.includes('function showLibraryFallback') || !datasheetPanelSource.includes('function candidateBrowserUrls')
	|| !datasheetPanelSource.includes('function openCandidateBrowser') || !datasheetPanelSource.includes('function importLocalDatasheet')
	|| !datasheetPanelSource.includes('function importReaderLocalPdf') || !datasheetPanelSource.includes('id="pb-ds-local-file"')
	|| !datasheetPanelSource.includes('www.lcsc.com/product-detail/') || !datasheetPanelSource.includes('浏览器地址（打开后下载 PDF）')
	|| !datasheetPanelSource.includes("action: 'openManual'"))
	failures.push('1.2.3 下载失败后应显示浏览器地址并支持本地 PDF 导入回退');
if (!datasheetPanelSource.includes('id="pb-ds-import-pdf"') || !datasheetPanelSource.includes('id="pb-ds-import-choice"')
	|| !datasheetPanelSource.includes('id="pb-ds-import-target-new"') || !datasheetPanelSource.includes('function openImportChoice')
	|| !datasheetPanelSource.includes('onStandaloneDevice')
	|| !iframeEditor.includes('PB_STANDALONE_DATASHEET_KEY') || !iframeEditor.includes('function pbRegisterStandaloneDatasheetDevice')
	|| !iframeEditor.includes('datasheetDevices: pbStandaloneDatasheetDevices()')
	|| !fs.readFileSync(path.join(root, 'src/flow/datasheet-agent.ts'), 'utf8').includes('raw?.datasheetDevices'))
	failures.push('1.2.3 应支持导入PDF到当前器件或新建独立器件，并让独立器件进入 Agent 白名单');
if (!datasheetPanelSource.includes('function bindManualCard') || !datasheetPanelSource.includes('dblclick')
	|| !datasheetPanelSource.includes('单击查看数据手册；双击直接进入 PDF 阅读模式')
	|| !datasheetPanelSource.includes('async function enterReaderMode(targetMeta = null, options = {})')
	|| !datasheetPanelSource.includes('MANUAL_CARD_CLICK_DELAY = 500')
	|| !datasheetPanelSource.includes('MANUAL_CARD_DOUBLE_CLICK_WINDOW = 900')
	|| !datasheetPanelSource.includes('isManualCardSecondPress')
	|| !datasheetPanelSource.includes("dialog.addEventListener('click'"))
	failures.push('1.2.3 数据手册卡片应支持单击查看、双击直接进入 PDF 阅读模式');
if (!datasheetPanelSource.includes('closeOnExpand: options.closeOnExpand === true')
	|| !datasheetPanelSource.includes('readerState.closeOnExpand && state.dialog?.open')
	|| !datasheetPanelSource.includes('state.dialog.close();'))
	failures.push('1.2.3 双击手势进入的 PDF 阅读模式点击展开后应关闭数据手册并直接返回流程图主窗口');
if (!hostSource.includes("case 'enterReaderWindow'") || !hostSource.includes("width: 600, height: 425")
	|| !fs.readFileSync(path.join(root, 'src/flow/datasheet-host.ts'), 'utf8').includes("case 'librarySearch'")
	|| !hostSource.includes("'reader'"))
	failures.push('1.2.0 缺少 600×425 阅读窗口宿主接口或立创商店手册搜索接口');
if (!code.includes('invokeDatasheetHost') || !hostSource.includes("case 'datasheet'")
	|| !code.includes('runDatasheetAgent') || !code.includes('buildDatasheetScopedReader')
	|| !code.includes('buildDatasheetDeviceWhitelist') || !code.includes('sanitizeDesignReferences')
	|| !code.includes('wantsDatasheetReading') || !code.includes('designReferences')
	|| !aiSource.includes('datasheetReader') || !aiSource.includes('datasheetTools')
	|| !aiSource.includes('手册子智能体') || !aiToolsSource.includes('getDeviceKnowledge')
	|| !aiToolsSource.includes('readDatasheet') || !agentPromptSource.includes('AI_TOOL_DATASHEETS_PROMPT')
	|| !agentPromptSource.includes('readDatasheetPages') || !aiToolsSource.includes('datasheetReader'))
	failures.push('0.14.0 缺少数据手册宿主桥、只读子智能体、工具或证据规范化');
if (!buildUtils.includes('bundlePdfReader') || !buildUtils.includes('iframe/pdf-reader.js')
	|| !buildUtils.includes('datasheet-panel.js') || !buildUtils.includes('licenses/pdfjs-dist'))
	failures.push('0.14.0 打包未内联离线 PDF 阅读器与面板或缺少 PDF.js 许可证');

if (!iframeHtml.includes('id="theme-setting"') || !iframeHtml.includes('data-theme-choice="dark"')
	|| !iframeCss.includes('html[data-theme="dark"]') || !iframeEditor.includes('function pbApplyTheme')
	|| !iframeEditor.includes("theme: 'dark'") || !iframeEditor.includes('pbSettings().theme'))
	failures.push('0.15.23 缺少暗色模式设置控件、样式或持久化');
if (!iframeHtml.includes('<html lang="zh-Hans" data-theme="dark">')
	|| !iframeHtml.includes("savedEditorSettings.theme === 'light' ? 'light' : 'dark'")
	|| !iframeHtml.includes('data-theme-choice="dark" aria-pressed="true"')
	|| !iframeEditor.includes("const defaults = { autoLoad: true, defaultGnd: 'GND', theme: 'dark'"))
	failures.push('1.2.8 首次进入必须默认暗色（已保存的浅色偏好仍应生效）');
// 1.2.8: unbound converter titles are centered; bound converters shift left for the right lamp.
if (!iframeEditor.includes('function pbConvertTextLayout')
	|| !iframeEditor.includes('pbConvertTextLayout(node, definition)')
	|| !iframeEditor.includes('pbConvertTextLayout(group, definition)')
	|| !/if \(role === 'convert'\)\r?\n\s*pbApplyNodeTitle\(node\);/.test(iframeEditor))
	failures.push('1.2.8 缺少变换节点未绑定居中/绑定后左移的布局逻辑');
const aiQueueSource = fs.readFileSync(path.join(root, 'src/flow/ai-request-queue.ts'), 'utf8');
if (!aiQueueSource.includes('const DEFAULT_CONCURRENCY = 3;') || !iframeEditor.includes('modelConcurrency: 3')
	|| !iframeEditor.includes('modelConcurrency || 3') || iframeEditor.includes('modelConcurrency: 2')
	|| !iframeHtml.includes('本地模型并发（1–8，默认 3）'))
	failures.push('1.2.9 本地模型并发默认值必须为 3，并同步 iframe 状态与配置文案');

// 1.3.0: default schematic entry draws without a pre-drawn frame, with manual frame fallback.
const nodeCircuitSource = fs.readFileSync(path.join(root, 'src/flow/node-circuit.ts'), 'utf8');
const circuitLayoutSource = fs.readFileSync(path.join(root, 'src/flow/circuit-layout.ts'), 'utf8');
const edaDispatchSource = fs.readFileSync(path.join(root, 'src/flow/eda-dispatch.ts'), 'utf8');
if (!iframeEditor.includes("['circuit', '应用修改'], ['frame', '手动画框']")
	|| !iframeEditor.includes('manualFrame: mode === \'frame\'')
	|| !iframeEditor.includes('phase === \'circuit\' && !framesReady && !auto && manualFrame')
	|| !iframeEditor.includes('自动寻找空白区域并直接绘制，无需预先画框')
	|| !iframeEditor.includes('默认自动寻找空白区域并直接排布、接线'))
	failures.push('1.3.0 默认原理图入口应直接无框自动定位，并保留「手动画框」fallback 与取消恢复');
if (!nodeCircuitSource.includes('const FRAME_MIN_WIDTH = 220;')
	|| !nodeCircuitSource.includes('const FRAME_MIN_HEIGHT = 140;')
	|| !nodeCircuitSource.includes('function compactFrameBase')
	|| !nodeCircuitSource.includes('const startW = reserve ? Math.max(legacyW, preferred.w) : Math.max(w, preferred.w);')
	|| !nodeCircuitSource.includes('const savedFrame = Boolean(saved);')
	|| !nodeCircuitSource.includes('const virtualFrameUsable = reserve && old?.bbox')
	|| !circuitLayoutSource.includes('export const circuitPadding = 30;'))
	failures.push('1.3.0 自动模块框应按器件收紧（去掉 520×340 固定大框），补绘重算紧凑框不沿用虚拟预留，已画出的框继续复用');
if (!engineSource.includes('const titleBlockTop = showTitleBlock ? Math.max(150, Math.round(height * 0.23)) : 0;')
	|| !engineSource.includes('const titleBlockGap = showTitleBlock ? Math.max(40, Math.round(height * 0.045)) : 0;')
	|| !engineSource.includes('const safe = {')
	|| !engineSource.includes('minX: minX + Math.round(width * 0.3935),')
	|| !engineSource.includes('...(titleBlock ? { titleBlock } : {}),')
	|| !nodeCircuitSource.includes('function insideSafe')
	|| !nodeCircuitSource.includes('const keepout = page.titleBlock;')
	|| !nodeCircuitSource.includes('if (!insideSafe(box, page))'))
	failures.push('1.3.0 图页应有完整安全区与右下标题栏禁布区，自动模块框/预览框不得误判或压标题栏');
if (!nodeCircuitSource.includes('function netFlagTypeFor')
	|| !nodeCircuitSource.includes('addNetFlag({')
	|| !nodeCircuitSource.includes("type NetFlagType = 'Power' | 'Ground' | 'AnalogGround' | 'ProtectGround';")
	|| !nodeCircuitSource.includes('const drawSingleFlag = async'))
	failures.push('1.3.0 电源/地/回流网络应使用标准 T/⏚ 网络符号（addNetFlag），不再只靠文字网名');
if (!hostSource.includes("'applyNodeCircuits',")
	|| !hostSource.includes("'previewNodeCircuits',")
	|| !hostSource.includes("'discardNodeCircuitFrames',")
	|| !hostSource.includes('remote: { method, params }, timeoutMs: 600000')
	|| !edaDispatchSource.includes("method === 'applyNodeCircuits'")
	|| !edaDispatchSource.includes("method === 'previewNodeCircuits'")
	|| !edaDispatchSource.includes("method === 'discardNodeCircuitFrames'"))
	failures.push('1.3.0 原理图自动绘制任务应优先走官方 CLI（executeEda remote 路由），并保留 native 回退');

// 1.3.1: node dragging uses a half (7.5) step while creation/placement stays on the full grid.
if (!iframeEditor.includes('const NODE_DRAG_GRID_STEP = 7.5;')
	|| !iframeEditor.includes('function clampNodePosition(node, x, y, width, height, step = 15)')
	|| !iframeEditor.includes('x: Math.max(minX, Math.min(maxX, snap(x, step)))')
	|| !iframeEditor.includes('const deltaX = snap(dx, NODE_DRAG_GRID_STEP);')
	|| !iframeEditor.includes('const deltaY = snap(dy, NODE_DRAG_GRID_STEP);')
	|| !iframeEditor.includes('clampNodePosition(dragTarget, dragOrigin.x + dx, dragOrigin.y + dy, undefined, undefined, NODE_DRAG_GRID_STEP);'))
	failures.push('1.3.1 节点拖动应使用半格 7.5 吸附，多选整体同偏移；新建/放置预览保持整格');

// 1.3.1: closing a dirty AI config asks save/discard/cancel; X/Cancel/Esc/panel close share the guard.
if (!iframeHtml.includes('id="ai-config-unsaved-modal"')
	|| !iframeHtml.includes('id="ai-config-unsaved-save"')
	|| !iframeHtml.includes('id="ai-config-unsaved-discard"')
	|| !iframeHtml.includes('id="ai-config-unsaved-cancel"')
	|| !iframeHtml.includes('保存配置更改？')
	|| !iframeCss.includes('.ai-config-unsaved-modal .pb-power-hint')
	|| !iframeEditor.includes('function pbAiConfigDraftSnapshot()')
	|| !iframeEditor.includes('function pbAiConfigDirty()')
	|| !iframeEditor.includes('async function pbRequestCloseAiConfigModal()')
	|| !iframeEditor.includes('pbAiConfigClosePromise')
	|| !iframeEditor.includes('pbRequestCloseAiConfigModal()')
	|| !iframeEditor.includes("document.querySelector('#ai-config-close')?.addEventListener('click', () => void pbRequestCloseAiConfigModal());")
	|| !iframeEditor.includes("document.querySelector('#ai-config-cancel')?.addEventListener('click', () => void pbRequestCloseAiConfigModal());")
	|| !iframeEditor.includes('pbAiResolveUnsavedConfigPrompt(\'cancel\')')
	|| !iframeEditor.includes('pbAiResolveUnsavedConfigPrompt(\'discard\')')
	|| !iframeEditor.includes('pbAiResolveUnsavedConfigPrompt(\'save\')')
	|| iframeEditor.includes("document.querySelector('#ai-config-close')?.addEventListener('click', pbCloseAiConfigModal)"))
	failures.push('1.3.1 配置页有未保存更改时，×/取消/ESC/AI 面板关闭应先询问保存、不保存或取消，且保留失败留页与并发关闭保护');

// 1.3.1: DSML/XML-style native tool calls from some models must be parsed into controlled tool calls.
if (!aiToolsSource.includes('function normalizeDsmlMarkup(value: string): string')
	|| !aiToolsSource.includes('function extractDsmlBlocks(text: string): DsmlToolBlock[]')
	|| !aiToolsSource.includes('function parseDsmlCallsBody(rawBody: string): DsmlToolParse')
	|| !aiToolsSource.includes('function parseDsmlInvoke(tag: string, rawBody: string): DsmlToolParse')
	|| !aiToolsSource.includes('DSML 工具调用块未包含有效的 tool/arguments JSON 或动作块。')
	|| !aiToolsSource.includes("record.format.startsWith('power-budget-')")
	|| !agentPromptSource.includes('不要输出 DSML、XML invoke'))
	failures.push('1.3.1 应兼容模型输出的 DSML/XML 工具调用标记，并转成受控工具调用/围栏动作块；提示词需禁止原生标记');

// 1.3.1: drawing geometry constraints are soft limits; only electrical/safety checks remain hard.
const circuitRouterSource = fs.readFileSync(path.join(root, 'src/flow/circuit-router.ts'), 'utf8');
if (!nodeCircuitSource.includes('const candidates = [35, 20, 10, 5].map((length) => {')
	|| !nodeCircuitSource.includes('const chosen = candidates.find(item => item.clear && item.insideFrame)')
	|| !nodeCircuitSource.includes('[...candidates].reverse().find(item => item.clear)')
	|| nodeCircuitSource.includes('引出线受阻或越界，请预留出线空间')
	|| !nodeCircuitSource.includes('if (saved && !page.frames.has(saved.primitiveId))')
	|| !nodeCircuitSource.includes('blocked = [...blocked, box];')
	|| !nodeCircuitSource.includes('if (!frame && !preview) {')
	|| nodeCircuitSource.includes('实际引脚超出预期符号外框，未继续布线')
	|| nodeCircuitSource.includes("check(page.source !== 'default'")
	|| !circuitRouterSource.includes('const validLine = trace.line.length === 2')
	|| circuitRouterSource.includes('p.every(Number.isFinite) && inside(p, bounds)')
	|| !circuitRouterSource.includes('越界短线无法在框内桥接时原样保留为具名短线'))
	failures.push('1.3.1 自动绘制应对受阻/越界引出线、缺失或不适用模块框、越界引脚、默认图框等软限制先绘制，而非整次中止');

// 1.3.2: freeze request flow/page, restore schematic snapshot and flow bindings on failure, retry once.
const restoreTypesSource = fs.readFileSync(path.join(root, 'src/flow/types.ts'), 'utf8');
const uiTestSource = fs.readFileSync(path.join(root, 'scripts/node-design-ui-test.py'), 'utf8');
const editorTasksSource = hostSource.match(/const editorTasks = new Set\(\[([\s\S]*?)\]\);/)?.[1] || '';
if (!iframeEditor.includes('generation.requestGraph = pbAiCloneFlowGraph(pbGraph());')
	|| !iframeEditor.includes('generation.owner = requestDoc;')
	|| !iframeEditor.includes('async function pbAiEnsureTargetPageForAuto(rawTarget)')
	|| !iframeEditor.includes("pbRequest('openFlowchartBoardSchematic', { scope, targetPageUuid: target.pageUuid, refs: [] }, 60000)")
	|| !iframeEditor.includes('async function pbApplyModuleCardTransactional(options, retryLimit = 1)')
	|| !iframeEditor.includes('pbApplyModuleCardTransactional({')
	|| !iframeEditor.includes('graph: generation.requestGraph || pbGraph()')
	|| !iframeEditor.includes('任务已暂停或生成上下文已失效')
	|| iframeEditor.includes('工程、图页、选区或流程图已改变，或任务已暂停')
	|| iframeEditor.includes('target.flowKey !== pbDesignFlowKey() || JSON.stringify(target.focusIds')
	|| !iframeEditor.includes('await pbRequest(\'captureSchematicRestorePoint\', { context }, 120000)')
	|| !iframeEditor.includes('await pbRequest(\'restoreSchematicRestorePoint\', { restorePoint: tx.restorePoint }, 180000)')
	|| !iframeEditor.includes('tx.writeStarted = true')
	|| !iframeEditor.includes('if (!tx.writeStarted || !tx.restorePoint)')
	|| !iframeEditor.includes('pbAiRestoreFlowBindings')
	|| !iframeEditor.includes('首次写入未完整完成，已恢复写入前原理图快照，正在重新生成原理图…')
	|| !iframeEditor.includes('首次写入未完整完成，已恢复写入前原理图快照并自动重试'))
	failures.push('1.3.2 自动任务应冻结请求流程图与目标页、切回同工程目标页，并在写入失败/不完整时恢复快照与流程绑定后自动重试一次');

if (!restoreTypesSource.includes('export interface SchematicRestorePoint')
	|| !restoreTypesSource.includes('export interface SchematicRestoreResult')
	|| !engineSource.includes('export async function captureSchematicRestorePoint(contextOverride?: SchematicContext): Promise<SchematicRestorePoint>')
	|| !engineSource.includes('export async function restoreSchematicRestorePoint(restorePointInput: unknown): Promise<SchematicRestoreResult>')
	|| !engineSource.includes("const RESTORE_PRIMITIVE_KINDS: RestorePrimitiveKind[] = ['components', 'wires', 'netFlags', 'netPorts', 'rectangles', 'texts'];")
	|| !engineSource.includes('removeNetFlag({ ...identity, primitiveId: id })')
	|| !engineSource.includes('withWires: false')
	|| !engineSource.includes('diffPrimitiveIds(finalIds, baseline)')
	|| !engineSource.includes('waitForPersistReady({ projectId, timeoutMs: 120000 })')
	|| !engineSource.includes('remainingAdded')
	|| !hostSource.includes("case 'captureSchematicRestorePoint':")
	|| !hostSource.includes("case 'restoreSchematicRestorePoint':")
	|| !editorTasksSource
	|| editorTasksSource.includes('captureSchematicRestorePoint')
	|| editorTasksSource.includes('restoreSchematicRestorePoint'))
	failures.push('1.3.2 应提供原理图恢复点捕获/差量恢复引擎与宿主原生桥接（不进入 CLI 写入任务集合），支持残留与基线缺失告警');

if (!uiTestSource.includes('flow/page changes must not block automatic write or trigger rollback')
	|| !uiTestSource.includes("retryEvents==='capture,apply,restore,capture,apply'")
	|| !uiTestSource.includes('manual preview failure restores node binding to pre-write state')
	|| !uiTestSource.includes('等待期间改名的输入保护'))
	failures.push('1.3.2 界面回归应覆盖等待期间流程图/选区/页变化、部分写入自动重试与预画框绑定回滚');

// 1.3.3: separate search defaults (device 15 / web 25), 25-item history and 25-message request window,
// net-port schematic style with shared power/ground rails, ground net labels and netPorts restore.
if (!aiSource.includes('const AI_DEFAULT_DEVICE_SEARCH_ROUNDS = 15;')
	|| !aiSource.includes('const AI_DEFAULT_WEB_SEARCH_ROUNDS = 25;')
	|| aiSource.includes('AI_DEFAULT_SEARCH_ROUNDS')
	|| !aiSource.includes('normalizeStoredSearchRoundLimit(data.deviceSearch, AI_DEFAULT_DEVICE_SEARCH_ROUNDS)')
	|| !aiSource.includes('normalizeStoredSearchRoundLimit(data.webAccess, AI_DEFAULT_WEB_SEARCH_ROUNDS)')
	|| !aiSource.includes('const AI_HISTORY_MAX_CONVERSATIONS = 25;')
	|| !iframeEditor.includes('const AI_DEFAULT_DEVICE_SEARCH_ROUNDS = 15;')
	|| !iframeEditor.includes('const AI_DEFAULT_WEB_SEARCH_ROUNDS = 25;')
	|| iframeEditor.includes('AI_DEFAULT_SEARCH_ROUNDS')
	|| !iframeEditor.includes('pbAiNormalizeSearchRoundLimit(raw.deviceSearch, AI_DEFAULT_DEVICE_SEARCH_ROUNDS)')
	|| !iframeEditor.includes('pbAiNormalizeSearchRoundLimit(raw.webAccess, AI_DEFAULT_WEB_SEARCH_ROUNDS)')
	|| !iframeEditor.includes('pbAiConfig.searchRoundLimits?.webAccess ?? AI_DEFAULT_WEB_SEARCH_ROUNDS')
	|| !iframeEditor.includes('const AI_REQUEST_MESSAGE_LIMIT = 25;')
	|| !iframeEditor.includes('const AI_CONVERSATION_LIMIT = 25;')
	|| !iframeEditor.includes('messages: pbAiConversation.slice(-AI_REQUEST_MESSAGE_LIMIT)')
	|| !iframeHtml.includes('默认元件库搜索 15 轮、联网搜索 25 轮'))
	failures.push('1.3.3 默认联网搜索应为 25 轮、元件库仍 15 轮；历史对话保留 25 条且每次请求只发送最近 25 条消息');

if (!restoreTypesSource.includes('export interface SchematicSnapshotNetPort')
	|| !restoreTypesSource.includes("wiringStyle?: 'netports';")
	|| !restoreTypesSource.includes('netPortCount?: number;')
	|| !restoreTypesSource.includes('netPorts?: SchematicSnapshotNetPort[];')
	|| !restoreTypesSource.includes('netPorts: string[];')
	|| !engineSource.includes("await E().sch_PrimitiveComponent.getAll('netport') ?? []")
	|| !engineSource.includes('netPortCount: netPorts.length,')
	|| !engineSource.includes("netPorts: await optional('网络端口', () => api.sch_PrimitiveComponent.getAll('netport'))")
	|| !engineSource.includes("kind === 'netPorts' && point.primitiveIds[kind] === undefined")
	|| !engineSource.includes("port.getState_Net?.() || port.getState_Name?.()")
	|| !engineSource.includes('for (const id of ids.netPorts)')
	|| !engineSource.includes('api.sch_PrimitiveComponent.delete(id)')
	|| !engineSource.includes("remove('netPorts', id, () => api.sch_SourcePrimitiveComponent.remove({ ...identity, primitiveId: id, withWires: false }))")
	|| !engineSource.includes('netPorts: 0')
	|| !engineSource.includes('netPorts: [],'))
	failures.push('1.3.3 原理图快照/恢复点应记录 netPorts 及计数，恢复时优先生态删除并保留 Source API 回退与基线差集');

if (!nodeCircuitSource.includes('api().sch_PrimitiveComponent?.createNetPort')
	|| !nodeCircuitSource.includes("createNetPort('IN', trace.name, end[0], end[1], rotation, false)")
	|| !nodeCircuitSource.includes("circuit.wiringStyle = 'netports';")
	|| !nodeCircuitSource.includes("const legacyWiring = Boolean(old?.moduleComplete && old.wiringStyle !== 'netports');")
	|| !nodeCircuitSource.includes("old.wiringStyle === 'netports'")
	|| !nodeCircuitSource.includes('if (!legacyWiring && (netPinCount.get(trace.name) || 0) === 1)')
	|| !nodeCircuitSource.includes('function groupFlagTraces')
	|| !nodeCircuitSource.includes('drawFlagCluster(cluster, lane)')
	|| !nodeCircuitSource.includes('function groundLabelPoint')
	|| !nodeCircuitSource.includes('text: net, x: label.x, y: label.y')
	|| !nodeCircuitSource.includes('const drawSingleFlag = async')
	|| !circuitLayoutSource.includes('options: { netports?: boolean } = {}')
	|| !circuitLayoutSource.includes("if (options.netports && template === 'mcu')")
	|| !nodeCircuitSource.includes('circuitLayout(node, plan, { netports: usesNetPorts })'))
	failures.push('1.3.3 新样式应对单端信号使用 createNetPort、同网电源/地共轨并标注地网名，wiringStyle=netports 且旧模块沿用兼容样式');

if (!agentPromptSource.includes('地网络命名约定')
	|| !agentPromptSource.includes('PGND') || !agentPromptSource.includes('DGND') || !agentPromptSource.includes('AGND')
	|| !agentPromptSource.includes('原理图版面（1.3.3 起）')
	|| !agentPromptSource.includes('kind:"signal"') || !agentPromptSource.includes('kind:"local"')
	|| !agentPromptSource.includes('贴脚的输入网络端口')
	|| !agentPromptSource.includes('每个 LDO') || !agentPromptSource.includes('必须列出输入滤波电容和输出滤波电容')
	|| !agentPromptSource.includes('每个 MCU') || !agentPromptSource.includes('必须列出各电源域去耦电容')
	|| !agentPromptSource.includes('激光雷达/传感器/连接器模块也必须为电源入口加入去耦电容')
	|| !agentPromptSource.includes('主芯片多条同网电源/地引脚自动共轨')
	|| !agentPromptSource.includes('旁注完整地网名'))
	failures.push('1.3.3 提示词应约定地网命名（PGND/DGND/AGND/GND）、signal/local 区分、LDO/MCU/雷达去耦滤波与晶振、共轨及地网名可见标注');

// 1.3.4: rebuilding on an empty page after the user deleted components, without losing cross-sheet guards.
const nodeCircuitTestSource = fs.readFileSync(path.join(root, 'scripts/node-circuit-selftest.ts'), 'utf8');
if (!nodeCircuitSource.includes('function clearEmptyPageBinding')
	|| !nodeCircuitSource.includes('const workingGraph: FlowGraph = page.byId.size === 0')
	|| !nodeCircuitSource.includes('page.byId.has(node.binding.primitiveId)')
	|| !nodeCircuitSource.includes('old?.primitiveId && page.byId.has(old.primitiveId)')
	|| !nodeCircuitSource.includes('page.byId.has(entry.primitiveId)')
	|| !nodeCircuitSource.includes('oldCircuit && !circuitMatchesContext(oldCircuit, ctx)')
	|| !nodeCircuitTestSource.includes('same-supplier core reselection on an empty page must rebuild')
	|| !nodeCircuitTestSource.includes('empty-page rebuild must allow selecting a different supplier')
	|| !nodeCircuitTestSource.includes('missing binding/coreImport refs must not block placement beside other page components')
	|| !nodeCircuitTestSource.includes('explicit binding to another sheet stays protected'))
	failures.push('1.3.4 应支持空页/单节点缺件时按当前方案重建核心件，同时保留已有图元身份校验与跨工程显式绑定保护');

// 1.1.9: the host must preserve canonical titles even when persisted SVG contains a
// shortened or stale label. Rendering/geometry assertions live in the real UI fixture.
const nodeTitleCases = {
	short: ['甲乙丙丁', '甲乙丙丁戊', '甲乙丙丁戊己', '中文长名称电源变换处理模块', '甲乙丙丁𠮷庚附加文字'],
	process: ['甲乙丙丁戊己庚', '甲乙丙丁戊己庚辛', '甲乙丙丁戊己庚辛壬', '中文长名称电源变换处理模块', '甲乙丙丁戊己庚𠮷壬附加文字'],
};
const titleStateNodes = ['positive', 'negative', 'convert', 'process'].flatMap((role, ri) =>
	nodeTitleCases[role === 'process' || role === 'convert' ? 'process' : 'short'].map((title, ci) => ({
		id: `title-state-${role}-${ci}`,
		role,
		title,
		x: 100 + ci * 220,
		y: 100 + ri * 150,
		description: '完整描述不随显示名称截断',
		svg: '<rect class="node-shape" width="135" height="60"/><text class="node-title" x="67.5" y="35">旧显示...</text>',
	})),
);
titleStateNodes.push({
	id: 'title-state-ground', role: 'ground', title: 'PGND · 完整地网络名称不受五字八字限制𠮷', x: 100, y: 800,
	svg: '<rect class="network-box" width="660" height="90"/><text class="network-label" x="15" y="82">旧地网络</text>',
});
const titleStateGraph = { nodes: titleStateNodes, edges: [] };
const titleStateInput = JSON.stringify(titleStateGraph);
const titlePrimitiveWrites = calls.filter(call => ['component.add', 'wire.add', 'netFlag.add'].includes(call.type)).length;
await exported.powerBudgetApplyFlow(titleStateGraph, { mode: 'replace' });
const titleStateStored = await exported.powerBudgetGetFlow();
if (titleStateStored.graph?.nodes.length !== titleStateNodes.length || titleStateNodes.some(source => {
	const stored = titleStateStored.graph?.nodes.find(node => node.id === source.id);
	return stored?.title !== source.title || stored?.svg !== source.svg;
}))
	failures.push('1.1.9 导入/读取必须保留完整 Unicode 名称，不能从短标题或过时 SVG 回填 graph.title');
if (JSON.stringify(titleStateGraph) !== titleStateInput)
	failures.push('1.1.9 宿主保存不得原地改写调用方的完整节点名称或 SVG');
const renamedTitleId = 'title-state-convert-4';
const renamedFullTitle = '重命名后的完整变换模块𠮷 3.3V';
await exported.powerBudgetApplyFlow({
	nodes: [{ id: renamedTitleId, role: 'convert', title: renamedFullTitle, x: 980, y: 400 }], edges: [],
}, { mode: 'merge' });
const titleStateSparse = await exported.powerBudgetGetFlow();
// Host merge replaces the normalized node by id, not every optional field. A
// sparse update can omit its SVG; untouched nodes must still retain theirs.
if (titleStateSparse.graph?.nodes.length !== titleStateNodes.length || titleStateNodes.some(source => {
	const node = titleStateSparse.graph?.nodes.find(item => item.id === source.id);
	return node?.title !== (source.id === renamedTitleId ? renamedFullTitle : source.title)
		|| (source.id !== renamedTitleId && node?.svg !== source.svg);
}))
	failures.push('1.1.9 精简 merge 更新必须保留完整新标题，以及未更新节点的名称和 SVG');
// Supplying stale SVG explicitly exercises canonical-title preservation without
// assuming undocumented retention of omitted optional fields.
await exported.powerBudgetApplyFlow({
	nodes: [{ id: renamedTitleId, role: 'convert', title: renamedFullTitle, x: 980, y: 400,
		svg: titleStateNodes.find(node => node.id === renamedTitleId).svg }], edges: [],
}, { mode: 'merge' });
const titleStateMerged = await exported.powerBudgetGetFlow();
const titleStateRoundTrip = JSON.parse(JSON.stringify(titleStateMerged.graph));
if (titleStateRoundTrip?.nodes.length !== titleStateNodes.length || titleStateNodes.some(source => {
	const node = titleStateRoundTrip?.nodes.find(item => item.id === source.id);
	return node?.title !== (source.id === renamedTitleId ? renamedFullTitle : source.title) || node?.svg !== source.svg;
}))
	failures.push('1.1.9 按 id 更新名称与 JSON 序列化必须保留完整新标题、其他节点名称和既有 SVG');
await exported.powerBudgetApplyFlow(titleStateRoundTrip, { mode: 'replace' });
const titleStateReopened = await exported.powerBudgetGetFlow();
if (titleStateRoundTrip.nodes.some(source => titleStateReopened.graph?.nodes.find(node => node.id === source.id)?.title !== source.title))
	failures.push('1.1.9 完整标题经过 JSON 保存、重新导入和读取后发生变化');
if (calls.filter(call => ['component.add', 'wire.add', 'netFlag.add'].includes(call.type)).length !== titlePrimitiveWrites)
	failures.push('1.1.9 标题导入与更新不得创建原理图元件或连线');
const nodeTitleCoverage = { roles: 4, cases: 20, ground: true, paths: 'replace, get, sparse merge, explicit-SVG merge/rename, JSON roundtrip', legacySvg: true };

if (failures.length) {
	console.error('SMOKE TEST FAILED');
	for (const failure of failures)
		console.error(' -', failure);
	process.exit(1);
}

console.log('SMOKE TEST PASSED');
console.log(`nodeTitles: ${JSON.stringify(nodeTitleCoverage)}`);
console.log(`exports: ${names.length}`);
console.log(`generated: ${generated.created.length} component, ${wires.length} wires, ${flags.length} flags`);
