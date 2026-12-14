# 更新日志

## 0.3.5

- 双击节点跳转不再隐藏浮窗，改为收缩成紧凑栏（380×44），点「展开」恢复原尺寸。
- 新增 `collapseWindow` / `restoreWindow` 桥接（`modifyIFrame`），并记住收起前的窗口尺寸。
- README 补充原生「收起」按钮无程序化接口的说明。

## 0.3.4

- 节点可绑定原理图矩形框：读取选区时记录矩形图元 ID 与包围盒，定位时按框区域 `zoomToRegion` 适应缩放。
- 关联电路面板新增只读预览图（`sch_Document.renderRegion`），矩形框区域直接显示截图。
- 双击带关联电路的节点：收起流程图浮窗、打开对应图页、选中电路并适应缩放。
- 原理图菜单新增「绑定选中电路到流程图」，用于替代当前客户端不支持的原理图右键菜单；进入选节点模式后点击节点完成绑定。
- 新增 `renderCircuitPreview`、`takePendingBind` 桥接方法与 `bindCircuitToFlowMenu` 导出。

## 0.3.3

- 移除右侧检查器顶部「INSPECTOR / 节点」大标题，列表直接从内容区开始。
- 加粗「流程图节点」「EDA 编辑器」两个分组标题。
- 参数、连线、EDA 编辑器子页的「‹ 所有节点」改为明确的「← 返回」按钮，点击回到检查器列表。

## 0.3.2

- 移除工具栏「EDA 联动」按钮，联动能力并入右侧检查器：新增「EDA 编辑器」分组（系统日志 / Agent 生成流程图 / 当前原理图）。
- 节点树新增「收起 / 展开」，可折叠节点分组，保留分组标题与 EDA 编辑器入口。
- 「AI 对话」按钮改名为「AI」并去掉星标；新增「文件」菜单，支持导出 / 导入流程图工程（JSON，含连线与绑定信息）。
- 节点可绑定原理图的一段电路：读取 EDA 当前选区（图元 ID + 位号），支持定位与解除。
- 「从原理图同步」「生成到原理图」移入「当前原理图」视图；Agent 设置支持空白画布自动载入与默认参考地。
- 新增导出函数 `powerBudgetCaptureSelection`、`powerBudgetFocusCircuit`。

## 0.3.1

- 新增 `` ` ``（反引号）快捷键：一键切换连线方向（单向 ↔ 双向），并同步工具栏按钮状态。
- 「从原理图同步」「生成到原理图」从菜单移到流程图编辑器的 EDA 联动面板，菜单只保留编辑器入口。
- 新增 Agent 绘图接口：`powerBudgetApplyFlow`（replace/merge/removeNodes）、`powerBudgetGetFlow`，流程图保存带修订号。
- 编辑器每 5 秒检查 Agent 写入更新，面板「载入 Agent 流程图」会提示并支持载入；空白画布自动载入。
- 新增 `docs/agent.md`（流程图 JSON 协议与协作流程），README 补回界面与快捷键说明。
- 拉取官方参考仓库到 `references/`（不参与打包）。

## 0.3.0

- 新增电源树与原理图双向绑定：流程图节点生成真实器件、导线与网络符号，原理图回读重建流程图。
- 新增元件库检索与节点器件绑定面板。
- 新增 Agent / CLI 调用接口：`powerBudgetStatus`、`powerBudgetSync`、`powerBudgetGenerate`、`powerBudgetSearchDevices`。
- 新增 `scripts/api-probe.js` 实测脚本与 `scripts/smoke-test.mjs` 冒烟测试。
- 更新扩展描述与菜单。

## 0.2.X

### 内部开发版本

更新绘制流程图的一切工具。
