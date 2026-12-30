/**
 * 电源预算 / 流程图数据模型
 *
 * 节点角色沿用电源树语义：
 * - positive 正极：电源入口
 * - convert 变换：电压变换（DC-DC / AC-DC），对应流程图里的判断菱形
 * - process 处理：信号处理环节（MCU、滤波等）
 * - ground 地网络：背景容器，标识节点所处的参考地
 * - negative 负极：电源回流终点
 */
export type FlowRole = 'positive' | 'convert' | 'process' | 'ground' | 'negative';

/** 节点与原理图器件/网络的绑定信息 */
export interface FlowBinding {
	/** 用户记录的工作条件、设计要求；不表示器件规格已核验。 */
	designNotes?: string;
	/** 正极、负极、地可只表示网络端口，不自动选型或放件。 */
	portOnly?: boolean;
	/** 仅正极持有共享连接器；pinOut / pinGnd 为其正、负端真实引脚号。 */
	pairedNegativeId?: string;
	/** 受电端独立输入回流，等于唯一上游的显式 gndNet，区别于本地参考地。 */
	returnNet?: string;
	/** 已确认的库选型；这些记录不表示原理图上已有对应实例。 */
	coreSelections?: Array<Pick<FlowModulePart, 'id' | 'name' | 'supplierId' | 'prefix' | 'libraryUuid' | 'symbolUuid' | 'symbolLibraryUuid'>>;
	/** 嘉立创/立创商城供应商编号（如 C2891839）；来自元件库检索结果 */
	supplierId?: string;
	/** 器件库 UUID */
	libraryUuid?: string;
	/** 器件名称（库内唯一） */
	name?: string;
	/** 符号 UUID，用于取引脚几何 */
	symbolUuid?: string;
	/** 符号所属库 UUID */
	symbolLibraryUuid?: string;
	/** 位号，例如 U1 */
	designator?: string;
	/** 输入网络名 */
	vin?: string;
	/** 输出网络名 */
	vout?: string;
	/** 参考地网络名 */
	gndNet?: string;
	/** 输入引脚名（覆盖自动匹配） */
	pinIn?: string;
	/** 输出引脚名（覆盖自动匹配） */
	pinOut?: string;
	/** 地引脚名（覆盖自动匹配） */
	pinGnd?: string;
	/** 关联的原理图电路（可来自工程内任意原理图图页） */
	circuit?: FlowCircuitBinding;
	/** 节点的“不通过”是否由缺件校验自动设置；恢复完整后可还原为待检测 */
	statusAutoFailed?: boolean;
	/** 仅自动网表检查可恢复此标记；人工标记优先于自动恢复。 */
	checkAutoFailed?: boolean;
	/** 上次生成到原理图的器件图元 ID */
	primitiveId?: string;
}

/** 核心器件导入到原理图后的记录（每个核心器件一条，用于显示黄/绿状态与幂等导入） */
export interface FlowCoreImport {
	name: string;
	supplierId?: string;
	libraryUuid?: string;
	symbolUuid?: string;
	symbolLibraryUuid?: string;
	designator?: string;
	primitiveId?: string;
	schematicUuid?: string;
	schematicName?: string;
	pageUuid?: string;
	pageName?: string;
	importedAt?: string;
}

/** 功能模块内的稳定器件 id 与 EDA 实例映射；仅主件携带 PowerBudgetNodeId。 */
export interface FlowModulePart {
	subPartName?: string;
	id: string;
	role: 'primary' | 'support';
	prefix?: string;
	name: string;
	supplierId: string;
	primitiveId: string;
	designator: string;
	libraryUuid: string;
	symbolUuid?: string;
	symbolLibraryUuid?: string;
}

export interface FlowModuleNet {
	name: string;
	pins: string[];
	kind?: string;
}

/** 数据手册资料出处（宿主按本次会话证据白名单校验后写入电路绑定，供回看与复核）。 */
export interface DesignReference {
	model?: string;
	supplierId?: string;
	updatedAt?: string;
	docId: string;
	page: number;
	source: 'text' | 'figure';
	quote: string;
	title?: string;
}

export interface CircuitCheckIssue {
	severity: 'error' | 'warning' | 'unknown';
	message: string;
	primitiveId?: string;
	designator?: string;
	pin?: string;
	expected?: string;
	actual?: string;
}

export interface CircuitCheckReport {
	nodeId: string;
	checkedAt: string;
	status: 'pass' | 'error' | 'warning' | 'unknown';
	parts: { total: number; matched: number };
	pins: { total: number; matched: number };
	nets: { total: number; matched: number };
	issues: CircuitCheckIssue[];
	drc: { available: boolean; errors: number; warnings: number; items: CircuitCheckIssue[]; reason?: string };
}

export interface BoundSchematicDevice {
	primitiveId: string;
	designator: string;
	name: string;
	supplierId: string;
}

/** 节点关联的一段原理图电路（通常来自选区捕获） */
export interface FlowCircuitBinding {
	/** 手动选区库存，不是核心选型或模块布线基准。 */
	selectedDevices?: BoundSchematicDevice[];
	projectId?: string;
	moduleParts?: FlowModulePart[];
	moduleNets?: FlowModuleNet[];
	/** 设计目标与实际写入记录独立，部分写入也不丢失预期端点。 */
	expectedNets?: FlowModuleNet[];
	expectedParts?: Array<{ id: string; name: string; supplierId: string }>;
	layoutTemplate?: string;
	/** 新版外围绘制样式：单端信号用网络端口、成组电源/地引脚共轨并标注地网名。旧模块缺省按兼容样式重放。 */
	wiringStyle?: 'netports';
	routing?: { direct: number; stubs: number; reused: number };
	lastCheck?: CircuitCheckReport;
	drawingReview?: { status: 'pass' | 'warning' | 'unknown'; issues: string[]; checkedAt: string; basis?: string };
	moduleComplete?: boolean;
	primitiveIds: string[];
	designators?: string[];
	frames?: Array<{ primitiveId: string; x: number; y: number; width: number; height: number }>;
	/** 框左下角的流程图节点标注（标题 · 角色），随模块框一起生成与维护。 */
	frameLabels?: Array<{ primitiveId: string; text: string }>;
	bbox?: { minX: number; minY: number; maxX: number; maxY: number };
	count?: number;
	/** 所属原理图 UUID（新数据包含；旧数据可能只有名称） */
	schematicUuid?: string;
	schematicName?: string;
	/** 所属板子（Board）名称；独立原理图为空 */
	boardName?: string;
	/** 用户已确认可接受的缺失位号；确认后这些缺件不再自动标记为不通过 */
	acceptedMissingDesignators?: string[];
	/** 本次方案的数据手册出处（docId+PDF 页码+原文短引）；仅记录已校验条目 */
	designReferences?: DesignReference[];
	/** 所属图页 UUID（新数据包含；旧数据可能只有名称） */
	pageUuid?: string;
	pageName?: string;
	capturedAt?: string;
}

/** 连线几何：用于导出/导入精确还原布线与折点 */
export interface FlowEdgeGeometry {
	/** 完整 path d，回放时优先使用 */
	d?: string;
	/** 起点/终点绝对坐标 */
	from?: { x: number; y: number };
	to?: { x: number; y: number };
	/** 端点相对所属节点的局部坐标 */
	fromLocal?: { x: number; y: number };
	toLocal?: { x: number; y: number };
	/** 端点贴合节点轮廓的方向（horizontal / vertical） */
	fromAxis?: string;
	toAxis?: string;
	/** 端点朝外方向（-1 / 1） */
	fromOutward?: number;
	toOutward?: number;
	/** 拐弯折点 */
	waypoints?: Array<{ x: number; y: number }>;
}

/** 流程节点 */
export interface FlowNode {
	id: string;
	role: FlowRole;
	title: string;
	/** 节点第二行说明（器件型号或功能备注） */
	description?: string;
	/** 用户手动维护的核心器件/选型记录；与 EDA 元件库 binding 分开，不代替真实库绑定 */
	coreComponent?: string;
	/** 嘉立创供应商编号（如 C2891839）；可按编号查找并绑定真实元件库器件 */
	supplierId?: string;
	/** 核心器件导入到原理图的记录；用于黄/绿状态和按供应商编号幂等导入 */
	coreImports?: FlowCoreImport[];
	x: number;
	y: number;
	width?: number;
	height?: number;
	status?: string;
	binding?: FlowBinding;
	/** 节点电源特性（规格、损耗、接地电阻等）；缺省时使用编辑器默认值 */
	power?: FlowNodePower;
	/** 生成结果：器件图元 ID */
	primitiveId?: string;
	/** 节点内部 SVG（形状、标题、meta 文本、状态标记），导入时原样还原 */
	svg?: string;
}

/**
 * 节点电源特性。
 *
 * 角色适用范围：
 * - positive / convert：输出规格、额定/最大功率；convert 另有损耗、导通电阻与手动损耗模式
 * - process：负载/滤波模式、纹波、额定/最大功率；负载模式下可选择向下级输出功率
 * - negative / ground：接地电阻（按输入节点 id 记录，单位 Ω）
 *
 * 数值字段均为非负有限数；缺省输出纹波为 1%，效率为 100%。
 */
export interface FlowNodePower {
	/** 输出规格是否恒定；false 时使用 ...Max 范围字段 */
	outputConstant?: boolean;
	outputVoltage?: number;
	outputCurrent?: number;
	outputRipple?: number;
	outputEfficiency?: number;
	outputVoltageMax?: number;
	outputCurrentMax?: number;
	outputRippleMax?: number;
	outputEfficiencyMax?: number;
	/** 额定功率（留空时按输出电压×电流计算） */
	ratedPower?: number;
	/** 最大输出功率（留空时按输出电压×电流计算） */
	maxPower?: number;
	/** 处理节点是否为负载；false 时为滤波模式，自动继承上级输出 */
	processLoad?: boolean;
	/** 负载模式下是否向下级输出功率 */
	processOutputEnabled?: boolean;
	/** 负载模式下向下级输出的功率（W） */
	processOutputPower?: number;
	/** 滤波模式纹波（%） */
	filterRipple?: number;
	/** 手动损耗功率（W） */
	lossPower?: number;
	/** 是否启用以导通电阻计算损耗与效率 */
	conductionResistanceEnabled?: boolean;
	/** 导通电阻（Ω） */
	conductionResistanceOhms?: number;
	/** 导通电阻输入单位是否为 mΩ */
	conductionResistanceMilliOhms?: boolean;
	/** false = 手动效率，true = 手动损耗功率 */
	manualLossPowerMode?: boolean;
	/** 接地电阻，key 为电源层输入节点 id，value 为 Ω（默认 0.02 Ω） */
	groundResistances?: Record<string, number>;
}

/** 流程连线 */
export interface FlowEdge {
	id?: string;
	from: string;
	to: string;
	layer?: 'power' | 'signal';
	direction?: 'one-way' | 'two-way';
	/** 精确布线几何 */
	geometry?: FlowEdgeGeometry;
	/** 信号层连线的通信/控制/采集属性 */
	signal?: FlowEdgeSignal;
	/** 电源层连线的载流与温升参数（用于 IPC 建议线宽计算） */
	power?: FlowEdgePower;
}

/** 电源层连线参数；缺省值由编辑器按电源树估算并套用温升默认档。 */
export interface FlowEdgePower {
	/** 流经电流（A）；缺省时由电源树估算，仍无法估算时按 1 A 起步。 */
	currentA?: number;
	/** 温升（°C）；缺省时按 currentA 套用默认档。 */
	tempRiseC?: number;
	/** 是否由用户手动指定温升；手动值不会被电流变化覆盖。 */
	tempRiseManual?: boolean;
	/** 建议线宽采用的计算标准；默认 IPC-2221。 */
	standard?: TraceWidthStandard;
}

export type TraceWidthStandard = 'ipc2221' | 'ipc2152';

/** PCB 信息（每个流程图工程独立保存）。 */
export interface FlowPcbInfo {
	/** 板子层数：1、2 或偶数层（4、6、8…）；不允许大于 1 的奇数层。 */
	layers: number;
	/** 外层铜箔厚度（oz）。 */
	outerCopperOz: number;
	/** 内层铜箔厚度（oz）；仅 4 层及以上使用。 */
	innerCopperOz: number;
	/** 板材类别。 */
	material: FlowPcbMaterial;
	/** 最低线宽（mil）；默认 6，线宽估算结果不会低于该值。 */
	minTraceMil: number;
}

export type FlowPcbMaterial = 'FPC软板' | 'FR-4' | '铝基板' | '铜基板';

export type SignalProtocol = 'i2c' | 'spi' | 'uart' | 'can' | 'usb' | 'other';
export type SignalControl = 'pwm' | 'io' | 'other';
export type SignalAcquisition = 'adc' | 'dac' | 'pwm-capture' | 'io-input' | 'other';

/**
 * 信号层连线属性。
 * 协议 / 控制 / 采集可同时勾选；自定义内容仅在对应选项为 other 时使用。
 */
export interface FlowEdgeSignal {
	protocol?: SignalProtocol;
	protocolCustom?: string;
	control?: SignalControl;
	controlCustom?: string;
	acquisition?: SignalAcquisition;
	acquisitionCustom?: string;
	/** 通信高电平（V） */
	level?: number;
}

/** 完整流程图 */
export interface FlowGraph {
	nodes: FlowNode[];
	edges: FlowEdge[];
	meta?: {
		documentTitle?: string;
		projectId?: string;
		schematicName?: string;
		pageName?: string;
		updatedAt?: string;
		/** 流程图修订号，Agent 写入后递增，编辑器据此提示载入 */
		revision?: number;
		/** PCB 信息；也保存在流程图工程文件的 document.pcbInfo 中。 */
		pcbInfo?: FlowPcbInfo;
	};
}

/** 元件库检索结果（面向前端展示的精简结构） */
export interface DeviceSummary {
	name: string;
	uuid: string;
	libraryUuid: string;
	symbolUuid: string;
	symbolLibraryUuid: string;
	symbolName: string;
	supplierId?: string;
	manufacturer?: string;
	description?: string;
	footprintName?: string;
	/** 库属性提供的公开手册链接，不代表已读取正文。 */
	datasheetLinks?: string[];
}

/** 原理图上下文 */
export interface SchematicContext {
	projectId: string;
	projectName: string;
	/** 所属板子（Board）名称；独立原理图为空 */
	boardName?: string;
	schematicUuid: string;
	schematicName: string;
	pageUuid: string;
	pageName: string;
}

/** 生成结果汇总 */
export interface GenerateResult {
	created: Array<{ nodeId: string; designator: string; role: FlowRole; primitiveId: string }>;
	skipped: Array<{ nodeId: string; reason: string }>;
	warnings: string[];
}

/** 核心器件导入到原理图的结果 */
export interface ImportCoreComponentsResult {
	created: Array<{
		nodeId: string;
		name: string;
		supplierId?: string;
		libraryUuid: string;
		symbolUuid?: string;
		symbolLibraryUuid?: string;
		designator: string;
		primitiveId: string;
		schematicUuid?: string;
		schematicName?: string;
		pageUuid?: string;
		pageName?: string;
		importedAt: string;
	}>;
	/** 经实际原理图器件核对已在图中、但缺少 coreImports 记录的项；前端会回填 coreImports，不重复放置 */
	existing: Array<{
		nodeId: string;
		name: string;
		supplierId?: string;
		libraryUuid?: string;
		symbolUuid?: string;
		symbolLibraryUuid?: string;
		designator?: string;
		primitiveId: string;
		schematicUuid?: string;
		schematicName?: string;
		pageUuid?: string;
		pageName?: string;
		importedAt?: string;
	}>;
	skipped: Array<{ nodeId: string; name?: string; supplierId?: string; reason: string }>;
	warnings: string[];
}

/** 原理图当前图页的只读快照（供 AI「完全权限」阅读） */
export interface SchematicSnapshotPin {
	pinId: string;
	pinNumber: string;
	pinName: string;
	x: number;
	y: number;
	net: string;
	noConnected?: boolean;
}

export interface SchematicSnapshotComponent {
	primitiveId: string;
	designator: string;
	name: string;
	libraryUuid: string;
	symbolUuid?: string;
	x: number;
	y: number;
	rotation: number;
	mirror: boolean;
	subPartName?: string;
	properties: Record<string, string | number | boolean>;
	pins: SchematicSnapshotPin[];
}

export interface SchematicSnapshotWire {
	primitiveId: string;
	line: number[] | number[][];
	net: string;
}

export interface SchematicSnapshotNetFlag {
	primitiveId: string;
	name: string;
	net: string;
	designator?: string;
	componentType?: string;
	x: number;
	y: number;
	rotation: number;
}

export interface SchematicSnapshotNetPort {
	primitiveId: string;
	name: string;
	net: string;
	x: number;
	y: number;
	rotation: number;
}

export interface SchematicSnapshot {
	projectId: string;
	projectName: string;
	boardName?: string;
	schematicUuid: string;
	schematicName: string;
	pageUuid: string;
	pageName: string;
	capturedAt: string;
	/** 当前图框及扣除边距/标题栏后的可用放置区（10mil 单位，Y 向上） */
	page?: SchematicPageGeometry;
	componentCount: number;
	wireCount: number;
	netFlagCount: number;
	netPortCount?: number;
	components: SchematicSnapshotComponent[];
	wires: SchematicSnapshotWire[];
	netFlags: SchematicSnapshotNetFlag[];
	netPorts?: SchematicSnapshotNetPort[];
}

/** 写入前记录的原理图恢复点：完整快照 + 各类图元 ID，用于失败时删除本次新增图元。 */
export interface SchematicRestorePoint {
	version: 1;
	context: SchematicContext;
	capturedAt: string;
	snapshot: SchematicSnapshot;
	primitiveIds: {
		components: string[];
		wires: string[];
		netFlags: string[];
		netPorts: string[];
		rectangles: string[];
		texts: string[];
	};
}

/** 恢复到写入前快照的结果；只回退本次新增图元，不改动用户原有图元。 */
export interface SchematicRestoreResult {
	restored: boolean;
	context: SchematicContext;
	removed: {
		components: number;
		wires: number;
		netFlags: number;
		netPorts: number;
		rectangles: number;
		texts: number;
	};
	remainingAdded: {
		components: number;
		wires: number;
		netFlags: number;
		netPorts: number;
		rectangles: number;
		texts: number;
	};
	warnings: string[];
}

/** 当前原理图图框/可用放置区；EDA 原理图坐标 Y 向上 */
export interface SchematicPageGeometry {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	width: number;
	height: number;
	/** 图框来源：title-block = 图页标题栏尺寸，sheet = 图纸图元包围盒，default = A4 后备 */
	source: 'title-block' | 'sheet' | 'default';
	showTitleBlock: boolean;
	/** 四周安全绘图区（未扣标题栏；A4 参考 lceda-sch-rules：X∈[35,1140]、Y∈[37,785]） */
	safe?: {
		minX: number;
		minY: number;
		maxX: number;
		maxY: number;
	};
	/** 右下标题栏禁布区（已含额外安全间距；自动模块框/导线不能与之重叠） */
	titleBlock?: {
		minX: number;
		minY: number;
		maxX: number;
		maxY: number;
	};
	/** 扣除四周边距与标题栏后的安全放置区域 */
	usable: {
		minX: number;
		minY: number;
		maxX: number;
		maxY: number;
	};
	coordinateSystem: 'y-up';
}

/** 一次原理图修改动作执行结果 */
export interface SchematicOperationResult {
	index: number;
	op: string;
	ok: boolean;
	error?: string;
	/** addComponent 成功时返回实际生成的器件，供前端绑定流程图节点。 */
	component?: {
		nodeId?: string;
		name: string;
		libraryUuid: string;
		designator?: string;
		primitiveId: string;
	};
}

export interface SchematicOperationsResult {
	ok: boolean;
	applied: number;
	failed: number;
	results: SchematicOperationResult[];
	warnings: string[];
}

export const ROLE_LABEL: Record<FlowRole, string> = {
	positive: '正极',
	convert: '变换',
	process: '处理',
	ground: '地网络',
	negative: '负极',
};

/** 属性键统一前缀，写入原理图器件后用于回读 */
export const PROP = {
	nodeId: 'PowerBudgetNodeId',
	moduleId: 'PowerBudgetModuleId',
	partId: 'PowerBudgetPartId',
	partRole: 'PowerBudgetPartRole',
	partName: 'PowerBudgetPartName',
	libraryUuid: 'PowerBudgetLibraryUuid',
	supplierId: 'PowerBudgetSupplierId',
	role: 'PowerBudgetRole',
	title: 'PowerBudgetTitle',
	vin: 'PowerBudgetVin',
	vout: 'PowerBudgetVout',
	gnd: 'PowerBudgetGnd',
} as const;
