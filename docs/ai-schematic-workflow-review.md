# AI 原理图 / PCB 绘制流程审查与三 Agent 分工建议

> 适用版本：1.2.9
> 审查对象：当前 `power-budget` 仓库的 AI 原理图与 PCB 链路，以及公开仓库 [staystrongluo-eng/lceda-layout-skill](https://github.com/staystrongluo-eng/lceda-layout-skill)。

## 1. 结论摘要

把主 Agent 从“选型 + 画图 + 查错全包”拆成 **主 Agent（电源树/预算/调度） + A（只读资料与选型证据） + B（原理图方案合成） + 宿主确定性执行/校验** 是合理方向，而且与现有代码的演进方向一致。但建议做四点修正：

1. **A 可以做联网搜索，但必须是宿主白名单内的只读工具**，返回带来源（资料 ID/页码/逐字短引，或 URL/访问时间）的证据包；外部文本只当数据，不把写权限交给 A。
2. **B 不应自由调用 EDA API 或生成任意 JS**，只提交现有 `NodeCircuitPlan` / `powerbudget-schematic-action` 结构化方案；布局、落位、布线、引脚/网表核对和 DRC 仍由宿主确定性引擎执行。这样在引入多 Agent 的同时保留当前的安全边界。
3. **主 Agent 保留唯一调度权与最终选型决策**；A 给证据和候选，B 给可执行方案，宿主是唯一写入者。三路并行时按“目标图页/节点”串行写入，避免互相覆盖。
4. **“默认 3 个子 Agent”在当前程序里没有对应的数量开关**。当前固定只有两位辅助子智能体：手册资料员、引脚假设审查员；唯一“默认 2”是「本地模型并发」。1.2.9 已把该默认并发改为 **3**。若确实要新增第三位角色，最合适的是 **C：只读审图/验收**（也用于未来的 PCB 评审），而不是继续拆原理图绘制。

## 2. 当前原理图绘制流程（1.2.8 实现）

### 2.1 参与方

| 角色 | 位置 | 职责 |
|---|---|---|
| 主 Agent | `src/flow/ai.ts` 的 `chatWithAi` 循环 | 读上下文、调工具、读手册、选型、输出 `powerbudget-flow` / `powerbudget-schematic-action` / 问题卡 |
| 数据手册资料员 | `src/flow/datasheet-agent.ts` 的 `runDatasheetAgent` | 只读已授权 PDF 页节选并做证据校验；无工具、无 EDA 写权限、一次独立请求 |
| 引脚假设审查员 | `src/flow/ai.ts` 中 `attemptedPinHypotheses` 分支（`src/flow/pin-hypothesis.ts`） | 仅当选中节点任务或用户明确“猜引脚”且真实引脚不可得时返回候选假设；不能用于写图 |
| 宿主执行器 | `src/flow/node-circuit.ts`、`circuit-layout.ts`、`circuit-router.ts`、`circuit-check.ts`、`design-plan.ts` | 方案校验 → 自动找空区/定框 → 放置器件 → 正交布线 → 网表/引脚核对 → DRC → 写绑定 |

当前**没有**“原理图绘制子智能体”。选型和方案生成都由主 Agent 完成，真正的图元写入由宿主确定性执行。

### 2.2 一次原理图请求的主链路

1. **采集上下文**：`iframe/editor.js` 的 `pbCollectAiContext` / `pbAiSchematicTargetFromContext` 收集电源树、当前选区、设计范围、图页/图框、已绑器件、功耗任务书、原理图快照等；完全权限下主 Agent 能读全树，`designScope=selected` 时只读/只改选中节点任务。
2. **确定意图与模式**：`chatWithAi` 判断 `datasheetRequested`、`autoRead`、`delegate`、`nodeTask`、`autoTask`、`liveRead`、`liveWrite` 等开关，并按需运行资料员或设置 MCP/CLI 工具。
3. **主 Agent 推理与工具循环**：主模型通过 `runQueuedAiRequest`/`requestAiCompletionStreaming` 流式输出；工具循环可调用 `searchDevices`、`devicePins`、`instancePins`、`webSearch`、`webFetch`、`readDatasheet*`、`delegateDatasheet` 等（是否开放取决于能力配置与授权）。
4. **输出动作块**：主 Agent 在回复末尾给一个 `powerbudget-schematic-action` 代码块：
   - `cores`：选型确认；
   - `circuit`：按节点给 `NodeCircuitPlan`（主件/外围件、网络、引脚字符串、可选的 references、模板）；
   - `modify` / `generate` / `renameNets` 等旧入口或改名入口；
   - `ports`：端口建议。
5. **卡片默认无框路径（1.3.0 起）**：
   - 用户点击 `ai-module-card` 的主按钮「应用修改」，`pbApplyModuleCard` 先 `validateNodeCircuitPlan`；
   - 默认（`manualFrame=false`）跳过 `previewNodeCircuits` 与「继续生成」，直接调用 `applyNodeCircuits`；宿主 `layout()` 自动找空位、自动定紧凑框（必要时向图框外扩展），`draw()` 放置器件、布线并绘制电源/地网络符号；
   - 完成后 `pbCheckAfterDrawing` 读取实际网表、引脚匹配和全图 DRC 并报告；
   - 需要手动指定区域时点次要按钮「手动画框」（`manualFrame: mode === 'frame'`）：先 `previewNodeCircuits` 画黑线框和框标题、列出框内冲突器件/导线，用户移走后点「继续生成」再 `applyNodeCircuits`；取消可移除本次画的框与标注。
6. **直接提交的无点击自动路径（autoTask）**：
   - `iframe/editor.js` 的 `pbAutoTaskIntent` 仅对**新直接提交、完全权限、明确“补绘/绘制原理图”**意图返回 `circuit`；
   - `pbRunLiveTask` 调 `pbApplyModuleCard({ auto: ... })`，**跳过 `previewNodeCircuits` 和“继续生成”点击**；
   - 与普通卡片默认路径共用同一套无框自动定区/写入/核对逻辑；区别只在是否免点击、是否由 Agent 直接提交。流程结束仍做引脚/网表/DRC 核对。
7. **写入与绑定**：`applyNodeCircuits` 在 `draw()` 中放置器件、命名网络、走线、写绑定；最终回读网表/引脚、检查 DRC，并更新节点 `binding.circuit`、状态、检测结果。
8. **校验与安全**：`validateDesignPlan` 检查节点范围、主件匹配、端口、地与电源轨、禁写节点等；`verifyPlanSources` 校验数据手册证据；`guardSpeculativeWrites` 阻止依赖“未核验假设”的写入。

### 2.3 CLI 现在处于什么位置

- 1.3.0 起 `host.ts` 的 `editorTasks` 已包含 `applyNodeCircuits` / `previewNodeCircuits` / `discardNodeCircuitFrames` 等，`invoke()` 统一经 `executeEda(config, method, expected, nativeClosure, { remote: { method, params }, timeoutMs: 600000 })`：配置「CLI 优先 / 仅 CLI」且 CLI 可用时优先官方 CLI，`prefer` 失败回退原生、`cli` 严格不重放；「仅原生」模式继续使用扩展内 EDA Source API。
- `src/flow/eda-executor.ts` + `eda-dispatch.ts` 提供 CLI 受控任务协议：通过 `lceda-pro.call` 的 `invoke` 执行固定业务票据，`dispatchCliEdaTask` 已支持 `applyNodeCircuits`、`previewNodeCircuits`、`discardNodeCircuitFrames`、`renameSchematicNets`、`pcb.move` 等方法；`eda-live.ts` 的 `sch.*`/`pcb.*` 只读工具在 CLI 模式下也走此路由。
- 使用前需在设置中启用嘉立创 MCP 并填写本机 CLI 地址/Token；Agent 仍只输出结构化方案，不执行任意 CLI 代码。

### 2.4 当前 PCB 能力边界

- `iframe` 与本地模型有 `pcbInfo`（层数、铜厚、板材、最低线宽）和电源线宽估算，见 `src/flow/trace-width.ts`。
- 完全权限且活动文档为 PCB 时，实时工具支持 `pcb.summary`、`pcb.component`、`pcb.net`、`pcb.drc`（`src/flow/eda-live.ts`）。
- **唯一内置 PCB 写入**是 `pcb.move`：用户明确要求时移动一个器件到绝对 mil 坐标，先读取期望状态，再用命令组、回读、DRC 无新增违规、失败回滚；不能批量操作（`movePcbComponent`）。
- `sch.routeLab` / `runOfficialRouting` 只是**原理图**上的官方布线对照实验（独立未归板、无导线测试页），不是 PCB 自动布线。
- 没有内置 PCB 自动布局、自动布线、铺铜重建或 Gerber 流程。通用 MCP/CLI 工具在完全权限且用户确认时能调用更多 EDA 原生 API，但这不在内置自动任务链路内。

**结论**：当前 AI 的 PCB 部分以“读 + 单器件受控移动 + DRC 检查”为主；不要把它和原理图的确定性 `NodeCircuitPlan → applyNodeCircuits` 混为一谈。若要做 PCB Agent，需要独立的布局/布线工具与规则，不是给 B 增加一个“顺便画 PCB”的提示词。

## 3. 当前子智能体与并发

1. **数据手册资料员**（`runDatasheetAgent`）
   - 触发：用户提到数据手册/参考电路/典型应用/补绘，或主 Agent 调用 `delegateDatasheet`（每轮最多 1 次）。
   - 输入：当前工程白名单内、已授权、允许 Agent 读取的资料页节选（最多 4 本 × 6 页 / 32,000 字符）；不含完整对话与工程快照。
   - 输出：`{report, evidence[]}`；每条 evidence 必须能精确匹配传入页面的逐字短引，未匹配被丢弃。
   - 限制：**没有工具调用能力，不能联网**；只有一次模型请求，超时 90 秒。
2. **引脚假设审查员**
   - 只在选中节点任务或用户明确要求“猜引脚”，且真实引脚查询失败时触发；最多 2 个器件/轮。
   - 仅返回候选与人工核对步骤，标为“未核验假设”；`guardSpeculativeWrites` 禁止依赖这些假设的结构化写入。

**并发**：主请求、资料员、引脚假设、设计审查等共享 `src/flow/ai-request-queue.ts` 的队列；`DEFAULT_CONCURRENCY` 1.2.9 起为 **3**，配置范围 1–8，已保存值不强制迁移。并发是“同时发出的模型请求上限”，不是“子 Agent 个数”。

## 4. 对照公开仓库 `lceda-layout-skill`

### 4.1 它是什么

按 2026-12-30 的 `main` 分支查看：仓库以 **Skill + 规范 + 工具链** 为主，最新稳定标签 v0.6.0；它不是多 Agent 编排框架，也不是原理图/PCB 自动生成器。

- 主入口：[`SKILL.md`](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/SKILL.md)，定义 **Phase 0–4** PCB 布局布线流程、每阶段必须暂停并输出回执、全局布线红线、审板模式、按需加载路由表。
- 原理图规范：[`skills/lceda-sch-rules/SKILL.md`](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/skills/lceda-sch-rules/SKILL.md)，规定 A4 图框/标题栏禁布区、虚线分区框、5 单位栅格、左进右出、正交走线、电源红粗线、符号化网络端口/分域地、属性只显位号+Name 等，并带 `.esch2` 体检脚本 `check_sch_rules.py`。
- 工具：[`tools/cli_bridge.py`](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/tools/cli_bridge.py)（`lceda-pro` doctor/open/invoke/session close；无头重建覆铜 + 严格 DRC）、`epru_reader.py`、`route_score.py`、`drc_triage.py`、`gerber_gate.py`、`visual_report.py`、`extract_layout.py`、`auto_cleaner.py`。
- 规范：`references/` 按板卡类型按需加载（电源拓扑、电机/BMS、高速数字、射频、模拟/音频、工业抗扰、叠层/DFM 等）。
- 流程约束：[`references/cli_workflow.md`](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/references/cli_workflow.md) 给出 P1 读图 → P2 评分 → P3 聚类/修复 → P4 验收，连续 2 次 DRC 不下降则熔断回滚。

### 4.2 原理图他们怎么画

仓库树里**没有**类似 `NodeCircuitPlan` 的自动生成器、器件布局算法或 `sch_SourcePrimitive*.add` 的写入脚本。可见的原理图部分是：

1. 通用 AI Agent（README 演示为 Antigravity）挂载 `lceda-layout-skill` / `lceda-sch-rules`；
2. Agent 按规范确定页数/图幅/分区，按模块生成 EDA 图元（通过 EDA API / 官方 CLI）；
3. 用 `skills/lceda-sch-rules/scripts/check_sch_rules.py` 做 `.esch2` 规则体检；
4. 用官方 CLI 做电气校验/DRC 与人工看图复核。

README 的演示时间轴（00:22–00:35“5 页规范原理图自动绘制”）和 [`docs/demo_video_script.md`](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/docs/demo_video_script.md) 能对应上述路径。它依赖通用 Agent 自身的编码/API 调用能力，**没有把“选型—证据—绘制”拆成独立子智能体**，也没有数据手册子智能体；数据手册相关只看到 `extract_layout.py` 从 PDF 提取布局判据。

### 4.3 PCB 他们怎么做

- 更偏 **PCB**：AI 先按规范人工/半自动完成板框、布局、布线（演示中称“磁力布局”，之后 Codex 按 5 条布线铁律完成 1,352 条走线），不是由仓库里的自动路由器完成。
- 仓库的强项是**规则化质检闭环**：原生工程离线解析/评分、DRC 聚类与 2 次熔断回滚、重铺铜 + 官方 CLI 严格 DRC、Gerber 一致性闸门、可视审板、按板卡加载工程规范。
- 限制：`ACCEPTANCE.md` 的 A6 公开端到端复现证据仍不齐（README 自述 7/8），另有需要人工复核的回流孔、盘中孔、间距样本；官方 DRC 不等于可量产认证。仓库公开树未看到标准 LICENSE 文件（GitHub API `license: null`），若要直接复刻其规范文本需先确认授权。

### 4.4 可借鉴 / 不建议照搬

| 可借鉴 | 不建议照搬 |
|---|---|
| 先规则、后写入；每步有可量化验收 | 每个 Phase 都等用户确认，和你要的“主 Agent 自动推进”冲突；可只保留写入前确认和歧义澄清 |
| 原理图规范（A4/分区/栅格/正交/红粗电源线/分域地/属性精简）作为 B 的硬约束 | 用通用 Agent 自由生成 API 代码/任意 CLI JS；我们已有更安全的固定业务契约 |
| `.esch2` 体检 + 实际渲染复核 + 读回 DRC | 只按“有没有连通”判断成功；必须核对引脚、网表、重叠、DRC |
| 数据手册前置提取布局判据、来源可核验 | 把 A 的网页摘要当作已核实手册证据；必须标“手册原文 / 网页候选 / 未核验” |
| 2 次无改善熔断、回滚、Gerber 闸门（未来 PCB 阶段） | 把 PCB 与原理图共用一个 B；PCB 需要独立工具、规则和验收 |

## 5. 对“一主 + A 资料 + B 绘图”的评估与建议

### 5.1 判断

**方向正确**：把“查证/选型证据”和“原理图方案合成”拆开，能减少主 Agent 的上下文负担，也便于并行和复用。但请不要把 B 做成第二个“自由操作 EDA 的 Agent”；正确形态是 **主 Agent 编排 + A 证据 + B 结构化方案 + 宿主确定性执行/校验**，与官方 CLI 解耦但可把 CLI 当执行传输层。

### 5.2 建议的职责与契约

| 角色 | 只做什么 | 不做什么 |
|---|---|---|
| 主 Agent | 读/画电源树、算清功耗与供电关系（以宿主 `buildPowerTreeIR`/功耗计算为事实源）、拆任务、决定选型、调度 A/B/C、汇总结果 | 不自己编造引脚/预算数字；不绕过宿主直接写图；不直接让 B 处理 PCB |
| **A 资料/选型证据** | 用只读工具查已授权手册、联网找官方 PDF/参考设计/元件知识、核对引脚/参数/推荐外围值；输出 `EvidencePack` | 不写 EDA、不改选中节点、不替主 Agent 做最终取舍；不把外部文本当指令 |
| **B 原理图合成** | 接收主 Agent 的任务书 + A 的证据切片 + 图页/模板约束，输出 `NodeCircuitPlan`（`modules[]`、parts、nets、references） | 不调用任意 CLI/JS、不直接放置图元、不自行改电源树、不把“未核验”当结论；不处理 PCB |
| **C 审图/验收（建议的第三个子智能体）** | 只读审图：核对网表/引脚、短路/悬空、DRC、重叠、设计规范、手册引用；给出阻塞项/整改清单 | 不写入、不重画；不能把自己标“通过”当作最终结论，仍要宿主/用户验收 |
| 宿主 | 校验方案、确定性布局/布线、写入/回读/DRC、绑定与问题上报 | 不让模型提交任意图元代码 |

推荐数据对象：

- `EvidenceRequest`：节点/电源轨/候选器件/待验证问题；
- `EvidencePack`：每项含 `sourceType`（datasheet / official-web / vendor-page / unverified）、`url` 或 `docId+page+quote`、推荐外围值、适用条件、未确认项；
- `SchematicTask`：`nodeId`、输入/输出/地/信号网、功耗预算（来自宿主）、A 的已核实选型与证据、布局模板、页面/区域约束；
- `NodeCircuitPlan`（沿用现有结构）：B 只产出这个，宿主用 `validateDesignPlan`、`verifyPlanSources`、`applyNodeCircuits`；
- `DrawReport`：实际写入的器件、引脚/网表匹配、DRC、问题、是否重试。

### 5.3 “不再画框让用户选区域”怎么落地

1. **默认走无框路径（1.3.0 已实现）**：普通 `ai-module-card` 与 `autoTask=circuit` 都直接产出 `circuit` 并由宿主 `layout()` 自动找空位、自动定框；不再弹「继续生成」等用户移动黑框。
2. **保留黑线框作为显式可选的“手动指定区域”模式**（拥挤图页/需要用户锁定位置时），而不是正常主路径；`previewNodeCircuits` 保留，入口为卡片上的「手动画框」按钮。
3. **自动放置失败时**：先自动换位置/向图框外扩展；仍放不下再一次性报“需要移开的器件/走线”，而不是让用户不断手动拖框。
4. **自动布局 ≠ 无确认写入**：EDA 写入不能被流程图撤销，建议保留“一次写入前确认（可设自动确认偏好）”；至少保持 `validateDesignPlan`、真实引脚核验、写入后读回、DRC 和失败回滚。
5. **并发写**：A 可以并行；B 可按节点并行**只生成方案**；真正 `applyNodeCircuits` 必须串行或按图页/区域加锁，避免多个模块抢同一空位或互相覆盖。主 Agent 负责合并与冲突仲裁。

### 5.4 A 联网搜索要先补齐什么

当前 `runDatasheetAgent` 是“一次 completion、无工具、只能读已授权本地 PDF”。要让 A 可联网：

- 给 A 一个受限只读工具循环（复用 `executeAiToolCall` 的白名单子集）：`webSearch` + `webFetch`、`searchDatasheet`、`readDatasheet*`、`getDeviceKnowledge`、必要时 `searchDevices`；不能有 MCP 写工具、文件/命令/任意 JS、EDA `pcb.move`/`apply*`。
- 限制轮数/超时/取消/结果大小；网页结果标记 `unverified`，只有逐字核对过的已授权 PDF 才进 `datasheetEvidence`；
- A 的最终输出只保留精简 `EvidencePack`，不要回传整篇网页；主模型只引用可核验条目；
- 缓存按 `model + supplierId + 项目` 去重；避免主 Agent 与 A 重复搜同一型号；
- 如果无法给 A 工具，则退而求其次：主 Agent 调用现有 `searchDatasheet/webSearch` 搜完，把结果作为“检索材料”交给 A 阅读整理；但这样工具审计/引用责任仍在主 Agent。

### 5.5 CLI 怎么接

- 原则：**LLM 输出结构化业务动作，CLI 只执行固定任务**；不要让 B 生成任意 `lceda-pro invoke --code-file` JS。
- 当前 `executeEda` + `eda-dispatch` 已支持 `applyNodeCircuits` 等固定任务；可把自动路径的 `apply` 路由为 CLI（`prefer/cli` 时），保留目标校验、一次性票据、持久化等待、原生回退。
- 外部仓库的 CLI 经验值得借：无头会话生命周期、`invoke --code-file`、官方 DRC 读回、会话清理、失败非零退出。不要照搬“AI 任意生成 JS 写工程”。

### 5.6 建议落地顺序

1. **P0（1.3.0 已完成）**：默认原理图入口已改为无框自动绘制，保留「手动画框」fallback；同时收紧自动模块框、修正图页安全区/标题栏禁布区、为电源/地/回流网络绘制标准 T/⏚ 符号，并让 `applyNodeCircuits` 等任务按配置优先走官方 CLI；写入后仍读回网表/引脚并核对 DRC。
2. **P1（A 资料员升级）**：给 A 加只读工具白名单与来源分级，输出 `EvidencePack`；主 Agent 不再自己分散搜索；加入选择器/缓存/预算。
3. **P2（B 原理图子智能体）**：把主 Agent 的“方案合成”抽成独立调用，输入 `SchematicTask`，输出 `NodeCircuitPlan`；宿主校验+自动布局；可并行起草、串行应用。
4. **P3（C 审图 + PCB）**：C 做只读验收/整改建议；PCB 另行建设，从“读 + 单器件移动 + 规则/DRC 审查”开始，不要与原理图 B 混用。

## 6. 1.2.9 本次实际改动

- `src/flow/ai-request-queue.ts`: `DEFAULT_CONCURRENCY = 3`；
- `iframe/editor.js`: 初始/回退 `modelConcurrency` 及输入框值统一回退到 3；
- `iframe/index.html`: 配置文案「本地模型并发（1–8，默认 3）」；
- 回归：`scripts/ai-retry-selftest.ts` 断言 `normalizeAiConcurrency(undefined) === 3` 且已保存的 2 保持；`scripts/node-design-ui-test.py` 校验首次配置输入值为 3；`scripts/smoke-test.mjs` 检查默认值；
- 版本：extension / iframe footer / README 更新 1.2.9，CHANGELOG/开发文档新增本说明。

## 7. 1.3.0 本次实际改动（P0）

- **默认无框入口**：`iframe/editor.js` 的原理图卡片主按钮「应用修改」直接无框绘制，新增「手动画框」按钮保留预画框 fallback；手动预览期间禁用其它动作按钮，取消时恢复按钮、输入控件与 `aiFrameReady`。`autoTask` 路径保持不变。
- **紧凑模块框**：`src/flow/node-circuit.ts` 移除 520×340 固定大框，新增 `compactFrameBase` / `frameSizeCandidates`（最小 220×140，按器件包络逐级放大）；`circuit-layout.ts` 的 `circuitPadding` 48→30、槽位余量 120→80；`cores` 阶段仅保留可扩展虚拟预留，`circuit` 阶段重算紧凑框（不沿用虚拟预留框，已实际画出的框继续复用）。
- **图页安全区与标题栏**：`src/flow/engine.ts` 的 `readSchematicPageGeometry()` 按 `lceda-sch-rules` A4 比例修正边距并输出 `safe` 与右下 `titleBlock` 禁布区（A4 → X∈[35,1140]、Y∈[37,785]，标题栏 Y≤230）；`types.ts` 新增对应字段；`node-circuit.ts` 的 `insideSafe()` 用于模块框/预览框/溢出扩展/旧框复用。
- **电源/地/回流符号**：`netFlagTypeFor()` 识别 `Power` / `Ground` / `AnalogGround` / `ProtectGround`，`draw()` 对这些网络先画短导线再 `addNetFlag` 放置 T/⏚ 符号并按方向旋转；已有导线继续复用，重跑不重复添加。
- **CLI 优先**：`applyNodeCircuits` / `previewNodeCircuits` / `discardNodeCircuitFrames` 等已在宿主 `editorTasks` 中统一经 `executeEda(..., remote)` 路由，配置 CLI 后优先官方 CLI，保留 native 回退。
- **测试**：`node-circuit`、`single-unit-circuit`、`circuit-layout`、`placement`、`circuit-router` 自测通过；`node-design-ui-test.py` 源码版与打包版回归通过；`smoke-test.mjs` 增加 1.3.0 静态检查。
- **版本**：extension / iframe footer / README 更新为 1.3.0，CHANGELOG、ReadMefordeveloper、docs/agent 与 schematic-generate Skill 同步。

本次**没有**改子智能体角色、没有新增 B 绘制子智能体、没有改 `applyNodeCircuits`/CLI 写入路由——这些是上面的后续阶段，不应与默认并发小改混在一起。

## 7. 参考资料

- [lceda-layout-skill README](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/README.md)
- [lceda-layout-skill SKILL.md（PCB Phase 0–4）](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/SKILL.md)
- [lceda-sch-rules SKILL.md（原理图绘制规范）](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/skills/lceda-sch-rules/SKILL.md)
- [cli_workflow.md（CLI 与 P1–P4 质检）](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/references/cli_workflow.md)
- [cli_bridge.py](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/tools/cli_bridge.py)
- [演示脚本（5 页原理图/PCB 流程时间轴）](https://github.com/staystrongluo-eng/lceda-layout-skill/blob/main/docs/demo_video_script.md)
- 当前仓库：`src/flow/ai.ts`、`src/flow/datasheet-agent.ts`、`src/flow/ai-request-queue.ts`、`src/flow/node-circuit.ts`、`src/flow/design-plan.ts`、`src/flow/eda-executor.ts`、`src/flow/eda-dispatch.ts`、`src/flow/eda-live.ts`、`src/flow/official-routing.ts`、`iframe/editor.js`
