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
	x: number;
	y: number;
	width?: number;
	height?: number;
	status?: string;
	binding?: FlowBinding;
	/** 生成结果：器件图元 ID */
	primitiveId?: string;
	/** 节点内部 SVG（形状、标题、meta 文本、状态标记），导入时原样还原 */
	svg?: string;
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
}

/** 原理图上下文 */
export interface SchematicContext {
	projectId: string;
	projectName: string;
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
	role: 'PowerBudgetRole',
	title: 'PowerBudgetTitle',
	vin: 'PowerBudgetVin',
	vout: 'PowerBudgetVout',
	gnd: 'PowerBudgetGnd',
} as const;
