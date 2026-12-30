# 电源预算 · 开发者文档

> 面向使用者的介绍、安装与快速上手请看 **[README.md](./README.md)**。
> 本文档面向开发者与贡献者，记录设计目标、实现细节、版本变更与测试方法。

#嘉立创EDA AI生态热身赛 #嘉立创EDA #EasyEDA

嘉立创 EDA 专业版扩展工程，用可读、可控的电源流程图辅助原理图设计。

## 1.3.4：空图页/缺件绑定的重新选型与重建

**根因**：核心选型联合放置（或节点电路补绘）会从节点的 `binding.primitiveId`、`binding.circuit.moduleParts`、`selectedDevices` 与 `coreImports` 收集候选图元 ID。用户删除原理图器件后，流程图仍保留这些旧引用；即使当前页已经没有对应图元，`preparePart()` 也会把旧 ID 当作“必须复用”的器件，最终在 `page.byId.has(existing)` 处抛出“core 不在目标图页，不能重复创建”。

**空图页重建**：`prepare()` 通过 `page.byId.size === 0` 判断目标页没有任何器件。此状态下，对旧 `binding.circuit` 匹配当前工程/图页（或没有明确其他页信息）的节点，调用 `clearEmptyPageBinding()` 清除 `primitiveId`、`designator`、`circuit`、`libraryUuid`、`symbolUuid`、`symbolLibraryUuid` 与 `coreImports`，再按本次方案创建新器件；`gndNet`、`pairedNegativeId`、`vin/vout`、`coreSelections` 等流程/选型元数据保持不变。这样旧模块已删除后，同型号或换型号重新选型都能在当前空页生成，并会取得当前页的新位号/图元 ID。

**单节点缺件**：页面已有其他器件时，`preparePart()` 只把当前页真实存在（`page.byId.has(id)`）的绑定图元、`coreImports` 与 `selectedDevices` 纳入复用候选；已删除的旧引用被忽略，随后按方案重新放置。仍有实际图元存在时继续严格核对供应商编号、位号、节点/模块归属与多部件分组，不会重复放置或覆盖其他器件。明确绑定到其他工程/图页的旧 `circuit` 仍由 `prepare()` 的“绑定在别的工程或图页”守卫拒绝，避免跨页重复创建。

**测试**：`node-circuit-selftest.ts` 增加空页旧 U2 绑定 + coreImports 指向已删除器件时同型号重新选型、空页旧模块换型重建、已有 U1 页面中单节点旧引用重新放置并生成 U2，以及原有显式跨页 circuit 绑定拒绝用例；真实 EDA 4.1.140 空页实测重建 U1，并在非空页用失效绑定继续放置 U2。`smoke-test.mjs` 增加 1.3.4 静态检查。

## 1.3.3：联网搜索默认 25 轮、历史与消息上限 25、新原理图版面与 netPorts 回滚

**搜索与历史默认值**：`src/flow/ai.ts` 将 `AI_DEFAULT_SEARCH_ROUNDS` 拆分为 `AI_DEFAULT_DEVICE_SEARCH_ROUNDS = 15` 与 `AI_DEFAULT_WEB_SEARCH_ROUNDS = 25`，`normalizeAiSearchRoundLimits()` 缺省分别回退 15 / 25；显式保存的轮数仍优先使用（`null` 表示不设上限）。`iframe/editor.js` 的 `AI_DEFAULT_DEVICE_SEARCH_ROUNDS` / `AI_DEFAULT_WEB_SEARCH_ROUNDS`、配置归一、默认配置与保存回退同步更新，`iframe/index.html` 的搜索提示改为「默认元件库搜索 15 轮、联网搜索 25 轮」。`AI_HISTORY_MAX_CONVERSATIONS` 由 30 改为 25，`iframe/editor.js` 的 `AI_CONVERSATION_LIMIT` 由 30 改为 25、`AI_REQUEST_MESSAGE_LIMIT` 由 24 改为 25；`getAiHistory()` / `saveAiHistory()` 按 25 条截断或拒绝，历史列表与新建对话提示随常量显示，每次请求发送 `pbAiConversation.slice(-25)`。每条对话仍最多保存 100 条消息；轮数定义、每轮最多 4 次调用与 MCP 3 轮 / 6 次保护不变。

**新版原理图版面**：`FlowCircuitBinding` 新增 `wiringStyle?: 'netports'`。`node-circuit.ts` 的 `inspectPage()` 读取 `netport` / `netflag` 图元；方案含单端信号网络（将绘制网络端口）时，`prepare()` 调用 `circuitLayout(node, plan, { netports: true })` 预留横向标签空间，并检查 `sch_PrimitiveComponent.createNetPort`。`draw()` 将非 existing 的 trace 分类：电源/地/回流进入 `flagItems`，本模块内只有一个端点且不是电源/地/回流的网络进入 `netPortTraces`，其余走导线布线。`groupFlagTraces()` 将同网络、同侧、同类型的电源/地引脚按器件分组：主芯片按器件与侧分组，外围件按邻近关系成组（同组外围件间距 ≤150）；单引脚保持独立短引线，多引脚组由 `drawFlagCluster()` 画共轨：左右侧电源轨接向上方、地轨接向下方；顶/底边引脚先竖直引出到独立 y 车道再横轨，并按出线方向翻转电源/地符号。同侧多组共轨在距引脚 15/20/25/30 的车道中选用不与既有导线、符号锚点重叠或 T 接的车道；无安全车道时退化为逐引脚短引线。`placeFlag()` 对非 Power 符号调用 `sch_SourcePrimitiveText.add`，在符号旁写完整地网名；`netFlagTypeFor()` 将 AGND 归为 AnalogGround、PGND 归为 ProtectGround，DGND/GND 归为 Ground。`netPortTraces` 先画短导线到引脚外端点，再调用 `createNetPort('IN', name, x, y, rotation, false)`；旋转按 EDA 4.1.140 `getPrimitivesBBox` 实测校准为左 0 / 右 180 / 上 90 / 下 270，随后校验返回的图元 ID 与实际名称。`circuitLayout()` 的 `preferredSize()` 会计入同一槽位多颗滤波/去耦件沿槽位方向排开的额外尺寸、顶/底单端端口的纵向文字预算，并按最长网络名调整端口与外围件间距；避免小框 `locate` 失败后被 `overflowFrame` 放到图框外。`AI_AGENT_DRAWING_PROMPT` 与 `Skill/schematic-modify/SKILL.md` 同步要求：LDO 列出输入/输出滤波电容，MCU 列出各电源域去耦电容与外部晶振/负载电容，激光雷达/传感器/连接器模块列出电源入口去耦电容；模块内部晶振/负载电容、反馈/复位 RC、去耦用 `kind:"local"`；小功率地按用途使用 DGND/AGND/GND，高功率 Buck 开关回路与电机驱动功率地使用 PGND。程序只排布方案中给出的真实器件，不补造缺失器件、参数或引脚；去耦/滤波器件是否齐全仍由 Agent 方案与人工复核保证。

**旧模块兼容与幂等**：`prepare()` 中 `legacyWiring = Boolean(old?.moduleComplete && old.wiringStyle !== 'netports')`。已完成的旧模块继续走原逐引脚短引线加独立网络符号样式（不加共轨、不放置网络端口、不写地网名文字）；未完成旧模块与新模块按新样式绘制，画出电源/地符号或网络端口时记录 `wiringStyle: 'netports'`。新样式完整模块在同器件、同 role/位号/图元、同 `expectedNets`、原图元仍在且非预览的 `circuit` 阶段重跑时，直接复用已保存绑定并跳过绘制，不重复放置器件、网络端口、导线或地标签；其余重跑仍受原有导线复用与手工线保护约束。网络顺序变化、旧绑定缺少 `expectedNets` 或方案新增引脚等未命中短路的非短路重跑，会从旧绑定延续仍存在的端口/电源地符号/地网文字/导线引用及 `wiringStyle`，避免重算后丢失旧图元绑定。`draw()` 通过 `registerWire()` 校验每次新增导线的实际网络，发现被并入其它网络立即报错；`applyNodeCircuits()` 在持久化与画布一致性屏障之后回读存活导线，清理 Source API 合并线组时消失的旧 stub/trunk ID，并同步修正 `primitiveIds` 与 `count`。

**恢复点 netPorts**：`types.ts` 新增 `SchematicSnapshotNetPort`，`SchematicSnapshot` 增加 `netPorts` / `netPortCount`，`SchematicRestorePoint.primitiveIds` 与 `SchematicRestoreResult` 的删除/残留计数增加 `netPorts`。`engine.ts` 的 `readSchematicSnapshot()` 读取 `sch_PrimitiveComponent.getAll('netport')`（读取失败按空列表处理；网络名 `getState_Net` 为空时回退 `getState_Name`），`readRestorePrimitiveIds()` 将其纳入基线（旧 EDA 缺少 netport 读取时按空清单继续），`RESTORE_PRIMITIVE_KINDS` 增加 `netPorts`。`restoreSchematicRestorePoint()` 按 `netFlag → wire → text → rectangle → netPort → component` 顺序删除新增图元：网络端口优先调用 `sch_PrimitiveComponent.delete(id)`，返回 false 或抛错时回退 `sch_SourcePrimitiveComponent.remove({...identity, primitiveId, withWires:false})`；残留回读、删除失败告警与计数同步覆盖网络端口。旧版恢复点缺少 `netPorts` 时，恢复开始以当前网络端口清单为基线，兼容保留既有端口。1.3.2 的跨 EDA 工程不自动切换、写入后 DRC/电气问题只报告不回滚边界保持不变。

**测试**：`schematic-restore-selftest.ts` 增加 `netport` 基线、六类图元删除顺序（网络符号→导线→文本→矩形→网络端口→器件）、残留与重试、既有端口保留及旧版恢复点缺少 `netPorts` 的兼容断言；`node-circuit-selftest.ts` 增加 MCU 单端信号 IN 端口四向旋转、电源/地共轨与同侧轨道分离、顶/底边交错电源地共轨、⏚ 地网名文本、PGND/AGND 符号与标签、同方案重跑不重复放置、网络顺序变化时保留端口/地符号绑定及增量新增网络的轨道避让；`circuit-layout-selftest.ts` 验证网络端口横向留白、MCU 晶振/去耦/复位/调试布局、同槽多颗滤波电容及顶底端口标签的尺寸估算；`ai-selftest.ts` 覆盖默认 15/25 轮与 25 条历史上限；`node-design-ui-test.py` 覆盖默认轮数配置与恢复点 `netPorts` 字段；`smoke-test.mjs` 增加 1.3.3 静态检查（含消息窗口、网络端口/共轨/地标签/PGND/AGND、netPorts 回滚与提示词规则）。

## 1.3.2：冻结请求流程与目标页，写入前快照与失败自动恢复

**请求上下文冻结**：`pbAiRequestAssistantReply()` 在发送请求时把 `requestDoc`、`requestKey` 和 `pbAiCloneFlowGraph(pbGraph())` 深拷贝写入 `generation.owner` / `generation.requestGraph`。`pbRunLiveTask()` 的 `verify()` 只校验请求目标字段、任务仍未暂停、生成上下文仍有效与原理图写入能力，不再比较 `pbDesignFlowKey()`、当前选区 `focusIds`、`activeDocument`、`pbContext` 的页/工程或 `pbAiSchematicTargetMatchesCurrentFlow()`；自动补绘开始写入前由 `pbAiEnsureTargetPageForAuto()` 在同一工程内调用 `openFlowchartBoardSchematic`（指定 `targetPageUuid`）切回请求时图页，并调用 `pbApplyBoardContext()` 同步界面上下文。`pbSyncRenamedNets()` 也先激活原流程图标签并按原目标页复检。跨 EDA 工程不会自动调用 `openProject`（该接口会直接丢失当前工程未保存内容），而是明确提示切回原工程。

**写入事务与流程绑定回滚**：新增 `pbApplyModuleCardTransactional(options, retryLimit=1)`，卡片点击和 `autoTask=circuit` 都通过它进入 `pbApplyModuleCard()`。`pbApplyModuleCard()` 支持传入冻结的 `owner`/`graph`/`context`，写入结果以实时绑定为基准合并，显式带入本次填写的参考地，保留等待期间对节点标题、端口与其它绑定的修改；节点已缺失时告警跳过，不阻断原理图生成。每次实际预画框或补绘前，`captureBeforeWrite()` 先再次定位目标页并调用 `captureSchematicRestorePoint`；若写入抛错、返回不完整模块或预画框部分节点无效，`tx.flowState` 记录受影响节点的 `dataset`、`doc.boardBinding` 与按钮状态，事务先调用 `restoreSchematicRestorePoint`，再由 `pbAiRestoreFlowBindings()` 恢复并保存，随后自动重试一次（默认 `retryLimit=1`）。恢复失败时不重试并抛出核对图页的明确错误；最终报告包含首次未完整完成、已恢复并重试的说明。核心件、默认补绘、手动画框预画统一走该事务；手动确认弹窗在重试时跳过，预画框「继续生成」仍复用原快照中的框。`pbCheckAfterDrawing` 的 DRC/电气核对仍在写入成功后报告问题，不作为回滚条件。

**恢复点引擎与桥接**：`src/flow/types.ts` 新增 `SchematicRestorePoint`（`version:1`、完整只读 `snapshot`、`context`、`capturedAt` 与五类图元 ID 基线）和 `SchematicRestoreResult`（`restored`、删除/残留计数、`warnings`）。`src/flow/engine.ts` 的 `captureSchematicRestorePoint(contextOverride?)` 会激活目标页、等待画布同步、读取全部图元 ID 与 `readSchematicSnapshot()`，读取期间页被切走则拒绝继续；`restoreSchematicRestorePoint(point)` 重新定位原页，按当前 ID 与基线差集删除新增图元，顺序为网络符号（`removeNetFlag`）→导线→文本→矩形→器件（`remove` 且 `withWires:false`），等待 `waitForPersistReady` / `waitForAllDocsConsistent` 后最多两次回读并重试删除；已有图元缺失或仍有新增残留时返回 `restored:false` 与告警，绝不改写或删除基线中的用户图元。`src/flow/host.ts` 的 `invokeNative` 增加 `captureSchematicRestorePoint` / `restoreSchematicRestorePoint`；两者不加入 `editorTasks`，因此 CLI 模式的活动文档锁不会阻断回滚。

**边界**：恢复点基于“写入只新增图元”的自动补绘/节点设计写入模型，适合回退本次新增器件、导线、网络符号、模块框与标注；它不重建被用户或其它操作删除的既有图元，也不用于撤销结构化改图/网络改名的既有图元修改（改网名仍由 `renameSchematicNets` 的逐组校验与组内回滚负责）。跨工程切换与写入后的 DRC/电气问题不作为自动回滚条件。

**测试**：新增 `schematic-restore-selftest.ts`，mock EDA 校验捕获时切页、快照/ID 基线内容、五类新增图元删除顺序、残留在二次恢复时清除、幂等、基线缺失与切页后恢复；`node-design-ui-test.py` 新增等待期间改标题/选区并切页仍自动写入并绑定原节点、首次部分写入时 `capture→apply→restore→capture→apply` 触发一次重试、预画框两次部分失败后恢复节点绑定与按钮且不写电路；`smoke-test.mjs` 增加 1.3.2 静态检查。

## 1.3.1：节点半格拖动、配置关闭询问、DSML 工具兼容与自动绘制软限制

**节点半格移动**：`iframe/editor.js` 新增 `NODE_DRAG_GRID_STEP = 7.5`。`clampNodePosition(node, x, y, width, height, step = 15)` 支持指定吸附步长，单节点拖动传入 `NODE_DRAG_GRID_STEP`；`pbClampGroupDelta()` 的 `dx/dy` 使用 `snap(dx, NODE_DRAG_GRID_STEP)` / `snap(dy, NODE_DRAG_GRID_STEP)`，多选组整体按 7.5 位移并保持相对位置。节点创建、放置预览与地网络边缘缩放仍使用默认 15 整格，连线/折点继续使用 7.5。

**配置页未保存询问**：`iframe/index.html` 新增 `#ai-config-unsaved-modal`（保存并关闭 / 不保存 / 取消），`iframe/editor.css` 补充间距。`pbOpenAiConfigModal()` 在填表与渲染后以 `pbAiConfigDraftSnapshot()` 记录基线（baseUrl、apiKey、model、MCP mode/url/token/routingLab、能力开关、搜索轮数、对话时限、并发、思考档位）；`pbAiConfigDirty()` 实时比较当前表单快照。`pbRequestCloseAiConfigModal()` 统一处理 `#ai-config-close`、`#ai-config-cancel`、ESC 与 `#close-ai`：未修改时直接调用 `pbCloseAiConfigModal()`；有修改时显示三选一询问。选择保存会调用 `pbHandleAiConfigSave()`（返回值改为 `Promise<boolean>`，校验失败或写入失败返回 `false`，配置页保持打开并显示错误），成功才关闭；选择不保存直接关闭；选择取消（或 ESC）保留草稿与配置页并把焦点移回 ×。保存未完成时拒绝并发关闭；`pbAiConfigClosePromise` 存在时等待前一次（可能刚被取消的）关闭请求结束后重新判断，避免取消后立即再次点击 × 被吞掉。保存成功、放弃或未修改关闭都会清理询问状态与基线。

**DSML/XML 工具调用兼容**：`src/flow/ai-tools.ts` 的 `extractAiToolCalls()` 在原有 `powerbudget-tool-call` 围栏块之外新增 DSML 解析：`normalizeDsmlMarkup()` 将 `<｜｜DSML｜｜ calls>`、`invoke name="..."`、`parameter name="..."` 等标记归一化为内部标签；`extractDsmlBlocks()` 定位 calls/function_calls 与独立 invoke 区块；`parseDsmlCallsBody()` / `parseDsmlInvoke()` / `parseDsmlJsonPayload()` 支持 `{"tool":"...","arguments":{...}}`、`{"calls":[...]}` 以及 invoke/parameter 参数写法，并把 `power-budget-flow-proposal` / `power-budget-schematic-action` / `power-budget-question` JSON 转成对应 `powerbudget-flow` / `powerbudget-schematic-action` / `powerbudget-question` 围栏块交给界面，工具调用与 DSML 标记会从可见文本中移除；解析失败返回 errors 进入原有格式重试。`src/flow/agent-prompt.ts` 的 `AI_TOOL_CALL_RULES` 新增规则，要求只使用 `powerbudget-tool-call` 围栏块，不要输出 DSML/XML/`<tool_call>` 等原生函数调用标记，最终方案/动作也必须使用围栏块。该修复解决“工具未执行，最终提示未取得可执行动作”的原理图不生成问题。

**自动绘制几何软限制**：`src/flow/node-circuit.ts` 的 `traces()` 对每个引脚尝试 `[35, 20, 10, 5]` 四种引出线长度：优先选择 `clear && insideFrame` 的较长线，其次选择最短的无碰撞线（允许越出模块框/图页），若全部被邻件、引脚、旧线、已用短线或器件本体挡住则仍使用最短 5 单位线继续绘制；`side` 缺失时按引脚相对本体的外侧方向推断。`draw()` 不再因实际引脚略超预期符号外框而中止。`layout()` 对绑定中已删除的模块框自动重来；非预览下原模块框放不下当前器件时把旧框当障碍并自动重新定框；安全搜索与 overflow 仍无结果时给包住现有器件并留内边距的兜底框，不再“安全扩展失败”即中止。`inspectPage()` 允许使用 A4 默认回退图框（越界交给 `drawingReview`）。`src/flow/circuit-router.ts` 的 `routeCircuit()` 不再要求短线端点位于 `bounds` 内，保留对非有限坐标/零长度/非正交线的拒绝；越界短线无法在框内桥接时保留原短线作为具名短线。缺失真实引脚、已有手工/不同网络接线、方案网络/器件身份错误、EDA 实际网络名不符仍为硬校验。

**测试**：`node-design-ui-test.py` 验证单节点拖动到 112.5/157.5、多选整体增加 7.5 且保持相对位置，以及配置页未修改直接关闭、×/取消/ESC 询问、取消保留草稿、保存校验失败留在配置页、不保存恢复已保存配置、保存并关闭写入配置；`ai-selftest.ts` 验证 DSML 的 JSON/invoke/parameter 解析、动作转围栏块、畸形块重试，以及 DSML `searchDevices` 的搜索—回填—最终回答完整回环；`node-circuit-selftest.ts` 验证模块框已删除自动重框、紧框+贴边引脚仍生成、邻件挡住 35 引出线时自动缩短为 20 并继续布线；`circuit-router-selftest.ts` 验证越界短线保留而非法短线仍拒绝。

## 1.3.0：默认无框自动原理图、标题栏安全区与电源/地符号

**默认入口与手动画框 fallback**：`iframe/editor.js` 的 `ai-module-card` 原理图卡片按钮改为 `[['circuit', '应用修改'], ['frame', '手动画框']]`；默认 `circuit` 不再调用 `previewNodeCircuits`，直接进入 `pbApplyModuleCard` 无框路径（`manualFrame=false` 时跳过预画框，`phase === 'circuit'` 也不再弹写入确认）；卡片顶部文案说明默认自动寻空位。需要手动指定区域时点「手动画框」（`manualFrame: mode === 'frame'`）仍触发 preview → 画框/框标题 → 「继续生成」，期间禁用其它动作按钮；取消时 `pbCancelFramePreview` 恢复按钮文案、`aiFrameReady`、输入控件与全部动作按钮。`autoTask` 自动无点击路径不变。

**紧凑模块框**：`src/flow/node-circuit.ts` 新增 `compactFrameBase()` / `frameSizeCandidates()`：按器件/固定器件包络 `max(part, required) + 2*pad + 40` 起算（`FRAME_MIN_WIDTH=220`、`FRAME_MIN_HEIGHT=140`），放不下按 1.25/1.6/2.1/2.8/3.8/5 逐级扩大；`circuitPadding` 48→30，`preferredSize()` 的器件余量 120→80。`layout()` 新增 `reserve` 参数：`prepare()` 在 `cores` 阶段传 `phase === 'cores'`，只保留 520×340 级别的虚拟预留区（不画框）给后续补绘外围留空间；`circuit` 阶段使用紧凑框且**不再沿用该虚拟预留框**（仅已实际画出的模块框/预览框复用旧 bbox；`cores` 重跑时虚拟框仍够大且满足安全区/避障/定位才复用）。

**安全区与标题栏**：`readSchematicPageGeometry()` 按 `lceda-sch-rules` 的 A4 比例修正边距（左 3%、右 2.5%、上 5% 向上取整、下 4.5%；A4 → safe X∈[35,1140]、Y∈[37,785]），新增 `safe` 与 `titleBlock`（右下：X≥39.35% 宽、高至 23% + 4.5%，A4 → Y≤230）字段；`usable` 保留旧的“整条底带避开标题栏”保守矩形。`node-circuit.ts` 的 `insideSafe()` 以 `inside(box, page.safe)` 且不与 `titleBlock` 真正重叠判定（相切允许），用于模块框定位、预览框、旧框复用、网格搜索与 `overflowFrame()`。

**网络符号**：`netFlagTypeFor()` 按 `kind`（ground/return/power）、节点绑定端口（vin/vout/gndNet/returnNet）和常见网名推断 `Power | Ground | AnalogGround | ProtectGround`；`draw()` 把非 existing 的电源/地 trace 从 `routeCircuit` 移入 `flagTraces`，先 `sch_SourcePrimitiveWire.add` 画短导线（不传 net），再 `sch_SourcePrimitiveComponent.addNetFlag`（传给符号 type/net、端点坐标、按方向计算的旋转）。`existing` 电源/地线继续复用，重跑不会新增符号。能力检查新增 `addNetFlag`。

**CLI**：`host.ts` 的 `editorTasks` 已包含 `applyNodeCircuits` / `previewNodeCircuits` / `discardNodeCircuitFrames` 等，`invoke()` 统一 `executeEda(config, method, expected, nativeClosure, { remote: { method, params }, timeoutMs: 600000 })`；配置「CLI 优先 / 仅 CLI」且 CLI 可用时优先官方 CLI，`prefer` 回退原生、`cli` 严格不重放。`eda-dispatch.ts` 的 `dispatchCliEdaTask` 对这三个方法均有分支。使用前需在「配置 → 启用嘉立创 MCP」启动本机 CLI 并填写地址/Token；仅原生模式继续使用扩展内 Source API。

**测试**：`node-circuit-selftest.ts` 覆盖紧凑框尺寸、安全区/标题栏避让、Power/AnalogGround/ProtectGround/Ground 符号与复用；`single-unit-circuit-selftest.ts`、`circuit-layout-selftest.ts`（`circuitPadding` 阈值）、`placement-selftest.ts`、`circuit-router-selftest.ts` 同步；`node-design-ui-test.py` 校验默认直接写入不触发 preview、手动画框 fallback、取消后恢复按钮；`smoke-test.mjs` 增加 1.3.0 静态断言（默认无框、手动 fallback、紧凑框、安全区、符号、CLI 路由）。

## 1.2.9：AI 原理图流程审查与默认并发 3

**默认并发**：`src/flow/ai-request-queue.ts` 的 `DEFAULT_CONCURRENCY` 由 2 改为 3；`iframe/editor.js` 的初始/回退 `modelConcurrency` 及 `iframe/index.html` 的「本地模型并发（1–8，默认 3）」同步。`normalizeAiConcurrency` 仅对整型 1–8 生效，用户已保存的 1/2 等值不会迁移；主请求、数据手册子智能体与引脚假设共享同一队列。

**AI 原理图/PCB 流程与三 Agent 审查**：新增 [`docs/ai-schematic-workflow-review.md`](./docs/ai-schematic-workflow-review.md)，梳理当前主 Agent、两个辅助子智能体（数据手册资料员、引脚假设审查员）、`autoTask` 无框自动路径与卡片/黑线框路径、`applyNodeCircuits` 写入校验、CLI 路由与 PCB 能力边界，并对照 `lceda-layout-skill` 给出 A（资料证据）/B（原理图合成）/C（审图验收）分工建议。未改子智能体数据结构、API 或写入链路。

## 1.2.8：首次默认暗色与变换节点文字布局

**首次默认暗色**：`pbSettings()` 的 `theme` 默认值改为 `'dark'`；`iframe/index.html` 的初始 `<html data-theme="dark">` 与首屏内联预读脚本同步为“仅当已保存设置显式 `theme === 'light'` 时用浅色，否则暗色”，避免首屏闪白。已在设置中保存浅色偏好的用户保持浅色；设置里切换浅色/暗色仍写入 localStorage。

**变换节点文字布局**：新增 `pbConvertTextLayout(node, definition)`：未绑定原理图（`pbIsCircuitBound` 为 false）时标题与 `.node-meta` 以节点中线 `width/2` 居中（默认宽 135 → x=67.5），标题可用区域对称 `[9, width-9]`；绑定后右侧出现 `.status-badge`（cx=width-20），标题/副标题左移到 `(width-21)/2`（默认 x=57），可用区域 `[9, width-30]` 避免与状态灯重叠。`pbApplyNodeTitle()` 计算 `convertLayout` 并按该布局设置 x、`titleBox` 与现有 meta x；`pbApplyNodeDescription()` 与 `pbApplyGraph()` 新建 meta 时复用同一布局；`pbSyncStatusBadge()` 在绑定状态变化时对 convert 节点重新执行 `pbApplyNodeTitle()` 触发重新测量与截断。未绑定节点继续使用 `title-compact` 逻辑（15px→11px→省略号）。非变换节点布局不变。

## 1.2.7：负载电流流动点击触发与插件介绍文案

**点击触发流动 / 悬停只渐隐**：1.2.6 的悬停联动拆成两层——悬停只让非路径节点/连线渐隐到 85%，路径上的节点/连线保持原有外观（不金色高亮、不播放动画）；点击选中负载后触发金色高亮与持续流动。`pbSyncLinkageSelection()` 对当前选中集合里的每个负载节点求 `pbLinkagePathFor` 的并集，存入 `pbLinkageSelectionPaths`。`pbApplyLinkageHover()` 先给悬停路径与选中路径的并集节点/导线加 `is-linkage-keep`（仅豁免 85% 渐隐，不改变外观），再只给 `basePath`（选中负载）的节点/导线加 `is-linkage-path`，其导线加 `is-linkage-flow`；因此悬停只产生“路径保持原样、非路径渐隐”的效果，金色高亮、流动虚线（`stroke-dasharray: 10 8` + `pb-linkage-flow 2.4s`，逐导线 `.wire.is-linkage-flow`）只跟随点击选中的负载。`pbApplyNodeSelection` 与 `updateConnectionSelection` 都会调用 `pbSyncLinkageSelection`；`pointerleave` 改为 `pbSetLinkageHover(null)`（只清悬停预览），因此鼠标移开后选中负载的流动、高亮与渐隐持续保持；`pbSetPower` 改动 `processLoad` 后同样重算。点击空白画布清空选择即全部恢复常态。顺带移除了 1.2.0 起无调用方的 `pbShowDesignBrief` 死代码。

**插件介绍文案**：`extension.json` 的 `description` 更新为功能清单式介绍（电源树驱动的硬件开发工具，支持：绘制电源树、电源树节点选型、电源功率预算分析、Agent分析电源功率、浮窗数据手册、导出带有电源树绑定原理图跳转的PDF）。仅商店展示文案变更，不涉及代码与数据结构。

## 1.2.6：负载节点标记与悬停联动高亮

**负载判定与角标**：`pbNodeIsLoad(node)` 仅对 `role === 'process'` 且 `pbPowerOf(node).processLoad === true` 的节点返回 true（`processLoad` 默认 true）。`pbSyncLoadMarker(node)` 在负载节点内追加 `path.load-mark`（`M 0 0 H 14 L 0 14 Z`，琥珀黄 `#e5a93c`，`pointer-events:none`），非负载时移除；在 `pbApplyNodeTitle()` 末尾统一调用，覆盖新建、导入、撤销/重做与场景恢复；`pbSetPower()` 修改 `processLoad` 后同步更新。

**悬停联动**：`pbLinkageHoverId` 记录当前悬停负载。`diagram` 上的 `pointermove` 调用 `pbUpdateLoadHoverFromPointer()`：仅 `select` 工具、非拖拽/连线/放置时，命中负载则 `pbSetLinkageHover(id)`，否则清除；`pointerleave` 调用 `pbClearLinkageHover()`。`pbLinkagePathFor(loadId)` 用 `pbBuildPowerModel()`：
- 供电路径：从负载沿 `model.inputs` 一直向上回溯 `positive/convert/process`，收集所有祖先；
- 回流路径：用 `pbNodeRect`/`pbRectsOverlap` 找出包含负载的地网络容器（即“所属地”），同时检查**直接接在负载节点上的电源线**是否通向 ground/negative；从这些地网络/负极种子出发沿负极链继续（不进入其他 ground 容器）；
- 对应导线按连接对收集；`pbApplyLinkageHover()` 给路径节点与导线加 `is-linkage-path`，在 `#diagram` 加 `is-linkage-active` 并写 `data-linkage-load`。

**样式**：`.flow-node/.wire` 增加 `transition: opacity .35s ease`；`.diagram.is-linkage-active` 下所有非路径节点/连线 `opacity:.85`，路径元素 `opacity:1`。路径普通节点在浅色主题 `#fff7e3` 填充/`#d6a64f` 2px 描边；暗色主题**不覆盖填充**（保留现有深色填充），仅 `#e3b55f` 2px 描边；路径地网络容器浅色 `#fbe9b7`/`#d6a64f`，暗色同样只加 `#e3b55f` 描边而不覆盖深色填充。规则均带 `:not(.selected)`，选中负载继续使用既有青色/珊瑚色选中样式。路径导线 `stroke-dasharray:10 8` + `animation: pb-linkage-flow 2.4s linear infinite`（由 `.85s` 调慢到 `2.4s`，约慢 3 倍）+ `@keyframes pb-linkage-flow { to { stroke-dashoffset:-36 } }` 呈现流动效果。`renderInspector()` 末尾 `pbRefreshLinkageHover()` 让选择变化/取消、删除与电源模式变化后仍保持正确联动；`replaceScene()`/`pbApplyGraph()` 清理临时 linkage 类。

## 1.2.5：最低线宽设置与结果下限

PCB 信息 `FlowPcbInfo` 新增 `minTraceMil`（默认 `DEFAULT_MIN_TRACE_WIDTH_MIL = 6`），`normalizePcbInfo` 对缺失/非正值回退 6 并保留合法自定义值。`calculateTraceWidths` 仍先按 IPC-2221 / IPC-2152 计算原始宽度，再用 `Math.max(pcbInfo.minTraceMil, width)` 同时约束外层 `outerMil` 与内层 `innerMil`，因此低于最低线宽的结果直接抬高到下限；`calculateIpc*WidthMil` 的纯公式测试保持不变，`scripts/trace-width-selftest.ts` 增加 0.061A/10°C 默认 6mil、自定义 1mil/8.5mil 与回退 6mil 用例。

前端 `pbNormalizePcbInfo` 同步增加 `minTraceMil`，默认 6；导出 `document.pcbInfo` / `graph.meta.pcbInfo` 和重新导入都保留该字段。右侧 PCB 信息新增 `#pcb-min-trace-width` 与 mil/mm 切换按钮 `#pcb-min-trace-mil`、`#pcb-min-trace-mm`（共用 `traceWidthUnit` 全局设置）；输入框固定 80px（`flex:0 0 80px`），`.pb-min-trace-row .pb-unit-toggle` 设为 `flex:0 0 auto` 防止单位按钮被 flex 压缩裁切；`pbRenderPcbInfo` 按当前单位显示（6mil ↔ 0.1524mm），`pbPcbInfoChange` 将输入按当前单位换算回 mil 并调用 `pbRenderPowerWirePanel` 重新计算，`pbPcbInfoClick` 通过 `pbSetTraceUnit` 切换单位并同步重绘线宽面板与 PCB 信息。`pbRefreshTraceWidths` 再以前端 `Math.max(minTraceMil, result.*Mil)` 兜底显示。

线宽估算文案改为最低线宽口径：`外层最低线宽`、`内层最低线宽（参考）`、计算提示与页脚都使用“最低线宽”；`#pb-wire-meta` 显示当前最低线宽，提示明确写出“结果不低于最低线宽 X”。旧 `minTraceMil` 缺失的历史流程图加载时自动回退 6mil。

## 1.2.4：立创规格书页面解析与规格书优先下载

立创 `item.szlcsc.com/datasheet/<型号>/<目录>.html` 已改为 Next.js 页面：原始 HTML 包含 `__NEXT_DATA__` JSON，规格书在 `props.pageProps.webData.datasheetData.fileTypeVOList`（或 `webData.fileTypeVOList`）的 `fileType: 'pdf_property'` 分组内，`detailVOList[].fileUrl` 是相对路径 `/upload/public/pdf/source/<日期>/<文件>.pdf`；认证资料为 `certification_data_property`，行业资料为 `industry_information`。页面预览 iframe 也可能不再带 `id="myPdfIframe"`，文件名也不一定是 32 位 hex。

`src/flow/datasheet-network.ts` 的 `lcscNextDataPdfFromHtml()` / `lcscNextDataPdf()` 现在优先选择 `pdf_property` 分组中的第一份有效 PDF（多份规格书取第一份）；认证/行业等其他分组不参与自动下载。没有规格书分组时依次回退到 `datasheetData.pdfFileDetailVO`（或顶层 `pdfFileDetailVO`）、`fileList[].annexType === 'productpdf'` 的遗留规格书，以及不依赖 id 的静态预览 iframe（仅接受 `https://atta.szlcsc.com/upload/public/pdf/source/...pdf`，校验 host/路径/无查询参数/无越级）。`lcscAttachmentPdf()` 统一校验这些 PDF 地址；无规格书且无有效 iframe 时仍报原错误并显示本地导入回退。

链接优先：`readLibraryDatasheetLinks()` 返回前把 `item.szlcsc.com/datasheet/...` 排到最前；面板新增 `preferredLibraryDatasheetUrl()`，`downloadLibraryCandidate()` 和本地导入保存元数据时优先使用该入口；`www.lcsc.com/product-detail/...` 只保留在失败卡片的人工浏览器地址中，不作为自动下载地址。PDF 实际仍从 `atta.szlcsc.com` 附件地址下载，20 MiB 限制与 PDF 签名校验不变。

**查看全部手册卡片**：`listSaved` 宿主动作除返回 `listSavedDatasheets()` 外，还按 `meta.projectId` 读取 EDA `getCurrentProjectInfo()` / `getProjectInfo(uuid)` 的 `friendlyName`，为每份资料附加 `projectName`。面板 `ownerLabel(meta)` 使用 `meta.model · meta.supplierId · projectName`，找不到时回退当前 `env.projectName` 或「未知工程」，不再展示 UUID。`state.allSaved` 下的 `.pb-ds-card-head b` 显示 ownerLabel；原标题移到小字行 `.pb-ds-card-file`（`meta.title`）。卡片操作新增 `.danger-button`「删除」，调用 `removeDoc(meta)`；全库视图走宿主 `deleteSaved`（附带完整 `document: { projectId, model, supplierId, id }`，由 `deleteSavedDatasheet()` 经 `savedDocument()` 校验后删除），删除成功后重绘 `state.docs`、数量提示与卡片。宿主仍拒绝把归属字段用于其他动作。

**文档查看页连续滚动与缩放**：`#pb-ds-doc-view` 的旧单页 `#pb-ds-page-img`/`.pb-ds-page-canvas` 已替换为 `#pb-ds-doc-scroll > #pb-ds-doc-pages`：`renderDocPages(targetPage)` 为每页建立带占位符的 `.pb-ds-doc-page`；`syncDocScroll()` 根据滚动中线更新 `#pb-ds-page-input`、页码、上一页/下一页禁用状态并调用 `loadDocPage` 加载当前页±1（带 `state.doc.rendered` 缓存）。`goPage()` 改为滚动到目标页；Ctrl/Meta+滚轮在 `doc-scroll` 上阻止默认滚动，通过 `docAnchorAt()`/`keepDocAnchor()` 与 `setDocZoom()` 调整 `--pb-doc-zoom`（50%–300%）并保持鼠标锚点。打开文档时 dialog 加 `.is-doc-view`，CSS 让弹窗高度为 `calc(100vh - 24px)`、`.pb-ds-body`/`#pb-ds-doc-view`/`.pb-ds-viewer`/`.pb-ds-page` 逐层 flex，PDF 滚动区占满剩余高度；`showList()`/`reset()` 移除该状态并清空 doc pages。

**放大后右键拖动平移**：`bindRightDragPan(scroll, enabled)` 同时绑定 `doc-scroll` 与 `reader-scroll`。`pointerdown` 只有鼠标右键且在缩放大于 1 时启用；记录 `pointerId/clientX/clientY/scrollLeft/scrollTop`，`setPointerCapture` 捕获指针并添加 `.is-panning`；`pointermove` 根据位移改写 `scrollLeft/scrollTop` 实现抓手拖动；`pointerup`/`pointercancel`/`lostpointercapture`/`blur` 结束平移。缩放>1 时滚动区加 `.is-pan-ready` 并显示 `grab` 光标，`contextmenu` 被阻止；缩放回到 ≤1 时移除类并恢复默认右键菜单。

## 1.2.3：立创预览页解析失败后的浏览器地址与本地导入回退

**原因**：`downloadDatasheet()` 对 `item.szlcsc.com/datasheet/...html` 先获取预览页 HTML，再由 `lcscIframePdf()` 严格查找静态 `<iframe id="myPdfIframe" src="https://atta.szlcsc.com/upload/public/pdf/source/YYYYMMDD/<32位hex>.pdf">`。C115962 等页面的原始 HTML 已是动态/新版结构，找不到该 iframe 时抛出「未在立创预览页找到可验证的公开 PDF 地址」。请求已到达页面（非 CORS/无手册），只是解析规则不再匹配；1.2.2 又移除了本地导入，因此旧提示无法操作。

**回退**：新增 `candidateBrowserUrls()`（候选 `links` 中的立创预览/手册地址 + 按 `C\d+` 生成的 `https://www.lcsc.com/product-detail/<C号>.html`）、`showLibraryFallback()`、`openCandidateBrowser()`（走宿主既有 `datasheet.openManual`）。`importLibraryCandidate()`/`importReaderCandidate()` 下载失败时分别在 `#pb-ds-candidates` / `#pb-ds-reader-results` 显示失败卡：原因、可点击复制的 URL、「打开浏览器页面」「本地导入 PDF」。隐藏的 `#pb-ds-local-file` 仅由失败卡的本地导入按钮触发；`importLocalDatasheet()` / `importReaderLocalPdf()` 用 `extractPdfIndex()` 解析（20 MiB 限制、正文索引）与 `saveCandidatePdf()` 保存，再复用器件切换/打开或阅读小窗打开流程。`downloadLibraryCandidate()` 也复用 `extractPdfIndex()` 与 `saveCandidatePdf()`。普通界面仍只保留 `#pb-ds-search-query` + `#pb-ds-search`。

**只读加密 PDF**：`iframe/pdf-reader.js` 不再用 `doc.getPermissions() !== null` 一刀切拒绝。仅所有者密码/只读权限位、空用户密码即可打开的 PDF，PDF.js 能正常解密、渲染与提取正文；仅在 `task.promise` 抛出 `PasswordException`（确实需要用户输入密码）时提示「这份 PDF 需要密码才能打开，暂不支持受密码保护的加密 PDF。」。`scripts/pdf-reader-test.py` 的 restricted 样例改为 RC4-40、空用户密码、仅打印权限，断言可打开并渲染；locked 密码样例仍拒绝。

**导入PDF与独立器件**：列表工具栏 `#pb-ds-search-query` + `#pb-ds-search` 右侧新增 `#pb-ds-import-pdf`「导入PDF」。点击触发隐藏 `#pb-ds-local-file`，选文件后由 `openImportChoice()` 显示 `#pb-ds-import-choice`：默认 `#pb-ds-import-target-current`（当前 `state.device`），也可选 `#pb-ds-import-target-new` 并在 `#pb-ds-import-new-name` 命名；`#pb-ds-import-confirm` 复用 `importLocalDatasheet()`（解析正文索引、20 MiB 限制、保存后打开并默认 Agent 可读）。`adoptSavedCandidate()` 在新增器件时调用 `env.onStandaloneDevice`，编辑器 `pbRegisterStandaloneDatasheetDevice()` 按 `projectId` 存入 localStorage `powerBudget.standaloneDatasheetDevices`；`pbDatasheetPanelDevices()` 将其以 `nodeTitle:'独立器件'` 追加到面板下拉，`pbAiContextBase` 与 `pbAiSchematicContextBundle` 都添加 `datasheetDevices: pbStandaloneDatasheetDevices()`。`buildDatasheetDeviceWhitelist` 读取 `context.datasheetDevices` 追加独立器件（不依赖节点），白名单及 reader 上限由 8 提为 12；仍只读取当前工程且 `allowAi===true` 的资料。独立器件不会写入流程图节点或 EDA 器件。

**卡片快捷手势**：`renderDocs()` 为每个 `.pb-ds-card` 调用 `bindManualCard(card, meta)`。单击记录 `state.lastCardPress = { meta, at, x, y }` 并延迟 `MANUAL_CARD_CLICK_DELAY = 500` ms 后执行 `run(..., openDoc(meta,...))`；第二次单击若与首次相差不超过 `MANUAL_CARD_DOUBLE_CLICK_WINDOW = 900` ms 且位置不超过 `24px`，直接清除计时并调用 `enterReaderMode(meta)`（`dblclick` 仅作兜底），以该手册为 `previousMeta` 直接进入 600×425 阅读模式。第一次单击的 500ms 定时器可能先打开查看页，此时第二次点击的 target 已是查看页而不是卡片；弹窗的 `click` 监听会在 `state.doc` 或 `state.job` 存在时补判这段窗口内的同位置点击，取消尚未完成的单次打开任务（`finishJob()`）后进入阅读模式。点击卡片内按钮/链接/输入/标签等控件不会触发手势；`clearManualCardClick()` 同时清除计时器与 `lastCardPress`。

**顶部数据手册按钮快捷手势**：`#ai-design-datasheets` 的点击同样区分单击/双击：第一次单击记录位置并延迟 `DATASHEET_BUTTON_CLICK_DELAY = 300` ms 后调用 `pbOpenDatasheetPanel()`；300ms 内第二次单击会取消定时器并调用 `pbOpenDatasheetPanel(undefined, { enterReader: true })`。`pbDatasheetPanel.open(env)` 在 `await applyDevice(env.focus)` 后若 `env.enterReader` 为真，直接 `await enterReaderMode(null, { closeOnExpand: true })`。若首次单击的定时器已先打开弹窗，第二次点击会落在弹窗上：文档级 `click` 监听在 `DATASHEET_BUTTON_DOUBLE_CLICK_WINDOW = 900` ms 内、距首次点击不超过 24px、目标不是按钮/链接/输入/标签/选择/文本域时调用 `pbDatasheetPanel.enterReader()`。导出 API 新增 `enterReader: () => enterReaderMode(null, { closeOnExpand: true })`。

**双击阅读后的展开行为**：`enterReaderMode(targetMeta = null, options = {})` 在 `state.reader` 上记录 `closeOnExpand: options.closeOnExpand === true`。卡片双击/`dblclick` 兜底、弹窗补判、顶部按钮双击和 `pbDatasheetPanel.enterReader()` 都以 `{ closeOnExpand: true }` 调用；普通 `#pb-ds-reader-mode` 按钮不传此标记。`exitReaderMode()` 在 `restoreWindow` 成功并清理阅读状态后，若 `readerState.closeOnExpand && state.dialog?.open` 则调用 `state.dialog.close()`，由 `onclose` 的 `reset()` 清空数据手册面板，直接回到流程图主窗口。普通「PDF 阅读模式」按钮进入时仍保留原数据手册视图。

## 1.2.2：数据手册面板精简为立创器件库搜索

- 移除 `#pb-ds-agent-enabled` 全局资料子智能体开关及 `onAgentChange`/`pbDatasheetAgentEnabled` 状态；`iframe/editor.js` 的 `aiChat` 固定传 `datasheetAgentEnabled: true`，Agent 默认读取已授权数据手册（单份手册的 `allowAi` 与卡片勾选仍保留）。
- 移除 `#pb-ds-custom-model`、`#pb-ds-custom-supplier`、`#pb-ds-device-custom` 和 `__custom` 下拉选项；移除 `#pb-ds-revision`、`#pb-ds-import-file`/`#pb-ds-file`、`#pb-ds-library`、`#pb-ds-url`、`#pb-ds-download`、`#pb-ds-open-url`、`#pb-ds-update`/`#pb-ds-cancel-update` 以及卡片「更新」按钮。列表工具栏只剩 `#pb-ds-search-query` + `#pb-ds-search`「搜索」。
- 新增 `searchDatasheets()`：调用 `datasheet.librarySearch`（`src/flow/datasheet-host.ts` 现在保留无链接候选），列表显示候选。唯一/精确匹配（型号或 C 编号）自动进入 `importLibraryCandidate()`；多候选由 `renderLibraryCandidates()` 展示，有 `links` 的候选可点击导入，无 links 显示「`候选名` 当前无数据手册」，空结果显示「`query` 当前无数据手册」。导入成功后候选器件自动加入 `#pb-ds-device` 并成为 `state.device`，再打开该手册。
- 公共 `downloadLibraryCandidate()` 统一处理下载、20 MiB 限制、`pbPdfReader` 正文索引、`save`；列表导入 `importLibraryCandidate()` 与阅读小窗导入 `importReaderCandidate()` 共用。`searchReaderManuals()` 同样支持型号/C 编号/模糊关键词及无手册提示；多候选通过 `#pb-ds-reader-results` 展示。

## 1.2.1：PDF 阅读模式鼠标锚点缩放与主题背景

`#pb-ds-reader-scroll` 的 Ctrl/Meta+滚轮缩放现在会先由 `readerAnchorAt(clientX, clientY)` 记录光标命中页面图片（隐藏时退回页面 wrapper）的相对坐标 `ratioX/ratioY`，调用 `setReaderZoom` 调整 `--pb-reader-zoom` 后再用 `keepReaderAnchor` 把 `scrollLeft/scrollTop` 校正到新布局，使光标下的 PDF 坐标保持不动。普通滚轮不拦截，仍作纵向滚动。`.pb-ds-reader-page` 背景由纯白改为 `var(--soft-bg)`（深色蓝 / 奶白色），与 `#pb-ds-reader-scroll` 背景一致；`.pb-ds-reader-page-placeholder` 透明并占满宽度。搜索按钮 `#pb-ds-reader-search` 的图标文字改为 `⌕`。

## 1.2.0：数据手册面板精简与 PDF 阅读模式

数据手册面板（`iframe/datasheet-panel.js`）移除了手动提取功能：`#pb-ds-analyze`「识别参考电路」、`#pb-ds-auto-search`「自动搜索候选」、`#pb-ds-knowledge`「知识档案」、`#pb-ds-vision-config`「视觉模型配置」以及正文搜索/文本展示/读图摘要/视觉配置弹窗均不再生成；面板标题改为「数据手册」。保留本地 PDF 导入、查库手册、直链下载、原页查看、AI 分析预填、Agent 读取授权和全部已保存手册视图。导入时仍用 `pbPdfReader` 为 Agent 建立正文索引（`pages`），界面不再展示或搜索它。宿主侧 Agent 的 `readDatasheet`、`searchDatasheetContent`、`readDatasheetFigure`、`getDeviceKnowledge` 等只读工具保持可用。

数据手册文档视图新增 `#pb-ds-reader-mode`「PDF 阅读模式」：按钮位于 `.pb-ds-scope` 的「查看全部手册」右侧，以 `margin-left:auto` 右对齐，使用 `.primary-button` 主题主色（日间 `#b58124` 黄色、夜间 `#c97b3d` 珊瑚黄），列表页不设置禁用，未打开手册时会自动选择当前 `state.docs` 的第一份本地手册；若没有则按 `state.devices` 顺序匹配当前工程已保存手册，最后回退到全库第一份。`.pb-ds` 宽度改为最多 1120px；`.pb-ds-viewer` 改为单列纵向布局，`.pb-ds-page-canvas` 居中铺满，图片宽度 100%。进入时 `enterReaderMode` 调用宿主新接口 `enterReaderWindow`：`src/flow/host.ts` 新增窗口状态 `reader` 与布局 `reader:{x,y}`，通过 `applyWindowRect(..., 'reader')` 把窗口调整为 **600×425**（保存展开布局不变，阅读模式拖动的独立位置记录在 `layout.reader`）。面板进入 `.pb-ds.is-reading`，只显示 `.pb-ds-reader`（页面填满窗口）：顶栏含 `#pb-ds-reader-select`（`host('listSaved')` 的持久化手册；当前 `projectId` 的手册排在前面，option 带 `.is-current-project` 绿色背景标识，其他工程在后）、`#pb-ds-reader-search`、`#pb-ds-reader-page-indicator`（`第 N 页 / 共 M 页`）与 `#pb-ds-reader-expand`（同样使用 `.primary-button` 主题主色）。阅读内容以 `reader.render(page,1600)` 按需渲染成可连续滚动的页面列表，`syncReaderScroll` 根据视口中线更新页码并渲染相邻页。`state.reader.zoom` 保存缩放（0.5–3.0），`setReaderZoom` 写入 `#pb-ds-reader-pages` 的 `--pb-reader-zoom` 并让图片按比例铺满/横向滚动；`#pb-ds-reader-scroll` 的 `wheel` 事件在按住 Ctrl/Meta 时阻止默认滚动并每档调整 10%。点击「展开」调用 `restoreWindow` 恢复 1180×720 与之前的完整数据手册视图（主 `state.doc` 和列表状态不被阅读模式替换）。

阅读模式搜索按钮展开 `#pb-ds-reader-searchbox`；输入型号/C 编号后调用宿主新动作 `datasheet.librarySearch`（`src/flow/datasheet-host.ts` 中用 `searchDevices` 和 `readLibraryDatasheetLinks` 查找带手册入口的候选）。唯一/精确匹配会自动下载、建立正文索引并 `save` 到资料库，多个候选则在 `#pb-ds-reader-results` 中选择。导入会刷新 `listSaved` 下拉并自动打开新手册，同时保留其他工程手册的只读访问。

预算助手工具栏：`#ai-design-datasheets`「数据手册」移到顶部 `.tool-row`，紧邻 `#toggle-ai` 左侧；底部 `#ai-dashboard`（`<details>`）的 summary 从「仪表盘」改名为「设计审查」，移除 `#ai-design-brief`「任务书」和数据手册菜单项，保留 `#ai-design-review` 与写入范围 `#ai-design-range-group`。由于 summary 变长，底部范围/High/菜单/复制/发送的间距略有收紧；`.pb-ds-reader-*` 对应阅读模式样式位于数据手册样式块末尾。

## 1.1.18：Ctrl+S 批量保存全部已编辑流程图

`pbSaveAllDocuments()` 是 `#file-save` 与捕获阶段 Ctrl+S 的共同入口。它收集 `documents.filter(item => item.dirty && item.filePath)`，把当前标签（若在列表中）排在最前，逐个调用 `pbSaveDocument(doc, false, { silent: true })`，因此所有已编辑且已有本地路径的标签都会落盘。当前标签没有 `filePath` 时，先完成其他本地标签保存，再调用 `pbSaveDocument(activeDocument, false, { silent: true })`，由宿主 `saveFlowFile`（无 path）负责弹出保存位置选择（含目录选择兜底）。其他没有本地路径的非当前标签静默跳过，不弹“有文件尚未保存到本地”的提示。

后台保存为构建各标签载荷会临时 `activateDocument`；完成后恢复当前标签的 `currentViewBox`、`activeLayer`、节点/连线选择和 `inspectorMode`，并用快照恢复 `history`/`redoHistory`。`pbSaveAllBusy` 防止重复触发。`pbSaveDocument` 的第三个参数 `options.silent` 仅用于抑制逐文件的成功提示；单文件保存显示 `已保存：路径`，多文件显示 `已保存 N 张流程图`，失败仍显示错误。文件菜单按钮同步改为「保存全部已编辑流程图」，「另存为」仍只针对当前标签。

## 1.1.17：设计写入范围并入仪表盘并持久化

删除 `#ai-design-bar`、`#ai-design-range-mode` 与 `#ai-design-range`，不再提供「仅所选节点」模式。状态改由变量 `pbAiDesignRangeMode`（`auto | tree`）维护；`pbNormalizeDesignRangeMode` 把除 `tree` 外的值归一为 `auto`，`pbSetAiDesignRangeMode` 在切换时调用 `pbSaveSettings({ designRangeMode: mode })` 并刷新界面。`pbSettings()` 的默认值新增 `designRangeMode: 'auto'`；启动时先读取并归一该值，再初始化范围提示和菜单状态。`pbDesignFocus()` 在 `tree` 或没有选中节点时返回 `null`（全树），否则返回当前选中节点；原本强制仅所选的 `selected` 分支不再存在。`pbAiUpdateDesignScope()` 只更新范围提示 `#ai-design-scope` 与 `#ai-design-range-group` 的显隐和选项状态，不再查询设计栏。

`#ai-dashboard` 的 `.ai-dashboard-menu` 在原三个入口（任务书/数据手册/设计审查）之后增加 `.ai-dashboard-divider` 与 `#ai-design-range-group`，内含两个 `.ai-design-range-option[data-ai-design-range]`（`auto` 跟随选择、`tree` 全树选择，`role=menuitemradio`、`aria-checked` 与 `.is-active` 表示当前项）。点击后持久化并收起菜单。`#ai-design-scope` 移到 `.chat-compose-actions` 中 `#ai-reasoning-preset-select` 左侧，底栏 `.chat-compose > .chat-compose-footer { justify-content: flex-start; }` 左对齐，`.ai-reasoning-select` 用自定义下拉箭头固定 68px 宽（`appearance: none`），完整显示 Max/High/Medium 而不截断；`.chat-compose-actions { flex: 1 1 auto; }` 配合 `#ai-copy-conversation-button { margin-left: auto; }` 把复制会话与发送按钮推到右对齐。`#ai-design-scope` 固定 72px 宽、左对齐，仍按当前写入范围显示文本，但由 `pbAiShortDesignScopeText` 限制为最多 6 个字，超过时显示前 6 字加省略号（如「滤波电路芯片…」），完整名称保留在 `title`；仅在 `fullAccess` 且有工程上下文时显示。

## 1.1.16：地网络四边缩放、连线吸附范围与地网络内部折点

地网络容器不再有右下角缩放手柄。`createGroundResizeHandle` 为每个地网络在 `.resize-handles` 图层生成四条贴边的透明热区（`.network-resize-handle[data-edge="top|right|bottom|left"]`，厚度 `GROUND_RESIZE_HIT = 8`；上下两条横贯整条边框，四角因此按上/下边处理）。指针按下时记录被拖动的边和容器原始位置，移动时把这条边按格栅吸附、对面的边保持不动，并套用最小尺寸（`GROUND_MIN_WIDTH` × `GROUND_MIN_HEIGHT` = 165 × 90）与画布边界；拖左/上边时同步改写节点的 `transform`。热区始终透明（`fill-opacity: 0`），悬停/选中都不显示侧边高亮，仅由 `cursor: ns-resize / ew-resize` 提示缩放方向；`pbSyncResizeSelection` 仍维护 `.is-selected` 状态。`replaceScene` 会为每个地网络重建热区，所以旧场景或旧快照里的单手柄不会残留。

连线吸附改为固定容差 `NODE_SNAP_TOLERANCE = 15`：普通节点在指针距其边界 1 格内吸附，地网络只在指针距容器边框 1 格内吸附，普通节点优先，容器深处不吸附。画布的折点监听把「位于地网络内部且未吸附到任何节点」的点击当作空白画布添加折点；吸附到节点或容器边框的那次点击只完成连线。`powerBudgetDebug.connection.draft()` 返回当前连线草稿的起点与折点，供回归测试使用。

预算助手欢迎页（`.assistant-message.ai-welcome`）只保留居中 Logo 与下一行标语「板子设计第一步，先画电源树！」；旧欢迎语、能力说明、推荐问题按钮及其点击绑定已移除。配置完成后输入框清除占位提示（未配置时仍提示先配置）。

预算助手面板顶部改为单行：`.ai-panel-heading` 内依次为标题「预算助手」、`#ai-config-button`、`#ai-context-select`、`#ai-new-chat`、`#ai-history-button` 与 `#close-ai`；旧 `.ai-context` 行删除。`AI_CONTEXT_LABELS` 只保留 `agentFlow: 分析绘制电源树` 与 `fullAccess: 完全权限`；`AI_CONTEXT_ALIASES` 把旧值 `flow`、`schematic`、`schematicFlow` 统一归一为 `agentFlow`。`pbAiSchematicFlowContext` 改为内部辅助 `pbAiSchematicContextBundle`，仅由 `pbAiFullAccessContext` 调用；系统提示同步改名「分析绘制电源树模式」。`#ai-dashboard` 移到 `.chat-compose-actions` 中思考档位 `#ai-reasoning-preset-select` 右侧，菜单锚点改为向上展开；1.1.17 起设计写入范围也并入该菜单，`#ai-design-scope` 位于 High 左侧，底栏左对齐且 High 下拉框收窄。

## 1.1.15：项目名称返回链接与内部节点吸附优先

PDF 原理图页不再绘制左上角板名按钮。`schematicProjectLinkRect(page)` 按当前页宽计算嘉立创 EDA 标题栏右下角项目名称单元格 `Power-Budget-Management` 的矩形：`[page.getWidth() - 359.361, 53.64, page.getWidth() - 10.44, 96.84]`，通过 `addBackToFlowLink` 添加 `GoTo` 链接回到流程图首页。该位置的 x 随图幅变化（如 601.2pt 页为 `241.84..590.76`，848.88pt 页为 `489.52..838.44`），y 相对底边保持一致；不新增可见按钮，项目名称原文字保持不变。`PdfExportParams.boardName`、`ResolvedPage.boardName` 与左上角绘制代码已移除。

连线目标解析新增 `pbConnectionTargetNode`：当指针命中的是地网络容器时，统计中心落在该容器内的普通节点，比较指针到普通节点边界和地网络边框的距离；若更接近内部节点，则返回该节点，否则保留地网络。悬停预览、开始连线和点击完成连线共用该判定。

## 1.1.14：PDF 线型图例与信号虚线

PDF 流程图右上角改为绘制的线型图例：`电源：` 后接黑色实线示例，`信号：` 后接黑色虚线示例，线段与文字视觉中线对齐；不再输出「电源层 100% · 信号层 35%」百分比文字（导出按钮提示和日志也同步去掉该文字）。实际显示模式保持不变：电源层连线实线、100% 不透明度；信号层连线和箭头 35% 不透明度，其中信号连线使用 `borderDashArray: [8, 5]` 虚线。先画信号层再画电源层，节点和地网络仍不透明；**地网络容器描边改为实线**（画布 `.network-box` 与 PDF `drawGroundNode` 均移除虚线设置），避免与信号虚线混淆。日间配色和单页结构不变。每张原理图页最左上角绘制 `[ 当前板名 ]` 可点击按钮，点击回到流程图首页（第 1 页）；当前流程图 `boardBinding.boardName` 随导出传参，缺省时回退该页原理图名。按钮为直角矩形、纯白填充、金色边框，文字垂直居中，并添加 `GoTo` 内部链接注释。示例 `sample/小车电源树（示例）.pdf` 同步更新为 7 页新导出。

## 1.1.13：夜间节点描边、投影清理与构建压缩

暗色主题下，正极 / 变换 / 处理 / 负极节点增加 `1px` 白色描边；悬停保持白色 `1px`，选中仍用主题选中色 `2.5px` 高亮。地网络容器保持原样、不加白边；浅色主题节点样式不变。

同一版本移除节点投影（`.node-shape` / `.connection-anchor-preview` 的 `filter: url(#node-shadow)` 及 SVG `<filter>` 定义），并清理未使用的导出函数与参数。构建侧对宿主 bundle 启用 `minify + keepNames + charset: utf8`，并对内联的编辑器脚本、CSS、数据手册面板等执行打包时压缩（`iframe/pdf-reader.js` 与 `markdown-it.min.js` 已压缩，不重复处理）。PDF.js 资源与 README 展示 GIF 仍原样保留，以保证离线阅读和扩展详情页预览。

## 1.1.12：PDF 单页图层叠加与日间外观

PDF 导出的流程图由两页合并为一页：电源层连线 100% 显示，信号层连线（含箭头）以 35% 不透明度叠加，先画信号层再画电源层。`exportFlowchartPdf` 仅调用一次 `drawFlowchartPage`，`flowchartPages` 返回 1；节点、地网络和状态灯仍完整不透明，已绑定节点的 PDF 跳转链接保持不变。流程图固定使用 `COLORS` 日间浅色色板绘制，不读取编辑器当前主题；文件内页眉标注「电源层 100% · 信号层 35%」。CLI 使用命令第 1 步补充先输入 `powershell` 进入 PowerShell。

## 1.1.11：CLI 配置页使用命令

配置弹窗的「嘉立创 CLI · MCP HTTP」区块展示 PowerShell 分步命令：先用 `$token = [guid]::NewGuid().ToString("N")` 生成并输出令牌，再在同一窗口运行 `lceda-pro --mcp http --host 127.0.0.1 --port 3030 --token $token --cors https://pro.lceda.cn`，随后把令牌填入「MCP Token」。移除 `<token>` / `<origin>` 占位单行命令，界面不写入或回显令牌；样式使用主题变量，适配浅色与暗色模式。

## 1.1.10：变换节点标题优先 15px

变换节点（`convert-node`）的标题默认使用 15px。`pbApplyNodeTitle` 先按 15px 实测完整标题宽度，只有超出 `titleBox` 时才添加 `title-compact` 并使用 11px 重新测量；11px 仍放不下时才截断并保留最长前缀加 `...`。节点完整标题继续保存在 `data-title`、流程图数据与导出内容中；主题切换后按新字号重新计算显示。

## 1.1.1：PCB 信息与电源线载流估算

- 新增 PCB 信息（层数 / 外内层铜厚 / 板材类别）与电源层连线载流估算；未选中时检查器显示 PCB 信息，点击电源连线显示电流、温升与内外层建议线宽。
- 新增 `src/flow/trace-width.ts`（IPC-2221 与 IPC-2152 Brooks & Adam 拟合）、`scripts/trace-width-selftest.ts` 和 UI 回归步骤。
- 精简 EDA 编辑器菜单（仅保留系统日志）；工作分支为 `Develop`，本版为 1.1.1。公式与温升分档约定见 [docs/pcb-info-trace-width.md](./docs/pcb-info-trace-width.md)。
- 建议线宽支持 `mil` / `mm` 显示单位切换（默认 mil，`1 mil = 0.0254 mm`，选择存 localStorage）；底层计算值仍为 mil。

## 1.0.16：正式开源版本

- 版本号从 0.16.1 切换为 **1.0.16**；原开发者说明更名为 [ReadMefordeveloper.md](./ReadMefordeveloper.md)，新增面向使用者的 [README.md](./README.md)。
- 新增 1.0.16 海报系列（3 张，1800×2400）：[电源预算——电源树驱动的硬件开发](./posters/exports/poster-01.png)、[让 Agent 真正帮助到您](./posters/exports/poster-02.png)、[快速上手](./posters/exports/poster-03.png)。源文件在 [posters/](./posters/)。
- README 只保留第一张海报的压缩版 `images/poster-01.jpg`（800×1067）；所有图片均为纯标准 Markdown + 相对路径（`images/...`）。动态演示为两个合并 GIF（打开工具+浏览项目、Agent选型+Agent设计电源树），压缩到 400×225 并随 `.eext` 打包；旧 8 个 GIF 留仓库但不进包。1800×2400 原图与源文件在 `posters/`。5MB 包体方案与演进见 [docs/readme-media.md](./docs/readme-media.md)。
- 本版本没有改动编辑器运行逻辑；包含 0.16.1 的节点复制、同名地网分块与回流、Agent 方案非阻断应用等能力。

## 0.16.1：复制节点、同名地网分块，Agent 改动可照常应用

- **复制 / 粘贴节点**：选中节点后按 `Ctrl+C` / `Ctrl+V`，也可右键节点选「复制节点 / 粘贴节点」。地网络副本保持同名、同一地网归属并沿用负极回流线，优先贴到不重叠的空白处；普通节点副本生成新 id，不带原原理图绑定、器件归属或外部连线（仅多选时保留副本间内部连线）。地网可手动复制多块同名 PGND，移动覆盖不同区域的节点。
- **同名地网分块**：给 Agent 的 `groundGroups` 跨度过大或与其他地网重叠时，会自动拆成多块互不重叠的同名容器（如 `PGND · 功率地`、`PGND · 功率地 (2)`）；新建 / 改动的地网容器自动补一条到负极的 `ground → negative` 汇总线，GND 不会再漏接。已存在地网的回流线若在方案里丢失，也会自动补回。
- **Agent 的改动由你确认后照常应用**：即使你只要求改参数 / 描述 / 标注、Agent 方案却顺手改了连线或地网，方案卡片和确认框也只给非阻断提示；点击「应用到本流程图」仍会应用全部修改，不再拦截，也不会强制再次询问。应用后可用 Ctrl+Z 撤销。
- **连线配色按主题区分**：浅色保持黑色连线、青色选中；暗色才是亮蓝连线、红色选中。点击热区仍是可见线宽外左右各 2px。

## 0.16.0：内置助手通过官方 CLI 访问 EDA

安装后打开目标图页，在预算助手「配置 → EDA 执行引擎」选择「CLI 优先」「仅 CLI」或「仅原生」。新配置默认 CLI 优先，原先明确禁用 MCP 的配置继续使用原生接口。CLI 不代替 EDA API：它匹配工程及文档、领取插件发出的单次任务，实际布局、绑定、读写和检查使用同一套经过验证的插件代码。电源树、预算、手册与工程状态始终本地管理。

1. 在本机终端执行 `lceda-pro --mcp http --host 127.0.0.1 --port 3030 --token <自行设置的随机令牌> --cors https://pro.lceda.cn`，先替换令牌且不要保留尖括号。此来源在国内版 4.1.128 验证过，其他发行版需使用实际 EDA 来源。终端在使用期间保持开启。不要用模型 API Key 代替令牌。
2. 配置 `http://127.0.0.1:3030` 和相同令牌，开启扩展外部交互权限，点「检测连接」，核对工程、文档和版本，再保存。`doctor` 正常不代表 MCP HTTP 已启动，检测还会实际验证任务回环。仅 CLI 模式连接失败即阻止；CLI 优先模式在任务未领取时才允许回退，已开始的写入不重放。
3. 在右侧对话中询问“核对当前原理图 U7 的两个单元和反馈网络”“检查当前图页重叠及 DRC”。需要画图时使用完全权限并指定选区或整树。点击配置旁的最近执行状态可查看实际通道说明。
4. 激活 PCB 后询问“读取当前 PCB 器件和网络，检查电源部分 DRC”。新工具支持按位号、图元、网络查询；移动单个未锁定器件需完整权限、整树范围、CLI 在线、先读取当前位置并确认。移动后核对位置与详细 DRC，异常尝试回滚。**不是整板自动设计**，不自动导入变更、铺铜、下单或生成生产文件。
5. 普通补绘仍用电源预算布局和自研布线。官方 `autoRouting` 为受限实验，仅在开启实验、选择整树、打开独立且未归板的单页原理图 `PB_ROUTE_TEST` 或 `PB_ROUTE_TEST_*`、放好并保存 2–16 个器件且没有导线时使用。明确告诉助手目标引脚和网名，确认后才试写；完成后对照自研模拟并读回网表和 DRC。失败不会自动重试或删除图元。测试结束可自行移除专用原理图。

## 0.15.24：连线更醒目，选中变红，点击范围更宽

连线改为更亮的蓝色：浅色 `#2f73b8`、暗色 `#74bdff`，线宽 2.4；箭头与连线同色。选中连线后线色变红（浅色 `#e0444a`、暗色 `#ff5f68`，线宽 3.4），箭头也一起变红。连线点击区域在可见线宽之外**左右各加宽 2 个屏幕像素**，电源层与信号层全部生效；点在线条旁边也能选中，且不会误触框选。

## 0.15.23：暗色模式

设置 →「画布主题」现在可以在**浅色 / 暗色**之间切换：点击立即生效，并写入本地设置（刷新、重开编辑器后保留）。**1.2.8 起首次进入默认暗色**（1.1.9 至 1.2.7 曾默认浅色；0.15.23 至 1.1.8 也曾默认暗色）；在设置中改成浅色或暗色后，以你选择的模式为准；已有用户保存的浅色/暗色偏好不会被重置。暗色模式会同时切换画布纸张、网格、节点、连线和输出网络标注，左侧属性/EDA 面板，右侧 AI 预算助手及各类弹窗、表单、报告，不只是画布背景；强调色与通过/警告/错误状态色保留。启动前会预读已保存主题，避免先闪白。

## 0.15.22：更精简的 AI 预算助手工具栏

顶部工具区收紧成一行：写入范围下拉（跟随选择 / 仅所选节点 / 整棵电源树）旁是新的 **「仪表盘」** 下拉菜单，里面是「任务书」「数据手册」「设计审查」；点击后自动收起，点外部或按 Esc 也能关闭。去掉了「读取全树 · 写入」文案、「核心选型」「补绘电路」快捷按钮，以及「自动绘制、改名并检测」勾选框——**该自动执行现在默认始终启用**（完全权限且相关能力开启时生效；只看方案请写明“仅预览”）。1.3.0 起普通卡片也默认无框自动绘制，手动预画框→移动→继续生成改为卡片上的「手动画框」显式入口。

## 0.15.21：完全权限下绘制和检测在同一轮完成

完全权限默认启用自动绘制、改名并检测（0.15.22 起不再有勾选框），明确发送“请补绘选中节点的原理图”，会先校验方案，再按真实库引脚和电源树端口放置、具名布线，等待网表和全图 DRC 返回后才完成回复。无需再点「应用修改」或「继续生成」。预检不通过会先尝试修订；写入中断或检查不可用时会报告实际状态，不自动重放。只看方案请写明“仅预览”。一般修改、删除、替换和 MCP 不走自动写入通道。

需要缩短既有网络名时，请在完整图页和整树范围发送“帮我把原理图中的连线标签改短”。插件只修改导线的 `net` 字段，不重画路径。若旧名和目标名已同时存在、部分导线已被删除或无法确认端点，请先核对原图和历史版本；改名不会恢复已删除的走线。

## 0.15.20：短网络名、生成前预画框与节点名标注、描述只显示第一行

- **短网络名**：新生成的电源轨用 `PWR`、`BUCK`、`BUCKBOOST`、`IN_FILTER`、`OUT_SHUNT` 等短名；信号用 `DAC_MCU_SCL`、`MCU_BUCKBOOST_EN` 等 `<短节点名>_<短节点名>_<线名>`；局部网用 `MCU_NRST`、`DAC_VREFIO` 等节点前缀，不再生成 `PB_PWR_..._<哈希>` / `PB_SIG__..._<哈希>` / `PBLOCAL_<哈希>_`。**已有旧长名保持原样以免断开已有连接**；新生成/新信号接口用短名。旧模块不会自动改名；若要把现有已生成模块也换成短名，需要先清空旧模块电路再重画（本版未做自动迁移）。
- **生成前预画框**：点击节点电路的生成后，先只画黑线框，并在框左下角写 `流程图节点标题 · 角色`（例如 `3.3V辅助Buck · 变换`、`输出储能与滤波 · 处理`）。卡片提示「接下来的原理图将在此黑线框内生成」，列出框内无关元件（如 `U1、C2、C3`）和既有导线，请你移动它们，或把框连同核心器件移到其他空白区域；调整好后点「继续生成」。不想继续可点「取消并移除黑线框」。
- **描述只显示第一行**：节点上和属性栏第一栏第三行只显示描述的第一行（题目）；按回车换行后的全文只在属性栏「完整描述」文本框中显示和编辑。

## 0.15.19：报错后直接再次询问 Agent

节点补绘、核心选型、原理图生成/修改、网表/DRC 检查或流程图应用报错时，错误提示下会出现 **「遇到问题，是否再次询问？」**，提供「再次询问 Agent」和「暂不」。点「再次询问 Agent」会把动作类型、目标页、节点、完整报错及“不要让我决定怎么改”的修复要求发回当前对话，由 Agent 自行诊断并给出修正后的完整方案；用户只需确认新方案，不需要研究线名、引脚或接线。

同时增强信号接口报错：会列出 netPrefix、要求格式（`kind:"signal"`、`<netPrefix>_<线名>`）、两端当前已有线网，并一次列出全部有问题的接口；对端本轮未参与也要先给本端补线，两端都参与时必须同名。Agent 节点设计规则也明确：接口未标注协议时按节点职责定线名并说明假设，报错后自行修正，不把技术修复推回用户。

## 0.15.18：让模型明确看到引脚工具

节点设计这一轮里 Agent 曾说「可用工具没有 deviceInfo/devicePins/instancePins」，其实不是 EDA 或运行时禁用，而是原来的工具说明把 `deviceInfo`、`devicePins` 嵌在 `searchDevices` 的正文里，只有 `searchDevices` 是顶级条目，模型枚举工具时看漏了。现在「可用工具」先给出**本轮工具名索引**，并把 `deviceInfo`、`devicePins`、`instancePins` 拆成独立条目；提示词也明确“工具名在清单里即可调用”。`instancePins` 仍只在元件库搜索和读取原理图都开启时提供。

## 0.15.17：单部件引脚核对与补绘复用修复

修好了「Agent 已经读到数据手册、也愿意设计，但 `devicePins` 对普通电容/TVS/MOS/保险丝都报缺少可核对引脚」的问题。嘉立创的 `lib.get()` 对单部件也把 `subPartNames` 写成 `["<型号>.1"]`，而 `lib_Symbol.getGeometry(..., "<型号>.1")` 对单部件不返回 `subPartName`；旧逻辑把它当多单元严格比较，导致所有普通单部件都查不到引脚。现在按库几何是否真正带 `subPartName` 判断多单元：单部件直接给 `pins`，真正的多单元（如 OPA2320）仍按 `units` 核对。

同时修复补绘复用：已有 `U1` 等单部件实例读到 `SubPartName=<型号>.1` 时不再被误判为「无法核实子部件引脚」；之前用通用 `modify` 放下、没有归属标记的 C1/C2/Q1/D1 等外围件，只要方案零件与当前页唯一供应商匹配，会被认领回原模块，不会重复放一遍。旧历史 `bbox` 若已包不住当前实际模块器件，也不再作为禁区堵死整页布局。`deviceInfo` / `devicePins` 也补上了 `libraryUuid`、`symbolUuid`、`symbolLibraryUuid` 等身份字段，精确 C 编号查询不再丢 `libraryUuid`。已用当前工程的 12 个真实器件（U1–U7、C1/C2/Q1/D1）做离线数据回放：补绘方案能复用 U1 和四个旧外围件、完成布局/布线且不重复放置。

## 0.15.7：阅读器链接、默认读取和对话跟随

手册面板可以粘贴原始 HTTPS 地址，也可粘贴带 `file=` 的 Chrome 扩展阅读器地址，只请求其中通过校验的 HTTPS 原件。若 TI 等站点不允许嘉立创跨域下载，就用「打开原页下载」在浏览器保存 PDF，再本地导入。新下载、导入和替换的 PDF 默认可供 Agent 读正文，已有的关闭状态不会批量重置，仍可在列表撤回。不自动发送视觉图片。生成期间思考步骤和回复跟随到对话底部。

## 0.15.6：立创手册预览页、电源规则和自动缓存

启用联网后，Agent 可从库手册入口获取公开 PDF，成功解析后缓存并读取相关正文，不自动调用视觉模型。立创预览页若受跨域限制，已核实的两个公开入口有直链兜底；其他不能确认原件的入口仍可手动下载导入。全插件最多 10 本，自动缓存满额时淘汰最早的自动缓存，不删除手动导入或旧版无法辨认来源的文件。公开缓存可以在面板关闭读取授权；旧版已保存但未授权的资料不改授权。电源任务按需加载稳压、升降压和输入保护的专用检查规则，不扩展到高速信号、射频或 FPGA 专项设计。

## 0.15.3：器件选型与手册查询先查嘉立创库

新增器件先按型号或规格查库；已有 C 编号时精确查询，读取库符号和详情所提供的手册链接。若已导入并授权，则可读取手册正文。只有库和已授权资料都不足时才建议公网网页兜底。库接口没有返回链接不等于嘉立创网页端没有附件，不能把符号引脚或产品摘要当作典型电路证据。

## 0.15.2：从节点直接绑定原理图选区

单独选中节点，点右侧「关联电路 → 绑定」，小窗收起。到同一原理图页点选或框选器件，新选区稳定后自动写回节点并展开。不变的旧选区不能自动识别为新操作，可点收起栏的「绑定」手动确认；「取消」或「展开」退出而不保存。已绑定节点双击仍可定位。

「全部器件」显示关联中有型号和供应商编号的器件，并汇总供应商编号，核心编号加粗靠前。核心选型仍单独编辑。库存快照与 Agent 本轮对当前原理图页的只读核对分开，均不等同于网表或 DRC 检查。

## 0.15.1：模型并发与限流恢复

在预算助手「配置」中可设置「本地模型并发」（1–8，默认 3；1.2.9 起由 2 调整为 3）。多个文本模型任务共享队列；前端对话仍一次发送一条。遇服务端临时限流会排队退避，最多重试 3 次，且不重跑已输出的回复或已执行的工具。此设置不会提高服务商额度；频繁限流时建议改为 1，或检查账号套餐及其他客户端的占用。

## 0.15.0：从电源树设计意图到可核验的原理图

电源树描述设计意图，Skill 提供设计经验，数据手册提供技术依据，Agent 提议设计，绘图引擎执行确认后的方案，检查引擎核验结果。

- **Shift + 点击**画布或节点树，可增减所选节点。完全权限下 Agent 读取整棵树，包括未选中和未绑定的节点；设计栏「写入」可跟随选择、只限所选或明确切到全树。只读上下文不因选中或导入 Skill 而获得写权限。
- **节点说明 → 端口与设计条件**可记录独立回流、参考地和已确认条件，预览后只写回电源树。正负极与地可仅作端口。正负共用一个连接器时，在正极选择配对负极并填入不同的真实脚号；只为正极选型和放件一次。
- **核对器件绑定**在当前图页对比实际同型号器件；复核后更新关联，不新增、删除或移动图元。**设计审查**区分存档进度、图面计划和实际网表/DRC，列出器件级手册缺口。独立模型审查需另点发送，且不能改工程。
- **Skill 2.0**支持文本、目录及本地 ZIP 预览，可选择主入口、子 Skill 和文本附件，按场景检测、适配、复检和启用。外部脚本不执行；PCB 规则不用于原理图。新增输入保护、明确四开关升降压的布局模板及独立图面计划检查。

操作示例和验收边界见 [0.15.0 设计与验证说明](./docs/design-workflow-015.md)。

## 数据手册与节点补绘（沿用 0.14.0 工作流）

在嘉立创 EDA 专业版打开目标原理图页，启动电源预算，在 AI 面板选 **完全权限**。配置中启用元件库搜索、读取和生成原理图；补绘还需开启修改原理图。建议先用测试工程或空白图页，保存一份工程副本。新路径依赖符号及引脚几何等接口，建议使用 4.1.128 或更新客户端；接口不可用时停止自动写入。

0.13.0 的「任务书 / 核心选型 / 补绘电路」之外，AI 设计栏新增 **数据手册**：面板按当前电源树器件（优先选中节点，支持自定义型号与 C 编号）列出资料。

1. 发送「参考小车案例，设计电源树并给出核心器件候选供我选择」。说明电池范围、负载峰值、通信接口与地划分。选择「新流程图」或「本流程图」，**应用树本身不会写原理图**。
2. 在方案下方选择主控、降压芯片等核心件，允许跳过；没有候选时可点 **核心选型** 后发送。普通阻容、排针、Type-C 插座等默认不逐一征询，关键晶振等可另列。下拉到「重新选型」或「自定义」可以换一批候选；自定义可填型号、C 编号，也可填成本、封装或性能要求。已选好的选项先写回电源树，未确认的新候选不会改原理图。底部「应用到：」右侧三个按钮：**电源树**只绑定已选项、不放器件；**电源树和原理图**放置选定核心件并绑定；**重新选型**先保存已选项，再发消息让 Agent 查库返回新卡。新卡保留已选结果，只替换待重选的槽。已关联原理图的节点若更换主件，会先要求核对旧电路。
3. 选中一个或多个功能节点，点 **任务书** 本地查看端口、负载和待确认项，不调用模型。点 **补绘电路** 会填入可编辑的提问，发送后核对卡片中折叠的器件/网络清单，点 **应用修改**。未选节点时可以请求全树方案，复杂工程建议逐模块生成。只有用户确认的方案才写入，既有手工电路不会被自动替换。
4. **补绘卡片可按模块选模板**：自动识别、LDO、Buck、MCU、通用。已有器件保持原位；新器件按实际符号几何与功能排布。同网优先正交直连和分支，无法安全直连时以同名短线连接；不穿越已有布线。空间不足时尝试图框外，打印前请检查范围。若中断，先看已写清单再补绘；流程图撤销不撤销 EDA 图元。
5. **检查电路**：补绘写入后自动读取实际网表并执行原理图 DRC。右键已关联节点 →「检查电路」，或点检查器「关联电路」下的按钮，可随时复检。查看器件、网络、引脚的匹配数及预期值与实际值，点「定位」选中有关图元。点「让 AI 分析…」会将摘要放入输入框，核对并发送后才请求模型。报告随流程图保存，是快照而非实时监控。
6. **检查范围**：全图 DRC 单列，不把无关错误算到本节点；明确节点错误自动标红，修复并复检一致后自动红灯恢复待检测，人工不通过不会被覆盖，只有人工可标绿。仅放核心件、缺少基准或网表不可用时不报通过。网表核对只验证方案已声明的端点；元件参数、未声明的功能引脚、时序与热设计仍需工程师确认。
7. **数据手册**：先在面板选择器件、填写可选版本号，导入本地 PDF，或用「自动搜索候选」查找公网 HTTPS 直链。点击候选只填入链接，不下载。下载需要联网能力和目标站点允许跨域；失败时可改用本地文件。打开原页、搜索正文或查看「知识档案」。遇到图片电路，需单独配置视觉模型，再逐页确认发送。读图结果是模型摘要，不是已核准的连线。
8. **让 Agent 参考手册**：逐本开启「允许 Agent 读取」（默认关闭），点击「AI 分析」只预填草稿，或选中节点后发送「请按手册第 8 页的典型应用补绘外围电路」。只读资料员沿用对话模型，最多增加一次模型请求；可在手册面板关闭。设计卡的「设计依据」可跳回原页，写入后也可从节点的关联电路回看。逐字核对只证明出处存在，不能证明设计正确。

资料按工程、型号和供应商编号分开缓存，替换 PDF 会清除图摘并关闭该本授权。撤权阻止后续资料读取，不会撤回已经发出的模型请求，也不会自动删除已有对话、导出的工程或其中保留的短引。

完整工程仍使用 v2 格式；无坐标的 `power-tree-ir`、选型槽和节点模块协议见 [Agent 文档](./docs/agent.md)。旧版「生成到原理图」和通用 `modify` 仍保留，但不等于上述分阶段模块绘图，请勿对已放置模块重复执行旧版全图生成。

## 设计目标

以电源从正极流向负极为主线，将电路拆分为可单独描述输入/输出规格的节点：

- **正极**：电源入口。
- **变换**：电压变换节点，例如 DC-DC 或 AC-DC，用于升压或降压。
- **处理**：信号处理节点，例如单片机、滤波电路。
- **地网络**：作为背景网络，标识变换和处理节点使用的参考地；绘制时始终位于普通节点之下。
- **负极**：电源回流终点。

项目希望根据各节点的输入、输出规格生成对应原理图，让设计过程更可审查，而不是黑盒式生成。

## 界面与快捷键

当前扩展已包含流程图编辑器的界面：空白流程图画布、流程图标签、节点放置、连线、图层切换、参数检查器和 AI 对话面板。未选中节点时，检查器按正极、变换、处理、地网络、负极分组显示节点；树中单击节点可在画布上选中并以青色高亮，直接单击画布节点可查看右侧参数面板；绑定过原理图的节点双击后会跳转到对应图页并缩放到绑定区域。新建空白流程图显示白色网格画布。0.3.x 已接入原理图生成与回读，并把流程图快照保存在扩展配置里；0.4.x 起，检查器可填写节点电源特性并自动计算联动功率，信号连线可填写协议/控制/采集与通信高电平；0.4.2 起节点名称/类型合并为只读摘要，所在网络按节点在地网络容器中的位置自动显示；0.4.3 起绑定按当前激活的原理图图页工作，可绑定/定位工程内任意原理图；0.4.5 起导通电阻模式自动计算线损、效率与扣除线损后的输出功率；0.5.0 起右侧预算助手接入 OpenAI 兼容对话接口，需先在面板右上角配置 API；0.6.0 起预算助手新增 **Agent 绘图**，可按电源树建模规范生成/修改当前流程图，方案经确认后应用并可撤销。

新建节点按 15 px 栅格定义尺寸：正极 7×2、变换 9×3、处理 9×4、负极 7×2、地网络 11×6。放置节点时显示 40% 透明的鼠标跟随预览；正极、变换、处理和负极分别使用开始、判断、处理和结束形状；地网络是半透明容器，可拖动右下角按栅格调整大小，且只允许与负极节点连线，普通内部节点仍可互相连线。连线端点贴合节点轮廓，并统一按全局 **7.5 px 半格坐标**约束：在节点外接矩形边缘取半格候选点，再过滤到节点实际轮廓内（圆角/斜边节点不再沿 SVG 轮廓弧长绕圈取样，处理节点保持原行为，自定义 SVG 节点同样适用）；连线工具悬停节点时显示圆形吸附预览，路径为水平/垂直折线；信号图层连线与电源图层同色且均为实线。单击连线可在检查器中修改图层或方向并删除；当前图层的连线位于普通节点之上，非当前图层的连线位于地网络之下（从下到上：非当前层连线 → 地网络 → 普通节点 → 当前层连线），与节点重叠时点击当前层连线即可选中；不同图层的连线重叠时**以当前图层为准**（电源图层下优先选中电源线，信号图层下优先选中信号线）；移动节点时，相关连线端点随节点移动并保持栅格路由。

画布逻辑尺寸为 **1920×1244**（由 1080×700 按比例放大，高度取整）。放大的是可编辑范围：已有节点和连线坐标不变，新增空白区域位于右侧和下方；节点移动/地网络拖拽的可达范围同步扩大，导出的 PDF 流程图页也按新画布渲染。旧文件中保存的旧版整幅视图会自动适配到新画布，其他缩放视图保持不变，可按 `F` 适应画布查看全部。

在画布空白处按住鼠标左键拖动可以框选节点：普通节点与选框相交即选中，地网络容器需要完整框入才会选中。框选多个节点后，按住任一选中节点拖动，所有选中节点以同一偏移整体移动，保持相对位置，连线和画布边界同步更新。框选或整体拖动结束后，紧随的点击不会把多选误恢复成单选；单击空白或单个节点仍按原逻辑更新单选。框选只选择节点，不选择连线；但框选多个节点后按 Delete 或使用右键菜单删除，会一次删除全部选中节点及其相连导线。选中单条连线后按 Delete 可删除该连线。

连线会随节点移动：一条连线两端的节点同时移动时，连线折点一起平移，整条连线保持原有形状；只移动一端时，端点跟随节点，原折点保持不变。点击选中连线后，线上会显示可拖动的折点圆点；没有折点的连线会显示一个中点圆点，拖动它会新增一个折点。折点可拖动调整，按 7.5px 栅格吸附并限制在画布内，右侧检查器会提示「拖动连线上的圆点可调整折点位置」。此前已经保存、节点与折点已错位的连线不会自动回正，可选中该连线后拖动圆点修正；旧版沿节点轮廓弧长取样得到的非半格端点也不会自动回写，重新连线后会按新的半格坐标吸附。

标签宽度为 134 px，可通过左右箭头滚动。快捷键 `1` / `2` / `3` 分别切换选择、连线和文本工具；`Q` / `W` / `E` / `R` / `T` 分别进入正极、负极、变换、处理和地网络的放置模式；`S` / `D` 分别切换电源图层和信号图层；**`（反引号，数字 1 左边的键）在信号图层切换连线方向（单向 ↔ 双向）**。电源图层连线固定为单向，不能切换为双向；信号图层连线可选择单向或双向。点击起始节点边缘后，在画布上点击添加折点，点击目标节点完成；按 Esc 或切换工具会取消未完成连线。地网络仅允许与负极连线。滚轮缩放，Ctrl+滚轮慢速缩放，Shift/Alt+滚轮分别纵向/横向平移；Tab 或 F 适应画布。按住右键拖动可平移画布，即使指针位于节点上；不拖动的右键单击节点仍可打开重命名、状态和删除菜单。选中节点或连线后按 **Delete** 删除；Backspace 不再用于删除。Ctrl+Z / Ctrl+Shift+Z 撤销/重做；图层眼睛默认处于显示状态，点击切换非选中图层显隐；浮窗工具栏提供「收起」，收成紧凑栏后可点「展开」恢复。

### 工具栏与检查器（0.3.4）

- 工具栏：`文件`（保存 / 另存为 / 导出 / 导入流程图）；`PDF` 紧邻文件右侧；`AI` 位于图层方向按钮左侧，并用竖线隔开；`联动/断联`（当前板子未联动时显示「联动」，已联动时显示「断联」，激活高亮表示已联动），绑定模式下其旁显示红粉色 **取消**；**收起** 按钮位于节点按钮（正极/变换/处理/负极/地网络）右侧，用分隔线与节点区隔开。窗口标题在展开状态为「电源预算 | 电源树驱动的硬件开发工具」，收起为紧凑栏时显示「电源树驱动的硬件开发工具（选中原理图后点击绑定）」；**展开**、**收起** 按钮按下时会变暗，松开后恢复原色。
- 顶部 **电源预算** 菜单下提供 **启动电源预算** 子项；版本信息放在 **编辑器设置 → 关于**。
- 右侧检查器：节点分组下方新增 **EDA 编辑器**，包含 **系统日志**、**Agent 生成流程图**、**当前原理图** 三个入口。
- 节点树标题右侧的 **收起 / 展开** 可折叠节点分组，EDA 编辑器入口保持可见。
- 选中节点后，参数面板显示只读的 **节点名称 · 类型** 和自动识别的 **位于：网络**；**读取 EDA 当前选区** 会从当前激活的原理图图页读取选区，把器件位号、矩形框 ID、包围盒与所在原理图/图页一起绑定到节点，并在面板里显示该区域的**只读预览图**（由 `sch_Document.renderRegion` 渲染）。
- **定位** 会选中绑定图元，有矩形框时按框的包围盒 `zoomToRegion` 适应缩放；**双击带绑定电路的节点** 会把浮窗收缩成一条紧凑栏并跳转到对应图页/电路、适应缩放，点栏里的 **展开** 可恢复窗口。
- 原理图选中电路后，把流程图浮窗收起，点击紧凑栏的 **绑定** 按钮（「展开」左侧）可带入选区并自动展开流程图，进入“选择目标流程图 + 点节点完成绑定”模式；没有选中电路时点击不变。
- **当前原理图** 视图提供打开原理图、从原理图同步、生成到原理图、读取当前选区。

## 0.3.x 新增：电源树与原理图双向绑定

流程图不再只是界面原型，而是可以真正操作嘉立创 EDA 原理图：

- **流程图 → 原理图**：为每个已绑定器件的节点放置器件，并按「引脚 → 短导线 → 网络符号」的方式把输入、输出、地接成网络。器件上会写入 `PowerBudgetNodeId` / `PowerBudgetRole` / `PowerBudgetVin` / `PowerBudgetVout` / `PowerBudgetGnd` 属性。
- **原理图 → 流程图**：按上述属性回读器件，结合网表的引脚网络重建节点、连线与正极/负极/地网络，画布布局同步回流程图。
- **元件库检索**：在联动面板里搜索嘉立创器件库，选中节点后一键绑定器件；位号由 EDA 自动分配。
- **Agent 协作**：Agent 可以先用 `powerBudgetApplyFlow` 画好电源树，你在编辑器里剪枝、加叶、绑定器件，再一键生成原理图。

### 生成规则

1. 只有绑定了器件（`libraryUuid` + `name`）的变换/处理节点才会放置器件；未绑定的节点计入「跳过」。
2. 输入/输出/地引脚按名称与所在边自动匹配（`VIN/IN/VI/VCC`、`VOUT/OUT/VO`、`GND/VSS/0V`），也可在绑定信息里显式指定引脚名。
3. 每根引脚先引出一段 150 单位导线，网络符号必须放在导线端点上才会成网——这是实测确认的 EDA 行为，直接贴引脚不会连通。
4. 生成时读取当前图框（标题栏 Width/Height，失败时回退 sheet 图元包围盒或 A4）与符号本体几何：按 EDA 原理图 Y 向上翻转，将流程图节点包围盒铺进扣除边距与标题栏后的安全区，并按符号本体中心校正锚点；回读时按同一映射反算。每个节点独立生成，互不覆盖。
5. 流程图快照按工程保存在扩展用户配置里，带修订号；Agent 写入后编辑器会提示载入。

### 使用步骤

1. 在嘉立创 EDA 专业版打开工程，进入原理图。
2. 点击顶部菜单 **电源预算** → **启动电源预算**。
3. 右侧检查器 → **EDA 编辑器 → 当前原理图**，可看到当前工程/原理图/图页，并提供同步与生成入口。
4. 选中节点，可按需在 **元件库检索** 中绑定器件，或在 **关联电路** 中绑定电路；节点所在地网络会按位置自动显示「位于」。绑定电路前先切到目标原理图图页，关联电路有两种方式：
   - **节点说明**：**关联电路** 上方有「核心器件」「供应商编号」单行输入与「描述」多行输入框；它们随流程图保存、导出/导入并进入 AI 上下文。0.11.1 起两项都支持用 `;` 分隔多个值（如 `TPS55288RPMRQ1; AMS1117-3.3` / `C286257; C2891839`，顺序对应）。在任一输入框按 **Enter** 会逐个查询嘉立创元件库，把规范名称与供应商编号回填到「核心器件」「供应商编号」供确认；只查到一个时仍沿用原绑定行为。也可让 Agent 选型填写。**核心器件/描述是选型记录，不会代替真实库绑定**。0.11.3 起底部「导入到原理图」按钮及状态圆点已移除，页脚恢复为「已接入 EDA · 流程图快照自动保存」；生成原理图仍使用节点已绑定的 `binding` 和原有「生成到原理图」，点击元件库结果仍会回填核心器件与供应商编号。
   - **供应商编号/多器件查询**：在「供应商编号」填入一个或多个真实 C 编号（用 `;` 分隔）后按回车或离开输入框，扩展会用 `LIB_Device.search` 逐个按编号查找；只有返回结果的 `supplierId` 与编号精确一致才接受，并回填「核心器件」。填多个器件时会一次填入多组型号/编号供确认（不再覆盖成单个）；只选一个时沿用自动绑定。未找到的项会单独提示，不编造型号。
   - **页脚**：0.11.3 起已移除 0.11.1/0.11.2 的底部状态圆点与「导入到原理图」按钮，恢复「已接入 EDA · 流程图快照自动保存」。多核心器件查询、Agent 选型及 `coreImports`/旧 `primitiveId` 修复仍保留；底层 `importCoreComponents` 接口保留但界面不再提供入口、不会自动调用。
   - 原理图里用矩形工具画一个框（可同时选中框和器件）→ 回面板点 **读取 EDA 当前选区**（按当前激活图页读取，不会切回第一张图页）；
   - 或先收起流程图浮窗，在原理图选中电路，点紧凑栏上的 **绑定** 按钮；浮窗会展开，切换到目标流程图并点击节点完成绑定。
5. 点 **生成到原理图**；需要回读时点 **从原理图同步**。绑定电路后，双击节点可收起浮窗并跳到该电路。
6. Agent 写入流程图后，检查器会记录更新；到 **EDA 编辑器 → Agent 生成流程图** 点 **载入 Agent 流程图**。
7. **文件 → 导出流程图工程**（v2）会保存节点外观与 meta 文本、绑定信息、节点电源特性（`power`）、连线起止点/拐弯折点/方向与信号属性（`signal`），以及画布缩放和图层状态；**文件 → 导入流程图工程** 原样还原到新的流程图标签槽位（不覆盖当前画布）。

## 0.4.x 新增：节点电源特性与联动功率计算

右侧检查器的节点摘要下方为 **电源特性** 区块。选中节点后可以填写该节点的电源规格；面板根据**电源图层**连线自动计算输入特性、功率损耗、系统总功耗与接地电阻。规格随流程图导出/导入、工程快照和 Agent 存储一起保存。

### 角色与连线

- **功率联动只读取电源图层连线，并按连线起点 → 终点计算**；电源层连线固定为单向，无法切换双向；信号层连线不参与功率计算。
- **正极**没有输入时显示 **源头节点**；**负极**没有输出时显示 **回流节点**，输出全部接到负极节点时显示 **接地节点**。地网络容器接入电源层连线时也按接地节点计算。
- 输入/输出列表按节点序号排列，节点显示为「名称 · N序号（类型）」；输入节点 1 为排序后的第一个输入。上级输入特性和负载校验以输入节点 1 为准；继承上级默认带入输入节点 1，也可在下拉列表中选择其他输入。多输入时面板会注明。
- 负极回流/接地节点的输入路径中出现正极、变换、滤波处理等非负载节点时，显示 **有短路风险！**。
- 处理节点不改变电压；滤波模式和负载兼输出模式的输出电压都继承上级。

### 默认值与编辑规则

- 输出纹波默认 **1%**，效率默认 **100%**；输出规格默认「恒定」，取消勾选后可填写 Min ~ Max 范围。
- 处理节点默认勾选 **负载**；取消勾选后进入滤波模式。负载模式下 **输出功率** 默认未勾选、值为 **0 W**。
- 正极/变换节点的「输出功率（V×I）」由输出电压×电流自动显示；**正极** 的额定/最大功率留空时按 `V×I` 推算，填写后以填写值为准（可大于或小于 `V×I`）；**变换** 节点则与上级能力、自身额定/最大功率、`V×I` 取最小值作为可提供功率上限。导通电阻模式改用「功率参数」中的自动计算链（见 0.4.5）。
- 接地电阻按每路输入保存，缺省 **20 mΩ**；面板按 `I²R` 自动计算电阻功率，便于接地电阻选型。

### 功率计算

- **正极（源头）**：输出功率按 `V×I` 计算；额定/最大功率填写后覆盖自动推算值。系统总功耗取所有下级负载的最大需求并计入变换损耗；超过最大功率报错，超过额定功率警告。
- **变换**：
  - 非导通电阻模式：下方可提供功率不超过「上级可提供功率、本节点额定/最大功率、本节点 `V×I`」的最小值。
  - 手动效率：`向上取电 = 下级功率 ÷ 效率 + 损耗功率`；
  - 手动损耗功率：效率按 100%，`向上取电 = 下级功率 + 损耗功率`；
  - **导通电阻**：不使用本节点额定/最大功率；计入功率按本节点输出 `V×I`（为空时按上级继承规格）计算，并以上级最大功率为上限；`线损 = I²R`，`输出功率 = 计入功率 − 线损`，`效率 = 输出功率 ÷ 计入功率`；`I` 优先取本节点/上级输出电流，缺失时按功率与电压推算。面板显示 `R`、计算电流、线损、输出功率与效率，下级继承扣除线损后的输出功率；支持 Ω / mΩ 输入切换。来源节点的额定/最大功率仍用于系统过载、超额定校验。
  - 面板显示下级功率合计、可提供功率、向上取电、损耗与效率；填写额定/最大功率后也会校验下级需求是否超出容量。
- **处理**：
  - 滤波模式：输出电压/电流/功率/效率继承上级，只使用自身纹波；下级取电按透传计算。
  - 负载模式：需求取「最大功率」（未填则取额定功率，均未填则为 0），默认不向下级供电。勾选 **输出功率** 后，该节点在自身负载之外向下级提供所填功率，输出电压继承上级；面板同时显示继承的输出电压与自动输出电流。
  - 面板显示上级可提供功率与「本级最大功率 + 下级需求」的比较；下级需求超过输出功率时给出错误提示。
- **上级输入特性（自动）**：显示输入节点 1 的有效输出电压、输出电流、纹波、效率、输入总功率与可用功率；**继承上级** 会把上级输出规格复制到当前节点（上级为处理/滤波节点时使用其有效规格），不复制额定/最大功率、损耗与接地电阻。
- **接地与回流**：
  - 回流电流按各输入上游负载的最大功率与有效电压计算；电压有范围时给出电流范围。负载电流范围按「最大功率 ÷ 最大电压」到「最大功率 ÷ 最小电压」换算。
  - 接地节点按每路输入默认 20 mΩ 计算电阻功率 `I²R`（同时给出最小/最大电流对应的功率范围）。回流节点和接地节点都显示回流电流合计。

- **可用功率与旁路功率**：`pbPowerAvailablePower(model,id)` 取输入节点 1 的有效功率范围（即「输入总功率」），再由 `pbPowerOtherBranchPower(model,id)` 对同一直接上游节点（`pbPowerFirstInput`）的其他输出支路计算 `pbPowerRequiredInputPower` 并求和（递归包含各支路的下级负载，沿用「下级功率合计」的最大需求口径并计入支路变换损耗），排除本节点自己所在支路。可用功率 = 输入总功率 − 旁路合计，最小值和最大值分别扣减并钳制为不低于 0 W；仅当输入总功率至少一端大于 0 时显示，为 0 或未填（`--`）时隐藏。旁路功率始终显示，无旁路时为 0.00 W。当前节点自己的下游负载不扣减；例如选中「降压至 3.3 V」时，会扣除同一上级下经「电机驱动」「上位机」等旁路的功率。

节点 `power` 字段的完整字段名、默认值与保留规则见 [`docs/agent.md`](./docs/agent.md)。

## 0.4.1 新增：信号层通信属性与连线规则

- **电源层单向约束**：在电源图层，工具栏的双向按钮禁用，反引号快捷键不会切到双向；选中电源连线时「方向」锁定为单向并显示提示。信号层仍可选择单向或双向。旧数据里的双向电源连线在载入/导出时会自动归一为单向。
- **信号方向（弱约束）**：双向代表双方互相通信（如双向 UART、CAN 等）；单向代表单向通信、采集、控制（如 ADC 采集、PWM 控制、显示屏单向数据、编码器/电机反馈等）。这是建模建议，编辑器不做强制校验，按实际主要用途选择；没有依据的协议/电平可以留空。
- **处理节点默认负载**：新建节点以及未保存过 `processLoad` 的处理节点默认勾选「负载」；取消勾选后为滤波模式。0.4.0 已显式保存为未勾选的处理节点保持未勾选。
- **信号层连线属性**：选中信号层连线后，右侧「连线属性」下方新增 **信号属性**：
  - 第一行 **信号类型** 可勾选 **协议 / 控制 / 采集**（支持同时勾选）。
  - 协议：`I2C / SPI / UART / CAN / USB / 其他（手输）`；控制：`PWM / IO / 其他（手输）`；采集：`ADC / DAC / PWM捕获 / IO输入 / 其他（手输）`。
  - 选择「其他（手输）」时显示自定义输入框。
  - **通信高电平** 默认填入两端节点中最高的电平（例如 5 V 与 3.3 V 取 5 V），可手动修改；下方会列出两端节点的识别结果。电平优先取节点电源规格/有效输出电压，其次取绑定网络名、节点描述与标题中的电压标注（支持 `5V`、`3.3V`、`3V3` 等写法）。
  - 取消最后一个信号类型后，高电平一并清除，恢复为未填写状态。
- **保存与联动**：信号属性随连线保存到流程图工程、扩展存储和 Agent 数据（`edge.signal`）；合并/替换更新连线及生成回写时按图层+端点保留已保存属性，原理图同步保留已有信号连线。把连线切换为电源层时会清除其信号属性。

## 0.4.2 新增：检查器精简与自动网络位置

- **只读节点摘要**：节点名称与类型合并为一行只读摘要（例如「动力电池 · 正极」），类型使用 正极/变换/处理/负极/地网络 短标签；原「当前选中」卡片的重命名铅笔和节点类型输入框移除。节点名称仍可通过节点右键菜单重命名，但面板内不再提供可修改设定。
- **移除冗余输入**：删除 **位号**、**器件** 以及 **网络绑定** 中的 输入网络 / 输出网络 / 参考地 输入框；原有 `binding`（器件、位号、输入/输出网络、参考地、关联电路）数据仍保留并随工程保存，生成、同步、导出与 Agent 读写不受影响，只是不再在面板中编辑。新绑定可通过元件库检索、从原理图同步或 Agent 写入完成。
- **位于（自动识别）**：根据节点矩形与地网络容器矩形是否重叠计算所在地网络，取容器标题中 `·` 前的网络名（如 `DGND · 5 V 参考地` → `DGND`），多个网络按从左到右用 `/` 连接，例如 `位于：GND/PGND/AGND`；不在任何地网络容器内显示 `位于：—`。选中地网络容器本身时也会列出其名称。
- **实时刷新**：拖动节点、移动或缩放地网络容器时，「位于」即时更新；切换选中节点也会刷新。
- **紧凑布局**：压缩检查器内边距、节点树行高、表单字段、电源特性与信号属性行距、电路/检索按钮和底部按钮高度，让更多信息在一屏内显示。

## 0.4.3 新增：跨原理图绑定与当前图页识别

- **按当前图页读取选区**：流程图绑定（「读取 EDA 当前选区」、紧凑栏「绑定」、当前原理图视图的「读取当前选区」）改为读取当前激活的原理图图页，不再固定工程内第一张图页；支持工程下所有板子（Board）下属原理图和游离原理图。切换到下一张原理图后再点绑定，不会再被弹回第一张图页。
- **不擅自切换图页**：读取选区不再调用打开文档接口；当前焦点不在原理图图页时会提示先切到目标原理图，而不会自动切页。
- **跨原理图绑定与定位**：捕获的选区会记录 `schematicUuid` / `pageUuid`（同时保留原理图名与图页名）；预览会按绑定图页渲染，定位（双击节点或「定位」按钮）会打开并定位到绑定所在图页。旧绑定缺少 UUID 时只在流程图的板子范围内按「原理图名 + 图页名」回退（0.5.15 起）。同步回读会保留节点已有的 `binding.circuit` 等绑定字段。
- **当前图页上下文**：状态查询、「当前原理图」视图与「打开原理图」使用当前激活图页；焦点不在原理图页时回退到工程内第一张可用图页。
- **同步 / 生成目标**：**从原理图同步**与**生成到原理图**以当前激活图页为目标（焦点不在原理图页时回退首张图页）；跨原理图的绑定预览和定位不受影响。
- 版本号升至 0.4.3。

## 0.4.5 新增：导通电阻自动功率链

- **自动计算效率**：勾选 **导通电阻** 并填写阻值后，只要上级或本节点有电压/电流/功率数据，效率不再显示 `Auto`，而是按实际线损自动计算并显示（如 98.65%）。
- **显示功率参数**：**功率参数** 区改为自动模式，依次显示 **上级继承功率**、**计算电流**、**线损功率（I²R）**、**输出功率（扣除线损）**；输出功率行从「输出特性」移到此处，并给出计算说明。
- **输出功率口径**：计入功率按本节点输出电压×电流计算（输出规格为空时按上级继承规格显示并参与计算，且不超过上级最大功率）；`线损 = I²R`；`输出功率 = 计入功率 − 线损`；`效率 = 输出功率 ÷ 计入功率`。本节点额定/最大功率不参与导通电阻计算，来源节点的额定/最大功率仍参与系统过载、超额定校验。
- **下级继承**：扣除线损后的输出功率作为下级节点的上级可提供功率，下级「输入总功率」与负载校验都按扣损后的值显示；滤波节点的效率也会继续继承上级（此前固定为 100%）。
- **动态继承显示**：导通电阻节点未填写输出电压/电流时，字段会显示上级继承值并在计算中使用；点 **继承上级** 才会把规格写入本节点，因此上级参数变化时可自动跟随。
- **缺数据提示**：上级与本节点都没有功率/输出规格时，显示 `0 W`、`0 A`、`100%` 并提示补全数据，不再只显示 `--` / `Auto`。
- 版本号升至 0.4.5。

## PDF 导出（0.4.16 / 0.4.20 / 1.1.12 / 1.1.14）

工具栏「文件」右侧的「PDF」按钮会把当前流程图与当前工程内节点绑定过的原理图图页合并成一个 PDF：

- 流程图固定为一页矢量页：**电源层**以 100% 不透明度 + 实线显示，**信号层**（连线与箭头）以 35% 不透明度叠加、连线为虚线；先绘制信号层再绘制电源层，保留全部节点、地网络与画布装饰。
- 地网络容器使用半透明填充与**实线**金色边框（虚线仅用于信号层连线），避免两种虚线在导出图中混淆。
- 页面右上角显示线型图例「电源：」+ 黑色实线示例、「信号：」+ 黑色虚线示例（线段与文字垂直居中）；不再显示图层百分比文字，百分比仅作为实际绘制设置。
- 每页原理图点击标题栏的 `Power-Budget-Management` 项目名称单元格即可回到 PDF 首页流程图；链接区域按当前页宽自动适配不同图幅（1.1.15 起，不再绘制左上角按钮）。
- 流程图固定使用日间浅色配色，无论编辑器当前为浅色或暗色主题，导出的页面都保持日间外观，不跟随主题切换。
- 流程图页上的已绑定节点带 PDF 内部跳转链接：点击节点会跳到同一 PDF 中对应的原理图页，并按绑定图元实时计算的区域以 `FitR` 方式缩放；区域不可计算时退化为跳到整页。
- 点击区域按绘制层级加入：先加入地网络容器链接，再加入其上其他节点链接；重叠时节点点击区域在上。
- 绑定图元区域在导出时通过 EDA 的 `sch_Primitive.getPrimitivesBBox` 实时计算（坐标单位 10mil）；旧绑定缺少 UUID 时按名称回退，工程外或图元已失效的绑定不生成区域跳转。旧绑定仍可跳到对应原理图页。
- 流程图由宿主用 pdf-lib 直接绘制为矢量图形，所有文字按系统字体的字形转为矢量轮廓；字体顺序与界面一致（思源黑体 CN Normal/Bold → HarmonyOS Sans SC Regular/Bold → 系统默认中文字体）。PDF 和界面都不再打包 `font/` 下的字体文件，文字仍为矢量轮廓，但不可选中复制。
- PDF 导出通过 EDA `SYS_ClientUrl` 的 `file://` 请求读取上述系统字体，因此需要开启扩展外部交互权限；如果系统没有安装任何可用中文字体，导出会提示错误。
- 仅导出当前工程中、被节点绑定的图页；同一图页只导出一次，按节点绑定顺序排列；旧绑定没有 UUID 时按「原理图名 + 图页名」回退匹配。
- 原理图通过 EDA 的 `sch_ManufactureData.getExportDocumentFile(..., 'PDF', ..., 'Current Schematic Page')` 逐页导出；工程外或匹配不到的绑定会跳过并在日志中提示。
- 导出完成后弹出系统保存对话框；流程图与原理图均为矢量内容。
- 节点跳转只作用于导出的 PDF 内部，不能打开或控制 EDA 编辑器窗口；PDF 阅读器需支持链接注释和 `FitR` 目标。

## 预算助手（0.5.0）

点击工具栏 `AI` 打开右侧 **预算助手** 面板。打开 AI 面板时，右侧节点/参数检查器保持显示，AI 面板作为独立一列排在其右侧，流程图区域相应收窄；关闭 AI 面板后流程图恢复宽度。面板顶部提供 **配置** 按钮，用于填写：

- **API 地址（Base URL）**：默认 `https://api.deepseek.com`；也可以填写完整的 `/chat/completions` 地址，或自建的 OpenAI 兼容代理地址。
- **API Key**：必填；保存后输入框不再显示 Key，留空保存表示保持已保存的 Key。
- **模型**：默认 `deepseek-flash`；可填写其他可用的 OpenAI 兼容模型。
- **能力与 Skills**：配置弹窗提供「核心能力（始终启用，不可关闭）」和「可关闭能力」：可关闭项为元件库搜索、联网搜索与网页读取、读取原理图的 AI 工作流、从电源树放置器件/生成原理图、修改原理图。
- **搜索轮数与对话时限**：在「可关闭能力」下方可分别设置「元件库搜索轮数」「联网搜索轮数」（1–999）；留空表示不设上限。0.11.0 起默认各 15 轮，1.3.3 起元件库搜索仍默认 15 轮、联网搜索默认 25 轮（已显式保存的值保持不变）；轮数按模型发起的一轮工具调用计，同一轮多个同类调用只算 1 轮，每轮最多 4 次。还可设置「单次对话时限（分钟）」（1–1440），默认 30 分钟，留空表示不设上限（仍可随时暂停生成）；达到时限会自动停止并保留已生成内容和思考过程。MCP 等其他工具仍沿用 3 轮 / 6 次保护。
- **内置 Skills**：`Skill/` 目录下的 3 个原理图 `.md`（读取原理图、从电源树放置器件/生成原理图、修改原理图）在配置的 Skills 区显示为「内置」，可逐项启用/禁用，不占自定义 Skill 名额。另有 `Skill/power-budget-mcp/SKILL.md` 作为外部 Agent 的 MCP 调用指南，不在内置助手的配置列表中。
- **自定义 Skills**：可导入自己的 `SKILL.md` / Markdown / 文本规则（最多 10 个、合计 80000 字符）。导入后默认显示「待复检 + 未启用」；需先运行兼容性检测，再通过「确认Skill」启用，且仅「完全权限」生效。检测/适配只分析文本，不执行 Skill 附件脚本/CLI。
- **EDA 执行引擎**：选择 CLI 优先、仅 CLI 或仅原生，按本页 0.16.0 说明配置。实时读取与原理图执行使用固定任务，通用 MCP 工具仅在完全权限且明确询问 CLI/MCP 时按需开放。

未配置时面板显示「使用预算助手前请先配置」，发送按钮禁用；保存配置后即可对话。1.1.16 起上下文栏只保留 2 种模式（旧版 `schematicFlow` 历史对话加载时归一为 `agentFlow`）：

- **分析绘制电源树**：发送无画布几何的电气拓扑和按需匹配的 `referenceCases`，可生成/修改流程图。
- **完全权限**：发送电气拓扑；当读取能力开启时还提供目标图页的选区、已绑定节点 ID 和只读快照。选中节点补绘按目标任务书执行；自动模式下明确请求的补绘、原位改名不再逐次点击，其余修改仍需确认。用户也可以直接用自然语言要求只分析、不修改。

读取原理图的「完全权限」上下文会在采集前先按当前流程图文档的板子绑定（`boardBinding`）定位对应板子的原理图：如果当前停留在其他板子的图页，会自动打开目标图页，再读取选区、绑定节点和只读快照；同一板子内当前页没有节点绑定时，也会切到节点电路绑定最多的图页。若当前页已在绑定板子且已有节点绑定（或没有任何节点绑定信息），则保留当前页；没有节点绑定信息时使用绑定板子的第一页。「分析绘制电源树」只发送流程图、不读取原理图，因此不会切换图页。切换结果会记录在上下文的 `schematic.schematicTarget`，失败原因记录在 `schematic.schematicTargetError`。

0.10.4 起，AI 回复生成时还会记录当次上下文对应的原理图目标页（随对话历史保存）。之后即使在对话过程中切到其他原理图，点击 Agent 原理图卡片的 **生成到原理图**、**重新生成** 或 **应用修改** 时，扩展会先立刻切回该回复对应的目标图页并弹出确认框；写入前会再次校验目标页，生成/修改请求同时携带目标 `SchematicContext` 给宿主，不会按“当前打开页”写入。卡片说明、确认框也会显示目标页；若回复所基于的板子与当前流程图绑定不一致，或目标页已不存在，会阻止执行并提示切回原流程图或重新生成回复。旧历史消息未记录目标页时，按当前流程图绑定板子与节点绑定重新定位。

上下文栏右侧有 **新对话** 和 **历史** 两个按钮。打开 AI 面板时会自动定位到会话最底部，并自动打开当前 EDA 工程最近更新的会话；当前工程没有历史对话时才显示欢迎页。对话完成后会自动保存到扩展用户配置 `powerBudget.aiHistory.<工程UUID>`，历史按工程隔离，1.3.3 起每个工程最多保留 25 条（此前为 30 条）；达到上限后点击「新对话」会打开当前工程的历史列表并要求先删除至少 1 条旧对话。历史记录可以重新打开继续聊天，删除时需要二次确认；每条对话最多保存最近 100 条消息，而每次实际发给模型的消息为最近 25 条（1.3.3 起，此前为 24 条）。打开 AI 面板期间切换 EDA 工程时，会自动切换到新工程的最近会话，历史列表也只显示当前工程。旧版本 `powerBudget.aiHistory` 未记录工程归属，升级后不再展示，避免跨工程串历史；原数据仍保留在配置中。

每条 AI 回复下方有 **重新生成** 按钮：重新生成会移除该条回复及其后的对话，并按当前上下文重新请求。输入框右下角有 **复制会话** 和 **发送** 按钮；复制会话会以 Markdown 纯文本复制完整会话，保留助手回复的原始 Markdown 语法，角色标记为当前用户显示名和「预算助手」。每条用户消息下方有 **修改** 按钮，点击后该消息会填入输入框；发送修改会从这条消息起截断后续对话并重新生成回复，取消修改会恢复原输入草稿。

0.11.0 起，AI 回复以流式方式生成并显示过程信息：助手消息上方有可折叠的「思考过程」面板——若模型返回 `reasoning_content`（如推理模型），会实时显示模型推理；不返回显式思考内容的模型则展示请求模型、工具调用、工具结果、生成回答等执行阶段，并注明未返回显式推理内容，不会伪造思考内容。默认 `deepseek-flash` 通常不返回显式推理，需要查看模型思考内容时可改用支持 `reasoning_content` 的推理模型。回复下方显示本次用时；生成中的回复旁和输入框右下角都提供 **暂停** 按钮。点击暂停会立即取消当前流式生成，保留已生成的部分回答与当前思考过程；达到单次对话时限也会自动停止并保留已生成内容。暂停的回复标记为「已暂停」，可继续提问或点击重新生成。用时、思考内容、执行步骤与暂停状态随对话历史保存（重新打开历史仍可查看），但不会作为消息发送给模型。

用户消息上方会显示当前嘉立创账号的昵称：优先使用 `getUserInfo()` 的 `nickname`，没有昵称时使用 `username`；复制对话中的用户角色标记也使用这个昵称。EDA 处于全离线模式（`isOfflineMode()`）或无法读取账号信息时显示「用户」。

API Key 保存在扩展用户配置 `powerBudget.ai` 中，不会写入流程图文件，也不会在配置读取时回传给页面。AI 回复使用 `images/logo.png` 作为头像，头像与名称位于正文上方，并按 Markdown 渲染标题、粗体、列表、表格、引用和代码块等。回复中的原始 HTML 不执行，链接仅允许 `http/https/mailto` 并在新窗口打开；Markdown 解析使用 `markdown-it`（MIT，许可证见 `iframe/markdown-it.LICENSE.txt`），打包后的 iframe 会内联该解析库。

网络请求通过 EDA 的 `SYS_ClientUrl` 发出：需要开启扩展的外部交互权限，并且目标 API 需要允许跨域（CORS）。如果直连超时或跨域失败，请填写可访问的 OpenAI 兼容代理地址。0.6.0 起，内置预算助手可以生成/修改**当前流程图**（须用户点击确认后应用）；0.7.0 起，在「完全权限」上下文中还可读取当前原理图快照，并通过用户确认后修改原理图器件/导线/网络标记；0.8.0 起还可按需搜索元件库、联网检索和读取网页。内置写操作仍不生成/修改 PCB，也不运行外部 CLI 或 Skill 附件脚本；导入的自定义 Skills 只提供文本规则。扩展沙箱不能直接启动本地进程，因此 CLI/脚本类 Skill 还需要额外的本地桥接服务或由外部 Agent 执行。

预算助手还可按需调用 `searchDevices`（`LIB_Device.search` 元件库搜索）、`webSearch` / `webFetch`（联网搜索与公开网页正文）。模型用 `powerbudget-tool-call` 块发起，扩展执行后把结果回传给模型继续回答。0.10.7 起，元件库搜索轮数与联网搜索轮数可分别配置（0.11.0 起默认各 15 轮，留空不设上限；1.3.3 起元件库搜索仍默认 15 轮、联网搜索默认 25 轮；同一轮多个同类调用只算 1 轮，每轮最多 4 次）；MCP 等其他工具仍受 3 轮 / 6 次保护。

0.11.1 起，Agent 可以按用户要求做**节点器件选型**：先用 `searchDevices` 查嘉立创真实器件，再在完整的 `powerbudget-flow` 方案中为每个节点写入 `coreComponent`（真实 name，多个用 `;` 分隔）、`supplierId`（同顺序 `;` 分隔）和 `description`（选型说明），不编造 binding、保留未改动节点。点击方案卡片的「本流程图」应用后，核心器件、描述与供应商编号写入节点。0.11.3 起底部「导入到原理图」按钮已移除；需要生成原理图时请使用原有节点绑定与「生成到原理图」。

已实测 `https://api.deepseek.com` + `deepseek-flash` 可以通过 EDA 的 `SYS_ClientUrl` 完成配置保存和对话；使用其他 OpenAI 兼容服务时，请确认服务地址、模型名、跨域策略和账户额度。

## Agent 绘图（0.6.0，0.7.0 起上下文为「分析绘制电源树」）

在 AI 面板的上下文选择器中选择 **分析绘制电源树**（或 **完全权限**），用中文描述目标电源树（例如“5V 输入，经 LDO 给 STM32 供 3.3V，加一个电机驱动并区分 PGND/GND”）。模型会收到当前电气拓扑、电源树建模规范、`powerbudget-flow` 输出协议与按需匹配的 `referenceCases`；需要绘制或修改时，在回复末尾给出完整的最终流程图方案。

- 回复中原始 JSON 代码块会被隐藏，改为一张 **Agent 绘图** 方案卡片：显示标题、摘要、节点/连线/地容器数量、建模提示，以及底部的 **应用到：** 分组。JSON 不合法或引用不存在的节点时卡片会显示错误，不会应用。
- 应用前会先做结构校验：节点 id 唯一、role 合法、edge 端点存在、ground 仅允许 `ground → negative` 的 power 单向回流汇总线（不能连其他角色）、电源层方向归一为单向等。纯负载没有回到负极（或未被已接入负极的地容器包含）时、PMIC 未填输出功率等情况会给出建模提示，但不会擅自改动用户确认的结构。
- 底部有两种应用目标：**新流程图**（沿用原主色按钮，自动新建标签并应用，原流程图保持不变）和 **本流程图**（白色灰字弱化按钮，应用到当前图）。本流程图非空时会弹出确认框，列明“当前/应用后”的节点/连线数量以及相对当前图的差异摘要（新增/删除节点、参数/名称变更、增删连线）；确认后才会替换内容。空白画布直接应用。应用后可立即用 **Ctrl+Z** 撤销；有未保存修改时 Tab 显示 `*`，Ctrl+S 保存。
- 应用到**本流程图**时，不会改变当前流程图的名称、文件保存位置和工程联动；旧节点绑定会保留。新流程图则使用方案 `title` 作为标签名，无原文件路径，原流程图名称与路径保持不变。
- 方案可以只给出拓扑，顶层写 `"layout":"auto"`（或不写全部非 ground 节点的 x/y），扩展会按功率流向自动分层排布，并为连线生成**绕开前方节点的水平/竖直正交折线**：折点形如 A(x1,y1) → B(x1,y2) → C(x3,y2)，每段只水平或垂直，不穿过任何非 ground 节点；若直线前方有节点，会从该节点外侧（约 20px 净空）绕行。也可以用 `groundGroups: [{ id, title, nodes: [...] }]` 声明各参考地包含哪些节点，扩展会自动生成包围这些节点的地网络背景容器；默认不需要为地容器画电源连线。若需按地域汇总回流，可加一条 `{ from: "地容器 id", to: "负极 id", layer: "power" }`（仅允许 ground → negative）。
- Agent 可以基于当前流程图修改参数、增枝、减枝：修改时沿用原节点 id 并输出**完整最终图**（不是局部片段），保留未改动节点与布局；只写 `power` 中要改的字段也会与旧参数合并保留，旧 `binding` 不会被空对象或未写的绑定字段清空。增枝的新节点用不冲突的 id 并接入供电/负极/地容器，减枝则同时移除节点及其关联边。
- 对现有图小改时，扩展会尽量保留同 id 节点的原有 `binding`、`power`、`status` 和未改动外观；若模型改用了新 id，会按“同角色 + 同标题且唯一”兜底恢复节点绑定。不要输出 `svg` 或 `edge.geometry`。
- 绘图能力不调用新的原生工具接口，也不要求模型支持 function calling；使用普通的 Chat Completions 文本响应即可。模型对模型能力、参数和输出协议见 [`docs/power-tree-modeling.md`](./docs/power-tree-modeling.md) 与系统提示词。
- 「分析绘制电源树」模式只修改**扩展里的流程图**；「完全权限」模式还可按下方原理图修改协议改动当前原理图（都要用户确认）。内置写操作仍不生成/修改 PCB，也不运行外部 CLI 或 Skill 附件脚本；导入的自定义 Skills 只提供文本规则。外部 Agent 仍可继续用 `powerBudgetApplyFlow`/`powerBudgetGetFlow` 走 CLI 通道（见 `docs/agent.md`）。
- **Agent 提问（0.6.3 / 0.6.5）**：当关键信息不足或需要选择方案时，模型可以用 `powerbudget-question` 提问块向用户提问。界面会显示问题卡片：可带若干选项（单选或多选）和手动输入回答的文本框；单题可点「发送回答」，回答会作为下一条用户消息自动发送给 AI。0.6.5 起还可一次提多个问题（`questions` 数组）：界面按「第 1 / N 题」逐题显示，回答一题点「下一题」，可回「上一题」修改，最后一题点「提交回答」后全部回答作为一条用户消息发送。已回答的卡片会被锁定，重新打开历史时也保持已回答状态。卡片中的问题和选项来自模型，回答前请确认内容。
- Agent 绘图默认**建议**每次带至少一个地网络容器（即使只有一种普通地，也可用统一的 `GND · 参考地` 容器包住相关节点），但这不是强制要求；用户明确说不要地网络，或当前需求无需分组时可以省略。手工绘图与早期样例同样按需省略。
- **地网络回流汇总（0.6.4）**：允许且仅允许从 `ground` 容器向 `negative` 画一条 power 单向线。负极回流电流会识别三种情况：① `DGND → 负极` 时，将 DGND 内未独立回负极的负载电流逐项加括号，如 `3.00 A + (2.00 A + 1.00 A) + 4.00 A`；② DGND 内节点各自连负极时按普通独立输入相加，不加括号；③ 混合时已独立接负极的负载不会重复计入地网络组，如 `3.00 A + (2.00 A) + 1.00 A + 4.00 A`；多个地网络各自一组，如 `(3.00 A + 5.00 A) + (2.00 A + 1.00 A) + 4.00 A + (1.00 A)`。组内电流按各负载独立项显示，总额仍自动相加。
- **信号层虚线（0.6.5）**：信号图层的导线用虚线显示，电源图层仍为实线；选中信号线时仍保留虚线样式并高亮。
- **Agent 查看内置案例**：0.12.0 起仅当提到案例或典型场景时按需附带 `referenceCases`。例如「参考案例7」读取全 3.3V 模块统一供电方案，「参考小车案例」读取案例 5。案例参数不是用户的实测值。

## 原理图阅读与修改（0.7.0）

- **阅读原理图**：在「完全权限」模式下，上下文会附带 `schematic.snapshot`：当前激活原理图页的器件（`designator`、`name`、`libraryUuid`、`x/y`、`rotation`、`mirror`、`properties`、引脚 `pins[].pinNumber/pinName/x/y/net`）、导线 `wires[]`（`primitiveId`、`line`、`net`）和网络标记 `netFlags[]`，以及选区、绑定节点和完整流程图。快照来自 EDA 的图形层枚举与网表，因此不需要用户重新框选整页。
- **完全权限修改**：模型可以输出 `powerbudget-schematic-action` 代码块，`action: "generate"` 将当前流程图的已绑定器件生成到当前原理图页；`action: "modify"` 则按 `operations` 执行 `updateComponent`、`replaceComponent`、`removeComponent`、`addComponent`、`addWire`、`removeWire`、`addNetFlag`、`removeNetFlag`。界面会把操作列表与影响提示展示在卡片上，点击「应用修改」并确认后，扩展才调用 EDA Source API 逐项写入；任一项失败会停止后续操作，写入后等待持久化并刷新绑定校验。
- **应用修改后绑定节点并设为待检测（0.11.4）**：当 `modify` 的 `addComponent` 用于补齐某流程图节点的器件时，可在操作里写 `"nodeId": "<流程图节点 id>"`。旧卡片未带 `nodeId` 时，扩展会按节点 `binding`/`coreComponent` 的型号、`libraryUuid` 或供应商编号回退匹配（同名多节点时不猜测，提示补充 `nodeId`）。点击「应用修改」成功后，新器件会自动写回该节点的 `designator`、`primitiveId` 和电路关联（`binding.circuit`），同时在原理图器件上写入 `PowerBudgetNodeId` 等回读属性，并把节点状态设置为**待检测**（黄色小圆点）；同一节点只绑定第一个主器件。
- **Source API**：修改基于 `sch_SourcePrimitiveComponent` / `sch_SourcePrimitiveWire` 的 `update` / `replace` / `remove` / `add` / `addNetFlag` / `removeNetFlag` 与导线 `add` / `remove`；器件支持改属性、坐标/旋转/镜像、`newDesignator` 位号，新增/替换器件必须使用快照或用户给出的 `libraryUuid`/`name`。`removeWire` 会删除导线组/连通网络走线，`removeComponent(withWires:true)` 会连带删线，确认前会提示风险。详细字段与提示词见 [`docs/power-tree-modeling.md`](./docs/power-tree-modeling.md) 与 [`docs/agent.md`](./docs/agent.md)。
- **外部 Agent（CLI）**：`powerBudgetReadSchematicSnapshot` 返回同款快照；`powerBudgetApplySchematicOperations` 接收同一 `operations` 数组并返回逐项结果。外部调用不经过 UI 确认卡，调用方应自行确认后再执行。

`sample/` 中提供了 7 个电源树样例，可直接 **文件 → 导入流程图工程** 或通过工具栏「案例」菜单载入查看：简单 STM32 电源树、5V 电机+MCU 双支路地网络（含 PWM 控制 + PWM 输入捕获信号）、2400W AC-DC 完善版、PMIC 多路输出、小车完整示例（含 UART 双向信号）、具身智能 48V 多路降压（含 PGND/DGND/GND 地网络与 CAN 双向信号）、全 3.3V 模块统一供电（8 个负载同处 GND，演示 `GND → 负极回流` 的括号分组）。详见 [`sample/README.md`](./sample/README.md)；样例为演示数据，电流/效率/功率等示例数值需按实际器件替换。

## 外部 Agent / MCP 与嘉立创 MCP 桥接（0.10.1）

不新增 MCP/API 模式，不做上下文切换：外部 Agent 通过嘉立创 EDA 自带的 MCP 接入 Power Budget；内置预算助手只在「完全权限」下接入同一个嘉立创 MCP。

### 外部 Agent 调用我们的插件

扩展加载/激活时用 `sys_ExternalApi` 注册 `external.powerBudget.*`；外部 Agent 连接嘉立创 MCP（`lceda-pro --mcp stdio` 或 `lceda-pro --mcp http --port 3030 --token ...`）后，通过 `lceda-pro.call` → `path:"invoke"` → `code` 调用：

下面是对应的 CLI 调用；将 `<session-id>` 替换为 `lceda-pro session list` 返回的会话 ID。`--code` 中的代码由 CLI 包装为异步函数体，`return` 返回调用结果：

```bash
lceda-pro invoke --session '<session-id>' --code "
const skills = await external.powerBudget.listSkills();
const skill = await external.powerBudget.getSkill({ id: 'power-tree-drawing' });
const flow = await external.powerBudget.getFlow();
return { skills, skill, flow };
"
```

- **读取 Skills**：`listSkills()` / `getSkill({id})`；内置 `power-tree-drawing`（绘制电源树与 `powerbudget-flow` 协议）、`schematicRead`、`schematicGenerate`、`schematicModify`、`power-budget-mcp`（调用指南）以及已确认且检测有效的自定义 Skills。完整指南见 [`Skill/power-budget-mcp/SKILL.md`](./Skill/power-budget-mcp/SKILL.md)。
- **操作能力**：`status`、`getFlow`、`applyFlow`、`generate`、`readSchematicSnapshot`、`applySchematicOperations`、`searchDevices`、`captureSelection`。
- **请内置助手问答**：`askAssistant({question, context?, includeCurrentContext?})`；需在扩展配置里已填写预算助手 API。它会自动按「完全权限」上下文回答，默认附带当前流程图/原理图快照，返回 `{answer, model, usage?}`；不创建历史会话，也不自动执行回答中的动作块。
- **外部调用自动是完全权限**：不再区分 MCP 模式/API 模式；外部 Agent 通过同一个 `external.powerBudget.*` 接口访问流程图、原理图和助手问答。`external.powerBudget.*` **不经过**内置确认卡，外部 Agent 应在写入前向用户确认，并在写入后读回验证。
- **PCB**：不属于 `powerBudget.*` 的接口范围，请直接用嘉立创 MCP 原生能力（`lceda-pro.help/discover/call` → `invoke`）操作 PCB；嘉立创 MCP 的用户确认与安全要求仍适用。
- **API 路径提醒**：当前嘉立创 CLI 4.1.128 的 `invoke` 使用异步 JS 代码片段（`--code`/`--code-file`），旧的 `lceda-pro invoke --fn powerBudget...` 直调会报 `INVALID_ARGS: code must be a non-empty string`；请改用 `external.powerBudget.*`（可由 MCP `invoke` 或 `lceda-pro invoke --code "return await external.powerBudget.getFlow();"` 调用）。

### 内置助手的「完全权限」调用嘉立创 MCP

1. 按本页 0.16.0 的连接说明启动官方 MCP HTTP 服务，仅监听本机并设置 Token 与准确的 CORS 来源。
2. 在预算助手配置中选择「CLI 优先」或「仅 CLI」，填写地址和 Token 后检测并保存。
3. 只有「完全权限」上下文会加载 `lceda-pro.help / discover / call` 工具；「分析绘制电源树」不会出现这些工具。
4. 读类命令（`help`、`discover`、`doc.*`、`session.list`、`functions`、`mode.query`、`doctor`、`format.validate`）可直接执行；其余写入/控制命令会由宿主弹出 EDA 确认框，取消后不会执行并会告知模型不要重试。
5. 服务端支持自动补全唯一 EDA session；多会话时需由调用方在 `lceda-pro.call` 的 `input.session` 指定。
6. 当 MCP 桥接已启用时，Skill 兼容性检测也会把嘉立创 MCP / 原生 PCB 能力列为完全权限可用能力；MCP 开关变化会把已有检测结果置回「待复检」。

## Skill 兼容性检测与适配（0.10.0）

导入自己的 Skill 后，不再直接注入提示词；点击启用前先做 Agent 兼容性检测，避免外部 Agent 写的 CLI/脚本/PCB 步骤被预算助手误当成可执行。

- **状态**：`待复检` → 检测后为 `兼容` / `部分兼容` / `不兼容`。导入后默认「待复检 + 未启用」，待复检状态没有「确认Skill」按钮，也不能启用。
- **运行检测**：预算助手把 Skill 原文与当前 Agent 能力（可用工具、动作协议、当前能力开关，以及不可用的 CLI/脚本/文件/附件/PCB）一起分析，输出**方案总结**与**冲突/隐患列表**。检测不是试运行，不会执行 Skill；结果会记录检测时间、能力快照和正文哈希。
- **检测后的三个操作**：`帮我修改（手输要求）`、`重新上传`、`确认Skill`。
  - **兼容**：在确认框内查看总结后点「确认启用」，显示「已启用」。
  - **部分兼容**：`确认Skill` 会列出小隐患，可选择「让 Agent 修改」或「忽略并确认」；忽略后仍显示「部分兼容」并启用。
  - **不兼容**：`确认Skill` 会给出警告，可选择「让 Agent 修改」或「仍然强行确认」；强行确认后按「部分兼容」显示并启用，相关步骤可能仍需人工完成。
  - **帮我修改（手输要求）**：可输入修改要求，也可留空让预算助手按检测问题适配。适配时若缺少关键信息，预算助手会先提问，用户回答后继续；修改完成会自动重新检测并回到未确认状态，仍由用户选择是否确认启用。
  - **重新上传**：弹窗会先列出当前检测指出的冲突/需修改部分；上传新文件会覆盖当前 Skill、清空旧检测与适配版本，并自动重新运行检测。
- **原文与差异**：适配不会丢弃导入原文；保留 `originalContent`，可「查看差异」；「恢复原文」会回到待复检。适配/确认不会跳过检测。
- **自动失效**：修改能力开关，或 Skill 正文变化后，旧检测结果立即回到「待复检」并停用；只有已确认、状态为兼容/部分兼容、能力快照和内容哈希均匹配的 Skill 才注入「完全权限」上下文。
- **数据与边界**：检测与适配通过已配置的 Chat Completions API 完成，会把 Skill 原文发送给该 API；不附带聊天历史、不启用工具、不读取附件、不运行外部 CLI 或写入 PCB。旧版本导入的自定义 Skill 升级后统一变为「待复检 + 未启用」。
- **停用**：已启用的 Skill 可「停用」；检测状态保留，再次启用仍需点「确认Skill」。

## 能力分层与内置 Skills（0.9.0）

- **核心能力（始终启用，不可关闭）**：电源树建模、分析、计算与校验；结构化提问；基础安全规则、确认卡、权限检查、读回校验；流程图的连线、减枝增枝。
- **可关闭能力**：元件库搜索；联网搜索与网页读取；读取原理图的 AI 工作流；从电源树放置器件/生成原理图；修改原理图。关闭后同时在提示词与宿主执行端生效：不提供对应工具/动作 skill、不执行被禁用动作块；关闭读取时还会从上下文中移除原理图快照。修改原理图依赖读取原理图。
- **内置 Skills 文件**：`Skill/schematic-read/SKILL.md`、`Skill/schematic-generate/SKILL.md`、`Skill/schematic-modify/SKILL.md`，构建时内嵌并随扩展包分发；配置中可逐项启用/停用，仍由用户确认卡与 Source API 写入。
- **自定义 Skills**：0.9.0 将上限调整为 10 个（合计 80000 字符不变）；0.10.0 起改为兼容性检测后的确认启用流程（见上），不再直接以复选框启用。
- 这是方案 A 的准备步骤：先把核心、可关闭能力和外部 Skill 的边界分清。外部 Skill/CLI 仍由外部 Agent 独立运行；本扩展当前不执行 Skill 附件脚本或 CLI。

## 图框自适应放置、搜索工具与自定义 Skill（0.8.0）

- **按图框放置原理图**：生成时读取当前图页 `dmt_Schematic.getCurrentSchematicPageInfo().titleBlockData.Width/Height`（缺失时用 `sch_Primitive.getPrimitivesBBox` 读取图纸图元包围盒，再缺省按 A4）。EDA 原理图坐标为 10mil 单位、Y 向上；节点包围盒映射进扣除边距与标题栏后的 `usable` 安全区，器件锚点再按 `LIB_Symbol.getGeometry` 本体中心偏移校正。修复固定大坐标与上下颠倒问题；从原理图同步按同一映射反算。
- **快照 page**：`schematic.snapshot.page` 新增 `minX/minY/maxX/maxY/width/height`、`usable`、`source`、`showTitleBlock`、`coordinateSystem: "y-up"`。完全权限提示词要求先读取 page.usable 与已有坐标，再执行 addComponent / addWire / addNetFlag，不能把器件放到图框外或标题栏上。
- **LDO 压差规则**：仅 `Vin − Vout ≤ 2V` 时辅助电源优先 LDO；`>2V` 必须选 DC-DC buck 或其他开关拓扑（例如 7.4V→3.3V 压差 4.1V，应选 3.3V Buck）。提案校验会对标成 LDO 且压差 >2V 的节点显示建模警告，不强行阻止应用。
- **搜索工具**：模型可输出 `powerbudget-tool-call` 块，调用 `searchDevices`（`LIB_Device.search`）、`webSearch`（通过 `eda.sys_ClientUrl.request` 读取搜索 RSS）和 `webFetch`（读取公网网页正文）。宿主执行工具后把结果作为内部消息回传，模型继续回答；0.10.7 起可在配置中分别设置元件库搜索轮数与联网搜索轮数（0.11.0 起默认各 15 轮，留空不设上限；1.3.3 起元件库搜索仍默认 15 轮、联网搜索默认 25 轮），同一轮多个同类调用只算 1 轮，每轮最多 4 次；MCP 等其他工具仍为 3 轮 / 6 次。提示词要求搜索真实 `libraryUuid` 后再绑定或新增器件，联网资料要引用 URL 并当作不可信外部数据。
- **配置中的自定义 Skills**：配置弹窗提供「导入 SKILL.md…」，支持 `.md/.markdown/.txt`（最多 10 个、合计 80000 字符，`name/description` 从 frontmatter 解析）。导入后保存在 `powerBudget.aiSkills`，0.10.0 起需先检测并「确认Skill」才注入；支持多选、重新导入覆盖同名来源、重置检测/适配，移除。当前只导入文本规则，不执行 Skill 附件脚本/CLI，也不直接生成或修改 PCB。
- 详细协议见 [`docs/power-tree-modeling.md`](./docs/power-tree-modeling.md) 与 [`docs/agent.md`](./docs/agent.md)。

## 案例菜单（0.6.1）

工具栏 **PDF 右侧新增「案例」下拉菜单**，直接列出随扩展打包的内置示例（中文命名）：

- 点击任一案例会在**新标签**中打开一份未保存副本，不会覆盖当前正在编辑的流程图；原标签保持不变。
- 案例文档的 `filePath` 为空、未绑定当前工程；按 **Ctrl+S** 时走「另存为」对话框，让你选择电脑上的其他保存路径，**不会写入或引导保存到扩展的 `sample/` 目录**。保存后后续 Ctrl+S 写入你选择的路径，可用「另存为」再改位置。
- 案例由宿主桥 `getFlowSamples` 从打包数据提供，不依赖 EDA 对扩展目录的写入权限；也可继续用 **文件 → 导入流程图工程** 导入 `sample/` 中的源文件。
- 0.6.1 同时将示例文件改为中文文件名，并新增具身智能 48V 多级 DC-DC 样例、补齐电机驱动信号的 PWM 控制与 PWM 输入捕获。
- 0.6.2 起，**文件 → 导入流程图工程** 也导入到独立标签槽位：当前画布与其工程联动保持不变；导入的标签属于未保存副本，Ctrl+S 会用另存为对话框让你选择位置（仅当当前只有一个空白初始标签时复用该空白标签）。

## 板子级绑定与失效提示（0.5.15）

- 一张流程图只绑定一个工程内的一个板子（Board）；同一板子下的任意原理图/图页都可以作为节点电路绑定的目标，不能跨板子绑定或跳转。
- 顶部 **联动/断联** 按钮按当前激活的板子判断：流程图绑定到当前板子且已联动时显示「断联」；切换到其他板子后显示「联动」。点击「联动」若流程图已绑定其他板子，会提示「该流程图绑定了其他板子，是否解绑？」，确认后清除所有节点的电路绑定（节点电路指示灯消失）并绑定到当前板子。
- 绑定电路、预览绑定区域、定位与双击跳转都只解析当前流程图绑定的板子范围。原图页 UUID 失效时不会按相同名称跳到其他板子；旧版只有「原理图名 + 图页名」的节点记录也只在绑定的板子内解析。
- 打开流程图、切换板子、窗口重新获得焦点等会自动校验节点电路绑定：部分元件缺失时，节点会自动使用现有状态点标记为「不通过」（红色），不再单独绘制小圆点；定位时提示「该节点发生变化，请确认！」。此时可右键手动标记为「待检测」或「通过」，系统会记录已确认的缺件位号，视为完整，后续校验不再自动报错。全部元件或原图页已消失时也会自动标记为不通过，但会锁定「待检测」「通过」，只能解绑或重新绑定原理图；定位时提示「该节点元件已消失！是否解绑？」，确认后解除该节点的电路绑定。跨板异常同样自动标记为不通过并锁定状态。节点面板会同时显示红字警告，鼠标悬停红点也可看到提示。
- 缺件恢复后，原先由校验自动标为不通过的节点会自动回到「待检测」（黄色）；原本来就已经是「不通过」的节点，恢复后仍保持不通过。如果用户在缺件期间手动改过状态，则保留用户的选择。
- 旧版没有记录板子信息的流程图，会根据现有节点绑定推断所属板子；无法唯一推断或仍混合了多个板子的旧绑定时，点击顶部「联动」会先要求确认解绑旧绑定，再绑定当前板子。

## 连线半格吸附修复（0.5.19）

- **按网格坐标而非轮廓弧长取样**：正极、负极、地网络、变换节点上的连线半格吸附，改为在节点外接矩形边缘取全局 **7.5 px** 半格候选点，再过滤到节点实际轮廓内；圆角/斜边不再按 SVG 轮廓长度绕一圈取样，不会再出现“歪”的吸附位置。处理节点保持原有贴合行为，自定义矩形/圆角 SVG 节点同样生效。
- **适用范围**：连线工具悬停节点时的圆形吸附预览、开始/结束端点、新建连线保存的端点与轴线；吸附结果始终落在 7.5 px 网格上（例如变换节点右侧尖点落在 `(135, 22.5)`，地网络落在虚线直边上，正极/负极落在圆角两侧的直边上）。
- **旧数据**：此前已经保存的连线端点保持原样，不自动回写；重新连线后会按新规则吸附。
- 版本号升至 0.5.19。

## 本地流程图文件与工程绑定（0.3.21）

- 工具栏 `文件` 右侧的 **联动/断联** 按钮：顶部按钮以当前板子为准，联动当前打开的流程图到当前板子；已联动当前板子时显示「断联」，点击断开当前工程联动（流程图会保留已绑定的板子与节点电路绑定，以便之后回到同一板子时继续使用）。
  - 已有本地路径的流程图：直接绑定原路径。
  - 从别处导入的流程图：绑定会自动保存一份工程副本到 `文档\PowerBudget\<工程名>-<工程ID前8位>\<流程图名>.powerbudget.json`，不再弹出选择文件夹。
  - 新建、尚未保存的流程图：弹出「另存为」文件对话框，选择文件名和位置并保存后再绑定。
- **文件 → 保存全部已编辑流程图 / 另存为本地文件…**：通过 `SYS_FileSystem` 写入 JSON，并记住文件绝对路径；另存为只针对当前标签并使用系统保存对话框。**`Ctrl+S`** 与文件菜单保存都会批量保存全部已修改且已有本地路径的流程图；当前标签尚未落盘时先保存其他本地已修改标签，再为当前标签选择位置，其他未落盘的非当前标签静默跳过且不提示“有文件尚未保存到本地”。有未保存修改时，Tab 名称右侧与状态栏名称会显示 `*`，保存成功后消失。
- **文件 → 导出流程图工程 / 导入流程图工程**：导出或从文件选择器导入 JSON 流程图；导入后在新标签页打开（不覆盖当前画布，原标签的工程联动保持不变），可另存到本地并绑定。
- 绑定信息与各流程图绝对路径写入扩展用户配置 `powerBudget.startup`（按工程 UUID 存储）。扩展打开时自动打开当前工程绑定的流程图；文件不存在或不是有效 JSON 时会在日志中提示并跳过。
- 解绑后下次打开本工程不再自动打开这些流程图，也不再自动记录；同时会清除该工程旧的流程图快照缓存，避免旧样例被再次自动载入。再次点击「绑定」恢复。
- Tab 右键可 **重命名流程图**（绑定时同步更新标题）或关闭；新建流程图初始为空白，不再内置 AGV 示例。

## 外部 Agent 通过 external.powerBudget.* 绘制电源树

外部 Agent 只需准备流程图 JSON；通过嘉立创 MCP 的 `invoke` 或 CLI `--code` 调用我们的外部 API，不需要操作画布：

```bash
# 读取当前流程图
lceda-pro invoke --session <id> --code "return await external.powerBudget.getFlow();"

# 写入/覆盖整张电源树（compact 示例；大 JSON 建议经 --code-file 或 MCP invoke 传）
lceda-pro invoke --session <id> --code "return await external.powerBudget.applyFlow({ graph: __CLI__.args.graph, mode: 'merge' });" \
  --args '{"graph":{"nodes":[{"id":"bat","role":"positive","title":"24V 电池","x":60,"y":80,"binding":{"vin":"VBUS_24V"}}],"edges":[]}}'

# 按已保存的流程图生成到当前原理图页
lceda-pro invoke --session <id> --code "return await external.powerBudget.generate({});"
```

`applyFlow` 支持 `mode: "merge"` 与 `removeNodes` 剪枝；完整数据格式与工作流见 [`docs/agent.md`](./docs/agent.md) 与 [`Skill/power-budget-mcp/SKILL.md`](./Skill/power-budget-mcp/SKILL.md)。

> 0.10.1 起推荐外部 Agent 使用嘉立创 MCP：`lceda-pro --mcp stdio` / `--mcp http` → `lceda-pro.call(path:"invoke", input:{session, code})` → `external.powerBudget.*`。当前 4.1.128 的 CLI `invoke` 不再接受不带 `--code` 的旧 `--fn powerBudget...` 示例；如果客户端版本不同，请以本机 `lceda-pro invoke --help` 为准。

## 开发

0.6.0 起内置预算助手增加 **Agent 绘图**（生成/修改当前流程图并需用户确认），同时提供电源树建模规范与 `sample/` 示例。0.6.1 纠正上一版误标的 `6.0.0` 为 `0.6.0`，加入「案例」下拉菜单、电机控制/输入捕获信号、具身智能 48V 多级 DC-DC 样例与中文命名的示例文件。0.6.2 修复导入流程图会覆盖当前画布的问题，改为导入独立标签槽位。0.6.3 增加 Agent 结构化提问卡片（选项 + 手动输入回答）。0.6.4 支持地网络连到负极的回流分组计算，并放开/校验 `ground → negative` 汇总线。0.6.5 增加信号层虚线、多题提问向导、新流程图/本流程图应用目标，并修复 Agent 应用后标题/路径/绑定丢失，支持基于当前图修改参数与增删支路。0.6.6 让 Agent 自动查看 7 个内置参考案例，更新欢迎页建议和输入提示，并移除应用目标下方小字。0.7.0 打开 AI 自动滚到底部，上下文精简为「分析绘制电源树 / 电源分析 / 完全权限」，Agent 可读取原理图快照并经确认后通过 Source API 修改原理图。0.7.1 将 Agent 绘图的地网络容器从强制改为建议，并清理样例 README 中不可用的截图引用。0.7.2 增加信号层方向弱约束与连线规范，补充示例 05 UART 双向和 06 CAN 双向信号。0.7.3 增加 Agent 正交避障布线：连线不再穿过节点，走线按水平/竖直折点绕行前方障碍。0.8.0 增加图框自适应生成、LDO 压差选型规则、Agent 元件库/联网搜索工具循环，以及配置中的自定义 Skill 导入。0.8.1 为开源准备版：README 顶部加入赛事话题标签，并清理文档中的本机路径、本地来源描述与临时工程 UUID；功能与 0.8.0 相同。0.8.2 将预算助手上下文项「电源分析」更名为「仅电源分析」，更明确其只读定位。0.9.0 增加核心/可关闭能力分层与配置开关，内置原理图读取/生成/修改 Skills 写入 `Skill/` 并支持启用/禁用；自定义 Skills 可单独启停，上限调整为 10 个。0.10.0 增加自定义 Skill 兼容性检测与接口适配：导入后待复检且未启用，检测分为兼容/部分兼容/不兼容，支持帮我修改、重新上传与确认Skill；仅已确认且检测有效的 Skill 注入完全权限上下文。0.10.1 增加嘉立创 MCP HTTP 客户端桥接与外部 Agent 适配：完全权限下内置助手可调用嘉立创 MCP（help/discover/call）；扩展注册 external.powerBudget.*，外部 Agent 可通过嘉立创 MCP 读取 Skills 并调用流程图/原理图接口及内置助手问答。0.10.2 将嘉立创 MCP 配置默认收起为「启用嘉立创 MCP（可选功能）」勾选项，勾选后才展开说明、HTTP 地址与 MCP Token。0.10.3 修复 AI 对话读取原理图上下文时只看当前打开图页的问题：按当前流程图绑定的板子定位并自动打开对应原理图（多图页时优先节点电路绑定最多的页），再读取快照与选区。0.10.4 修复 Agent 原理图动作在对话过程中切走后写入错误图页的问题：回复生成时记录目标图页，点击「生成到原理图」「重新生成」或「应用修改」时先切回该页，并在宿主写入时携带目标上下文。0.10.5 在节点检查器「关联电路」上方新增「核心器件」「描述」字段，并显示 EDA 元件库绑定状态。0.10.6 在「核心器件」下方新增「供应商编号」输入框，可按 C 编号（如 C2891839）查找并绑定嘉立创真实器件。0.10.7 在预算助手配置新增「搜索轮数」：元件库搜索、联网搜索可分别设轮数上限或留空不设上限。0.11.0 将默认搜索轮数调整为 15 轮，新增「单次对话时限」（默认 30 分钟、留空不设上限，与搜索轮数的留空方式一致）；AI 回复改为流式生成，显示用时与可折叠的思考过程（模型 reasoning_content 与执行/工具步骤），新增暂停按钮；暂停或到时限时保留部分回答与思考过程，并将这些元数据随历史保存、不发送给模型。0.11.1 支持一个节点多个核心器件（`;` 分隔，按 Enter 查询嘉立创库并回填核心器件/供应商编号确认）；底部原「已接入 EDA · 流程图快照自动保存」改为状态圆点 +「导入到原理图」按钮：有核心器件待生成时为黄色、全部生成后为绿色，点击按供应商编号/型号将待导入核心器件放置到当前原理图（支持幂等导入并记录 `coreImports`）；Agent 可按节点搜索选型并填写核心器件、描述与供应商编号。0.11.2 修复导入时旧 `binding.primitiveId` 失效导致把新核心器件误判为已生成、只导入 1 个的问题：现在只信任 `coreImports` 的显式记录；导入时枚举实际原理图器件核对，真实存在的旧生成器件回填 `coreImports` 不重复，失效的旧标记忽略并重新导入；更换器件时清理遗留 `primitiveId`。0.11.3 移除底部状态圆点与「导入到原理图」按钮，恢复「已接入 EDA · 流程图快照自动保存」页脚，并删除相关 UI 监听/样式；多核心器件查询、Agent 选型与底层导入接口保留。0.11.4 点击 Agent 「应用修改」生成器件后，自动把新器件绑定到对应流程图节点（designator、primitiveId、电路关联、PowerBudgetNodeId 回读属性），并把节点状态设为待检测（黄色圆点）；支持显式 `nodeId` 以及按 binding/core 型号/libraryUuid/供应商编号回退匹配。0.12.0 增加电源树电气语义、节点任务书、核心器件候选卡和分模块补绘。0.12.1 支持画布已满时在图框外寻找避让区域，并把核心选型卡改为逐槽重选、自定义检索和「电源树 / 电源树和原理图 / 重新选型」三种应用。0.13.0 合并节点布局模板、正交布线与真实网表/DRC 检查报告。0.14.0 增加数据手册面板（导入/原页预览/搜索/单页读图/授权开关）与只读手册子智能体，主 Agent 可引用逐字校验过的资料出处。构建成功后，扩展包位于 `build/dist/power-budget_v0.15.8.eext`。

本机 Node.js 位于 WSL（v20.20.2，满足 SDK 要求的 ≥ 20.17.0）：

```bash
cd /path/to/power-budget   # 替换为你的仓库路径
npm install
npm run build
node scripts/smoke-test.mjs   # 用 mock eda 验证打包产物的导出与生成链路
npx esbuild scripts/ai-selftest.ts --bundle --platform=node --format=esm --loader:.md=text --outfile=/tmp/ai-selftest.mjs && node /tmp/ai-selftest.mjs
npx esbuild scripts/placement-selftest.ts --bundle --platform=node --format=esm --outfile=/tmp/placement-selftest.mjs && node /tmp/placement-selftest.mjs
```

`scripts/` 与 `references/` 只用于开发验证，已从扩展包中排除。`font/` 中的字体文件也只保留在仓库中用于开发和测试，已通过 `.edaignore` 从扩展包中排除；界面和 PDF 导出均使用系统字体。

## 导入嘉立创 EDA 专业版

在嘉立创 EDA 专业版中选择 **高级 → 扩展管理器 → 导入**，然后选择构建生成的 `.eext` 文件。

## Agent / CLI 调用

扩展在加载时注册 `external.powerBudget.*`；外部 Agent 可通过嘉立创 MCP（`lceda-pro --mcp stdio|http` → `lceda-pro.call` → `invoke`）或 CLI `--code` 调用：

```bash
lceda-pro invoke --session <id> --code "return await external.powerBudget.status();"
lceda-pro invoke --session <id> --code "return await external.powerBudget.getFlow();"
lceda-pro invoke --session <id> --code "return await external.powerBudget.searchDevices({keyword:'AMS1117-3.3'});"
lceda-pro invoke --session <id> --code "return await external.powerBudget.listSkills();"
```

`sessionId` 用 `lceda-pro session list` 获取；也可走 MCP 的 `session.list`。当前 4.1.128 的 `invoke` 需要 `--code` 异步函数体，旧的 `--fn powerBudgetStatus` 示例已不再适用。

## 参考实现

`references/` 下按需拉取了官方参考（不参与打包）：

- `easyeda-cli-skill`：CLI 驱动 EDA 的 Agent 技能。
- `easyeda-api-skill`：扩展 API 文档与 WebSocket Bridge。
- `easyeda-enhanced-schematic-skill`：器件放置与网络扇出工作流。
- `easyeda-schematic-review-skill`：原理图审查规则与报告。
- `eext-ai-reuse-block-placement`：AI 复用模块放置（确认卡 + 读图）。
- `using-easyeda-cli-to-design-pcb-with-ai`：CLI/MCP 全流程案例。

## 已知限制

- 器件必须先在元件库检索里绑定，复制粘贴出来的器件不会自动带流程图绑定。
- 网络符号只有落在导线端点才成网，手工拖动符号后需要重新接线。
- 云端工程没有本地落盘屏障，`waitForPersistReady` 返回 `notApplicable`，生成后建议稍等再读网表。
- 扩展 API 的 `dmt_Project.deleteProject` 在团队工程上可能返回 `false`，临时工程需要在工程列表里手动删除。
- 小窗内**不能编辑**原理图：EDA 没有把原理图编辑器嵌入第三方窗口的接口；当前提供的是矩形区域**只读预览**，编辑请用「打开原理图」。
- PDF 内节点跳转是同一 PDF 的内部链接，不能打开或控制 EDA 原理图编辑器；若绑定图元已不存在或无法计算区域，则只跳到对应原理图页而不缩放。部分 PDF 阅读器对 `FitR` 目标的支持可能不同。
- PDF 导出不携带字体，依赖系统中安装的思源黑体、HarmonyOS Sans 或系统默认中文字体，并通过扩展外部交互权限读取字体文件；如果系统中找不到任何可用中文字体，PDF 导出会提示错误（界面仍会按系统字体回退显示）。
- 预算助手需要配置 OpenAI 兼容 API；目标 API 必须允许跨域（CORS），且扩展需开启外部交互权限。API Key 保存在扩展用户配置中，请妥善保管。当前版本可在「完全权限」上下文中经用户确认后修改当前原理图；可导入自定义 Skills 文本规则（导入后需先检测并确认）；通过嘉立创 MCP 桥接可调用原生 EDA / PCB 能力，但写入仍需确认，且不能运行 Skill 附件脚本。检测、适配和外部 `askAssistant` 会把 Skill/问题发给配置的 API；MCP HTTP 地址/Token 可在配置中填写。
- 当前 4.1.128 未公开原理图选区变化事件；节点「绑定」使用官方选区读取接口短时轮询，不依赖原理图右键菜单或模拟鼠标。
- 双击跳转会把浮窗收缩成紧凑栏（380×44）；工具栏「收起」也是同一效果。原生最小化按钮已关闭（无法改成紧凑栏样式），点紧凑栏的 **展开** 恢复原尺寸。紧凑栏「展开」左侧有 **绑定** 按钮（12px，深色底、浅色文字、琥珀黄边框）：先选中原理图区域再点它，会立即展开并进入选节点绑定；未选中时不变化。进入绑定模式后窗口底部显示「点击节点绑定原理图，点击取消退出绑定」，断联按钮旁显示红粉色 **取消** 按钮；点击取消会立即收起窗口且不绑定任何节点。
- EDA 4.1.128 只处理顶部菜单的 `menuItems` 子项，一级菜单上的 `registerFn` 不会执行；因此「电源预算」仍需点击子项「启动电源预算」。
- 本地文件读写依赖客户端 `SYS_FileSystem` 与扩展外部交互权限；浏览器环境或权限未开启时无法保存本地路径。写入路径受客户端白名单约束时会退回让你选择目录。
- 窗口位置、本地流程图绑定等配置存在扩展用户配置 JSON（`powerBudget.windowLayout`、`powerBudget.startup`）中，不是扩展包内的 `extension.json`。

## 许可证

Apache-2.0
