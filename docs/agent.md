# Agent 协作：电源树流程图与原理图

## 1.3.4 空图页/缺件绑定的重新选型与重建

- **空图页重建**：`prepare()` 以 `page.byId.size === 0` 判断目标页已无任何器件。若节点的旧 `binding.circuit` 指向当前工程/图页（或没有明确其他页信息），通过 `clearEmptyPageBinding()` 清除 `primitiveId`、`designator`、`circuit`、`libraryUuid`、`symbolUuid`、`symbolLibraryUuid` 与 `coreImports` 后按本次方案创建；保留 `gndNet`、`pairedNegativeId`、`vin/vout` 与 `coreSelections` 等流程/选型数据。用于修复“用户删除器件后重新选型/联合放置报 core 不在目标图页，不能重复创建”。
- **单节点缺件**：页面有其他器件时，`preparePart()` 只复用 `page.byId` 中仍存在的 `binding.primitiveId`、`coreImports` 与 `selectedDevices`；失效旧引用被忽略并按方案重建，仍存在的图元继续严格核对身份/归属。明确指向其他工程/图页的旧 `circuit` 仍由“绑定在别的工程或图页”守卫拒绝。
- **测试**：`node-circuit-selftest.ts` 覆盖空页同型号重建、空页换型重建、已有其他器件时单节点旧引用重新放置及显式跨页绑定保护；真实 EDA 空页重建与非空页失效引用放置均通过。

## 1.3.3 单端信号网络端口、共轨地网名、netPorts 回滚与 25 轮/25 条默认值

- **单端信号改用贴脚输入网络端口**：`node-circuit.ts` 的 `inspectPage()` 收集 `netport` / `netflag` 图元及全部图元 ID；方案含单端信号网络（将绘制网络端口）时，`prepare()` 以 `{ netports: true }` 调用 `circuitLayout()` 预留标签空间，并检查 `sch_PrimitiveComponent.createNetPort`。`draw()` 对非 existing、非电源/地/回流且本模块内只有一个端点的网络，先画短引线，再在端点调用 `createNetPort('IN', name, x, y, rotation, false)`；旋转按 EDA 4.1.140 实测包围盒校准为左 0 / 右 180 / 上 90 / 下 270，校验返回的图元 ID 与实际名称；其余信号/局部网继续走导线布线。跨模块/对外信号仍使用 `kind:"signal"`，模块内部晶振/负载电容、反馈/复位 RC、去耦使用 `kind:"local"`，不要把局部网标成 `signal`。显式 `signal` 中带 `DETECT/SENSE/DEBUG/PWM` 等限定词的名称不会被 `GND_`/`_VDD` 子串误判成电源/地符号；`VIN_PROT`/`PGND`/`AGND`/`BAT_NEG` 等旧方案兼容仍按名称识别。
- **电源/地共轨与地网名**：`groupFlagTraces()` 将同网络、同侧、同类型的电源/地引脚分组：主芯片按器件+侧，外围件按邻近关系（同组间距 ≤150）；单引脚保持独立短引线，多引脚组由 `drawFlagCluster()` 共轨：左右侧电源轨接向上方、地轨接向下方；顶/底边引脚先竖直引出到独立 y 车道再横轨，并按出线方向翻转电源/地符号。同侧多组共轨在距引脚 15/20/25/30 的车道中选用不与既有导线、符号锚点重叠或 T 接的车道；无安全车道时退化为逐引脚短引线。`placeFlag()` 对非 Power 符号额外调用 `sch_SourcePrimitiveText.add` 写完整地网名；`netFlagTypeFor()` 将 `AGND` 归为 `AnalogGround`、`PGND` 归为 `ProtectGround`，`DGND`/`GND` 归为 `Ground`。`circuitLayout()` 的 `preferredSize()` 会计入同槽多颗滤波/去耦件、顶底端口纵向标签及最长网络名的排布尺寸，避免多模块排版时溢出图框。
- **外围滤波/晶振要求**：`AI_AGENT_DRAWING_PROMPT` 与 `Skill/schematic-modify/SKILL.md` 要求 LDO 给出输入/输出滤波电容，MCU 给出各电源域去耦电容与外部晶振/负载电容，激光雷达/传感器/连接器模块给出电源入口去耦电容；启用网络端口版面（方案含单端信号网络）时，`circuitLayout(..., { netports: true })` 为 MCU 将去耦/复位/调试件排在下方、晶振排在右侧。上述器件是 Agent 方案必须列出的真实器件，程序只负责布局和接线，不会补造缺失器件、参数或引脚；是否齐全仍由方案审查与人工复核保证。
- **旧模块兼容与幂等**：`FlowCircuitBinding.wiringStyle` 可为 `'netports'`。`prepare()` 以 `legacyWiring = Boolean(old?.moduleComplete && old.wiringStyle !== 'netports')` 判断：已完成的旧模块继续逐引脚短引线 + 独立网络符号（不共轨、不画网络端口、不写地网名文字）；未完成旧模块与新模块使用新样式，画出电源/地符号或网络端口时记录 `wiringStyle: 'netports'`。新样式完整模块在同器件、同 role/位号/图元、同 `expectedNets`、原图元仍在且非预览的 `circuit` 阶段重跑时直接复用 `old`，不重复放置器件、端口、导线或地标签。网络顺序变化、旧绑定缺少 `expectedNets` 或方案新增引脚等未命中短路的非短路重跑，会延续仍存在的旧图元引用与 `wiringStyle`，避免绑定丢失端口/地符号/地网文字。`registerWire()` 校验新增导线实际网络，发现被并入其它网络立即报错；`applyNodeCircuits()` 在落盘与画布一致性屏障后回读存活导线，清理 Source 合并线组后消失的旧 stub/trunk ID。
- **恢复点新增网络端口**：`types.ts` 新增 `SchematicSnapshotNetPort`，`SchematicSnapshot` 增加 `netPorts` / `netPortCount`；恢复点 ID 基线与删除/残留计数增加 `netPorts`。`restoreSchematicRestorePoint` 按 `netFlag → wire → text → rectangle → netPort → component` 删除新增图元：网络端口优先 `sch_PrimitiveComponent.delete(id)`，失败则回退 `sch_SourcePrimitiveComponent.remove({...identity, primitiveId, withWires:false})`；删除失败告警与残留回读覆盖网络端口。旧版恢复点缺少 `netPorts` 时以当前端口清单为基线保留既有端口；旧 EDA 缺少 netport 读取能力时按空清单继续；快照网络名为空时回退 `getState_Name`。1.3.2 的跨 EDA 工程不自动切换、写入后 DRC/电气问题只报告不回滚边界保持不变。
- **搜索与历史默认值**：`AI_DEFAULT_DEVICE_SEARCH_ROUNDS = 15`、`AI_DEFAULT_WEB_SEARCH_ROUNDS = 25`（`webSearch` / `webFetch` 等联网检索共用）；`AI_HISTORY_MAX_CONVERSATIONS = 25`；前端 `AI_CONVERSATION_LIMIT = 25`、`AI_REQUEST_MESSAGE_LIMIT = 25`，每次发送最近 25 条消息，每条对话仍最多保存 100 条消息。已显式保存的搜索轮数保持原值；配置提示、历史提示与新建对话上限随常量同步。
- **测试**：`node-circuit-selftest.ts` 覆盖 MCU 单端信号 IN 端口四向旋转、电源/地共轨与轨道分离、顶/底边交错电源地共轨、⏚ 地网名、PGND/AGND 符号与标签、同方案重跑不重复放置、网络重排保留绑定及增量新增网络的轨道避让；`circuit-layout-selftest.ts` 覆盖网络端口横向留白、MCU 外围布局、同槽多件及顶底端口标签尺寸；`schematic-restore-selftest.ts` 覆盖 `netPorts` 基线、六类图元删除顺序、残留恢复与旧版恢复点兼容；`ai-selftest.ts` 覆盖默认 15/25 轮与 25 条历史上限；`node-design-ui-test.py` 覆盖默认轮数配置与恢复点 `netPorts` 字段；`smoke-test.mjs` 覆盖消息窗口、新样式与 netPorts 回滚静态检查。

## 1.3.2 冻结请求流程与目标页、写入前快照与失败自动恢复

- **请求冻结与切回目标页**：请求开始时记录 `generation.owner`、`generation.requestGraph`；自动任务校验不再因流程图 `flowKey`、选区 `focusIds`、活动流程图标签、当前原理图页/工程或板子绑定变化而失败，只保留任务暂停/生成上下文/能力检查。`pbAiEnsureTargetPageForAuto()` 在同工程内切回请求时图页；跨 EDA 工程不自动 `openProject`，需切回原工程。等待期间对流程图的改动保留，缺失节点仅告警。
- **写入前快照事务**：`pbApplyModuleCardTransactional` 在预画框/补绘前调用 `captureSchematicRestorePoint`（完整 `SchematicSnapshot` + 器件/导线/网络符号/矩形/文本 ID 基线）。异常、不完整模块或部分预画框失败时先调用 `restoreSchematicRestorePoint` 删除本次新增图元，再由 `pbAiRestoreFlowBindings` 恢复受影响节点 `dataset`、`doc.boardBinding` 与按钮状态并保存，随后自动重试一次；恢复失败不重试。既有图元不改写，DRC/电气问题仍生成后报告。
- **桥接与引擎**：`restoreSchematicRestorePoint` 按 `netFlag → wire → text → rectangle → component` 顺序删除，等待持久化/画布一致后回读；返回删除/残留/缺失基线告警。`host.ts` 增加原生桥接但**不加入 `editorTasks`**，避免 CLI 写入锁阻断回滚。恢复点仅覆盖新增图元回滚；既有图元的删除/改名恢复仍由各自流程负责。
- **测试**：`schematic-restore-selftest.ts`；UI 回归覆盖等待期间改流程与切页、部分写入自动重试、预画框部分失败绑定回滚；`smoke-test.mjs` 增加 1.3.2 静态检查。

## 1.3.1 节点半格拖动、配置关闭保存询问、DSML 工具兼容与自动绘制软限制

- **节点半格移动**：`iframe/editor.js` 新增 `NODE_DRAG_GRID_STEP = 7.5`；`clampNodePosition(..., step = 15)` 支持步长，单节点拖动传 7.5；`pbClampGroupDelta()` 对 `dx/dy` 使用 7.5，多选整体同偏移移动。创建/放置预览与地网络边缘缩放仍为 15 整格，连线/折点仍为 7.5。
- **配置未保存询问**：新增 `#ai-config-unsaved-modal`（保存并关闭 / 不保存 / 取消）。`pbOpenAiConfigModal()` 记录 `pbAiConfigBaseline = pbAiConfigDraftSnapshot()`；`pbRequestCloseAiConfigModal()` 统一接管 ×、取消、ESC、关闭 AI 面板：脏表单才询问，`pbHandleAiConfigSave()` 返回 `Promise<boolean>`，保存失败留在配置页；取消/ESC 保留草稿，不保存直接关闭。并发关闭等待前一次请求结束再重新判断，避免取消后再次点击被吞。
- **DSML 工具调用兼容**：`src/flow/ai-tools.ts` 的 `extractAiToolCalls()` 在 fenced `powerbudget-tool-call` 之外，解析 `<｜｜DSML｜｜ calls>` / `invoke` / `parameter` 标记（JSON 与参数两种写法），将 DSML 包装的流程图/原理图动作/提问转成对应的 `powerbudget-*` 围栏块并从可见文本移除；解析失败走原有格式重试。`AI_TOOL_CALL_RULES` 同时明确只允许围栏协议，禁止 DSML/XML/`<tool_call>`。修复模型输出 DSML 时工具未执行、界面提示“未取得可执行动作，未写入原理图”的问题。
- **自动绘制软限制**：`traces()` 按 `[35,20,10,5]` 自适应引出线：优先框内无碰撞，否则最短无碰撞（允许越出模块框/图页），全部被挡仍用 5 单位线继续；`side` 缺失按本体方位推断。`layout()` 自动处理已删除/放不下的模块框并兜底给框；`draw()` 不再因引脚略超预期外框而中止；`inspectPage()` 允许默认 A4 图框；`routeCircuit()` 允许越界短线并保留具名短线回退。电气身份、真实引脚、手工/异网接线、实际网名等硬安全校验保留；越界/重叠由 `drawingReview` 与复检报告。

## 1.3.0 默认无框自动原理图、标题栏安全区与电源/地符号

- **默认无框绘制**：`ai-module-card` 原理图卡片主按钮「应用修改」直接走 `applyNodeCircuits` 无框自动定位，不再调用 `previewNodeCircuits` 或要求点「继续生成」；新增「手动画框」按钮（`manualFrame: mode === 'frame'`）保留预画框 fallback，取消时恢复按钮与输入控件。`autoTask` 无点击路径不变。
- **紧凑模块框与安全区**：`node-circuit.ts` 新增 `compactFrameBase` / `frameSizeCandidates`（最小 220×140，去掉固定 520×340，按器件包络逐级放大；`circuitPadding` 30、槽位余量 80）；`engine.ts` 的 `readSchematicPageGeometry()` 新增 `safe` 与右下 `titleBlock` 禁布区（A4 → X∈[35,1140]、Y∈[37,785]，标题栏 Y≤230），`insideSafe()` 用于框定位/预览/溢出扩展/旧框复用；`cores` 阶段只保留可扩展虚拟预留，补绘时重算紧凑框（不沿用虚拟框，已画出的框继续复用）。
- **网络符号**：`netFlagTypeFor()` 按 kind、绑定端口与网名识别 `Power` / `Ground` / `AnalogGround` / `ProtectGround`；`draw()` 对电源/地/回流引脚先画短导线再调用 `addNetFlag` 绘制 T / ⏚ 符号，不再只靠文字网名；已有导线继续复用。
- **CLI 路由**：宿主 `editorTasks` 中的 `applyNodeCircuits` / `previewNodeCircuits` / `discardNodeCircuitFrames` 等统一经 `executeEda(..., remote)`，配置 CLI 后优先走官方 CLI，按模式回退原生。

## 1.2.9 AI 原理图流程审查与默认并发 3

本地模型并发默认值由 2 调整为 3：`src/flow/ai-request-queue.ts` 的 `DEFAULT_CONCURRENCY=3`，`iframe/editor.js` 的初始/回退 `modelConcurrency` 与 `iframe/index.html` 的「本地模型并发（1–8，默认 3）」同步；用户保存的配置不变，1–8 仍可设。AI 原理图/PCB 流程与三 Agent 分工审查见 [`docs/ai-schematic-workflow-review.md`](./ai-schematic-workflow-review.md)：当前只有手册资料员与引脚假设两个辅助子智能体，主 Agent 负责选型/原理图方案；`autoTask=circuit` 已可在直接提交且完全权限时跳过预画框与点击，由宿主自动定区、写入并核对引脚/网表/DRC。

## 1.2.8 首次默认暗色与变换节点文字布局

首次无保存主题时默认暗色：`pbSettings()` 默认 `theme: 'dark'`，`iframe/index.html` 初始 `data-theme="dark"`，首屏内联脚本仅当已保存设置显式 `theme === 'light'` 时用浅色，否则暗色；已有浅色偏好保留。变换节点由 `pbConvertTextLayout(node, definition)` 计算文字布局：未绑定原理图时标题/副标题居中（x=width/2，标题区 `[9, width-9]`）；绑定后右侧有 `.status-badge`，标题/副标题左移（x=(width-21)/2，标题区 `[9, width-30]`）。`pbApplyNodeTitle` 应用布局并按区宽重新适配标题；`pbApplyNodeDescription`、`pbApplyGraph` 新建 `.node-meta` 使用同一 x；`pbSyncStatusBadge` 在绑定变化时对 convert 节点重跑 `pbApplyNodeTitle`，因此绑定/解绑后自动切换居中/左移。非变换节点布局不变。

## 1.2.7 负载电流流动点击触发与插件介绍文案

悬停负载只做轻微渐隐：非路径节点/连线渐隐到 85%，路径元素用 `is-linkage-keep` 保持原有外观（不金色高亮、不播放动画）；点击选中负载后仅选中路径加 `is-linkage-path` 并触发持续金色高亮与流动动画，鼠标移开不消失，Shift+点击多选负载可同时查看多路流动，点击空白清除。`extension.json` 的 `description` 改为功能清单式介绍；Agent 相关接口、工具与授权范围均不变。

## 1.2.6 负载节点标记与悬停联动高亮

`pbNodeIsLoad(node)` 判定 process 且 `processLoad` 为 true 的负载；`pbSyncLoadMarker` 给负载节点加左上角琥珀黄 `.load-mark` 三角（其他节点无）。悬停负载（`#diagram` `pointermove` + 仅 select 工具）时 `pbLinkageHoverId` 生效：`pbLinkagePathFor` 沿输入边向上回溯正极得到供电路径，用几何包含定位负载所属 ground 容器，并识别直接接在负载节点上通往 ground/negative 的连线，沿电源边找到 negative 回流路径；给路径节点/导线加 `is-linkage-path`、给 diagram 加 `is-linkage-active`。非路径节点/导线过渡到 `opacity:.85`，路径保持高亮，路径导线使用 `pb-linkage-flow` 流动虚线动画（2.4s 一个循环）；深色主题仅加琥珀描边、不覆盖深色填充，浅色主题使用浅色填充高亮；选中的负载保留既有选中样式；Shift 取消选择但鼠标不移开时悬停高亮仍在；`pointerleave` 清除并恢复。`renderInspector` 会刷新联动，`replaceScene`/`pbApplyGraph` 清理临时联动类。

## 1.2.5 最低线宽与 PCB 信息

`FlowPcbInfo.minTraceMil` 默认 6（`DEFAULT_MIN_TRACE_WIDTH_MIL`）；右侧 PCB 信息新增 `#pcb-min-trace-width` 输入与 `#pcb-min-trace-mil` / `#pcb-min-trace-mm` 单位切换（同步全局 `traceWidthUnit`，6mil=0.1524mm）。`calculateTraceWidths` 在公式结果后以 `Math.max(pcbInfo.minTraceMil, width)` 约束 `outerMil`/`innerMil`，前端 `pbRefreshTraceWidths` 再加同口径兜底；故 0.061A/10°C 算出的约 0.25mil 外层与 1.30mil 内层均显示 6.00mil，自定义最低线宽/毫米单位同步生效。线宽卡片文案改为「外层最低线宽 / 内层最低线宽（参考）」。

## 1.2.4 立创规格书页面解析与规格书优先下载

`item.szlcsc.com/datasheet/...` 新页面改为 Next.js。`downloadDatasheet()` 现在从 `__NEXT_DATA__.props.pageProps.webData.datasheetData.fileTypeVOList`（兼容 `webData.fileTypeVOList` / `productRecord.fileTypeVOList`）中选择 `fileType === 'pdf_property'` 的规格书组并取 `detailVOList` 第一份有效 PDF；`certification_data_property`、`industry_information` 等其他 PDF 不自动下载。规格书多份时取第一份；无 `pdf_property` 时依次回退 `pdfFileDetailVO.fileUrl`、`fileList` 中 `annexType === 'productpdf'`、静态 `atta.szlcsc.com/upload/public/pdf/source/...pdf` iframe（不再要求 `id=myPdfIframe`，文件名也不再限定 32 位 hex）。认证资料不会被当作规格书下载。

`readLibraryDatasheetLinks()` 与面板 `preferredLibraryDatasheetUrl()` 优先把 `item.szlcsc.com/datasheet/...` 作为自动下载入口；`www.lcsc.com/product-detail/...` 只作为下载失败时的人工打开地址。

测试：`scripts/datasheet-network-selftest.ts` 覆盖规格书分组优先、多份规格书取第一、认证/行业资料排在前面仍选规格书、只有认证资料拒绝自动下载、无 id iframe、遗留 `productpdf` 兜底与恶意外部/带签名路径拒绝；另用真实 STM32F103CBT6 / X50328MSB2GI 页面 HTML 验证解析结果。

查看全部手册：`listSaved` 为每份资料附加 `projectName`（EDA 工程 friendlyName），卡片头部显示 `器件名 · 编号 · 工程名`，手册标题移到 `.pb-ds-card-file` 小字行。全库卡片提供删除按钮，调用 `deleteSaved` 并带 `document:{projectId,model,supplierId,id}`；`deleteSavedDatasheet()` 验证归属后删除，列表与数量即时更新。

文档查看页：`#pb-ds-doc-scroll` 内连续渲染 `.pb-ds-doc-page`，滚轮直接滚动浏览；`syncDocScroll()` 更新页码并懒加载当前±1 页；Ctrl/Meta+滚轮经 `setDocZoom()`、`docAnchorAt()`、`keepDocAnchor()` 以鼠标为锚点缩放 50%–300%。旧 `#pb-ds-page-img` 单页查看区已移除，上一页/下一页/页码输入保留为快速跳转。`.pb-ds.is-doc-view` 让弹窗按 `100vh - 24px` 固定高度，PDF 滚动区占满剩余区域。

放大后的 PDF 阅读小窗与文档查看页都绑定 `bindRightDragPan()`：缩放 >100% 时鼠标右键按住拖动会按位移平移滚动区（`scrollLeft/scrollTop`），显示抓手光标并阻止右键菜单；≤100% 不启用，保留浏览器默认右键菜单。

## 1.2.3 立创预览页解析失败后的浏览器地址与本地导入

立创预览页若不再含静态 `iframe#myPdfIframe`，`downloadDatasheet` 会报「未在立创预览页找到可验证的公开 PDF 地址」。现在 `showLibraryFallback` 在列表 `#pb-ds-candidates` 与阅读小窗 `#pb-ds-reader-results` 显示候选的浏览器地址（原手册链接 + `https://www.lcsc.com/product-detail/<C号>.html`）、`打开浏览器页面`（`datasheet.openManual`）和 `本地导入 PDF`。点击本地导入会触发隐藏 `#pb-ds-local-file`，由 `importLocalDatasheet`/`importReaderLocalPdf` 用 `extractPdfIndex` 解析并按候选型号/C 编号保存（默认 Agent 可读），再打开或进入阅读小窗。

导入PDF与独立器件：工具栏 `#pb-ds-import-pdf` 选本地 PDF 后显示 `#pb-ds-import-choice`，可导入当前器件或新建命名器件（`#pb-ds-import-target-new` + `#pb-ds-import-new-name`）；新器件持久化于 `powerBudget.standaloneDatasheetDevices`（按工程），不加入流程图，重开面板仍可选。编辑器在 AI 上下文加入 `datasheetDevices`（`pbAiContextBase` 与 `pbAiSchematicContextBundle`），`buildDatasheetDeviceWhitelist` 把它们加入白名单（上限12），默认 `allowAi=true` 的导入 PDF 因此可被当前 Agent 读取。

卡片快捷手势：`.pb-ds-card` 单击后等待 500ms（`state.lastCardPress` + `cardClickTimer`）打开查看页；900ms 内、同位置（≤24px）的第二次单击立即清除计时并调用 `enterReaderMode(meta)` 直接进入 600×425 阅读模式并选中该手册，即使第一次的定时器已经先打开查看页、第二次点击落在查看页上，也由弹窗 `click` 监听补判；`dblclick` 仅作兜底。卡片内按钮/授权勾选不触发手势。

顶部数据手册按钮快捷手势：`#ai-design-datasheets` 第一次单击记录位置并延迟 300ms 打开数据手册弹窗；第二次单击在 900ms 内且距首次不超过 24px 时直接进入 600×425 PDF 阅读模式（若第一次的定时器已先打开弹窗，则由文档级 `click` 监听补判）。`pbDatasheetPanel.open({ enterReader: true })` 会在文档列表载入后直接调用 `enterReaderMode(null, { closeOnExpand: true })`。

双击手势进入 PDF 阅读模式时 `state.reader.closeOnExpand=true`；点击「展开」恢复 1420×920 编辑器窗口后会关闭数据手册弹窗并 `reset()`，直接回到流程图主页面。普通「PDF 阅读模式」按钮进入时不设此标记，展开仍回到原来的数据手册视图。

只读加密 PDF：`iframe/pdf-reader.js` 允许空用户密码、仅所有者密码/只读权限位（如 `/P -28` 的 RC4-40 只读 PDF）；只有真正需要密码的 `PasswordException` 才提示不支持。这类手册可正常导入、读图/提取正文、查看与阅读模式缩放。

## 1.2.2 数据手册面板单一立创库搜索与默认 Agent 读取

数据手册面板移除全局「启用只读资料子智能体」开关（`datasheetAgentEnabled` 固定为 true）、自定义型号/编号输入、本地 PDF、版本、查库、URL 下载和更新入口；列表只留 `#pb-ds-search-query` 输入框与 `#pb-ds-search`「搜索」按钮。列表和阅读小窗都通过 `datasheet.librarySearch` 搜索嘉立创器件库，支持 C 编号（如 C115962）与模糊关键词（如 8Mhz 晶振）。唯一/精确结果自动下载导入，多候选按 `renderLibraryCandidates` 展示；无手册候选或空结果显示「XXX 当前无数据手册」。导入时自动把候选器件加入器件下拉并切换 `state.device`，公共 `downloadLibraryCandidate` 负责下载、20 MiB 限制、正文索引与保存。

## 1.2.1 PDF 阅读模式缩放跟随鼠标与主题背景

`#pb-ds-reader-scroll` 的 Ctrl/Meta+滚轮使用 `readerAnchorAt(clientX,clientY)` 记录页面相对坐标，调整 `--pb-reader-zoom` 后由 `keepReaderAnchor` 校正滚动位置，使鼠标位置下的 PDF 内容保持锚定；普通滚轮仍可翻页。`.pb-ds-reader-page` 背景为 `var(--soft-bg)` 而非纯白，占位器透明；`#pb-ds-reader-search` 图标为 `⌕`。

## 1.2.0 数据手册精简、PDF 阅读模式与工具栏调整

数据手册面板删除手动截取 UI：识别参考电路、自动搜索候选、知识档案、视觉模型配置按钮及正文搜索/读图摘要展示均移除；导入仍保存 Agent 可读的 `pages` 索引与授权。数据手册顶部 `.pb-ds-scope` 的「查看全部手册」右侧放 `#pb-ds-reader-mode`「PDF 阅读模式」（右对齐，`.primary-button` 主题主色；列表页也可直接点击，未打开文档时自动选择当前器件第一份本地手册/当前工程已保存手册，再回退全库第一份）；`.pb-ds-viewer` 单列居中铺满 PDF。文档视图新增「PDF 阅读模式」：宿主 `enterReaderWindow` 将流程窗口设为 600×425 并记住 `reader` 布局；面板 `.pb-ds.is-reading` 下显示 `#pb-ds-reader`，顶栏为当前工程优先且带 `.is-current-project` 绿色 option 的 `#pb-ds-reader-select`、`#pb-ds-reader-search`、`#pb-ds-reader-page-indicator`、`#pb-ds-reader-expand`（`.primary-button` 主题主色）。阅读滚动区 `#pb-ds-reader-scroll` 连续渲染页面并按视口更新页码；Ctrl/Meta+滚轮经 `setReaderZoom` 调整 `--pb-reader-zoom`（0.5–3.0）缩放当前 PDF，普通滚轮保留翻页滚动；展开调用 `restoreWindow`。搜索用 `datasheet.librarySearch`（searchDevices + readLibraryDatasheetLinks）找立创商店手册，匹配后下载、建立正文索引并保存，新手册自动进入下拉并打开。

预算助手底部 `#ai-dashboard` summary 由仪表盘更名为设计审查，移除任务书（`#ai-design-brief`）与数据手册菜单项；#ai-design-datasheets 数据手册按钮移到顶部工具栏 AI 按钮左侧。设计审查菜单仍保留 `#ai-design-review` 与 `#ai-design-range-group`。

## 1.1.18 Ctrl+S 批量保存已编辑流程图

`pbSaveAllDocuments()` 由文件菜单 `#file-save` 和 Ctrl+S 共同调用：先保存 `dirty && filePath` 的全部标签（当前标签若在此列调整到最前），再处理当前没有 `filePath` 的标签——调用无 path 的 `saveFlowFile` 选择位置。未落盘的非当前标签直接跳过，不显示“有文件尚未保存到本地”。`pbSaveAllBusy` 防止并发触发；后台标签保存后会恢复当前标签的视图、图层、选择和撤销/重做历史；`pbSaveDocument(..., { silent: true })` 抑制逐文件成功提示，由 `pbSaveAllDocuments` 汇总提示。

## 1.1.17 设计写入范围并入仪表盘并持久化

**功率面板输入总功率、可用功率与旁路功率**：`pbPowerInputSpecsHtml` 将输入功率行改名为「输入总功率」，其下显示「可用功率」与「旁路功率」。`pbPowerAvailablePower(model,id)` 取输入节点 1 的有效功率范围；`pbPowerOtherBranchPower(model,id)` 对同一直接上游节点（`pbPowerFirstInput`）的其他输出支路逐个计算 `pbPowerRequiredInputPower`（递归包含其下级负载，口径与「下级功率合计」一致的最大需求并计入变换损耗），排除本节点自己所在的支路。可用功率 = 输入总功率 − 旁路合计，最小/最大两端分别扣除并夹到不小于 0；仅当输入总功率至少一端大于 0 时显示，为 0/未填（`--`）时隐藏。旁路功率始终显示（无旁路为 0.00 W）。本节点自己的下游负载不扣减。

预算助手的写入范围不再有独立 `#ai-design-bar` 与 `#ai-design-range-mode` 下拉，也移除了「仅所选节点」模式。`#ai-dashboard` 菜单在分隔线后提供两个 `role="menuitemradio"` 选项：`[data-ai-design-range="auto"]`「跟随选择」与 `[data-ai-design-range="tree"]`「全树选择」；当前范围提示 `#ai-design-scope` 位于输入框底栏、High（`#ai-reasoning-preset-select`）左侧，底栏 `.chat-compose-footer` 左对齐；`.ai-reasoning-select` 改用自定义箭头并固定 68px 宽以完整显示档位名；`.chat-compose-actions` 占满底栏，`#ai-copy-conversation-button { margin-left: auto; }` 使复制会话与发送按钮右对齐。`#ai-design-scope` 固定 72px 宽、左对齐，最多显示 6 个字，超出由 `pbAiShortDesignScopeText` 截为 6 字加省略号（如「滤波电路芯片…」），仅在完全权限且有工程上下文时显示。`pbAiDesignRangeMode` 默认 `auto`；选择结果存入 `powerBudget.editorSettings.designRangeMode`，启动时经 `pbNormalizeDesignRangeMode` 归一（仅 `tree` 保留，其他值回到 `auto`）。`pbDesignFocus()` 在 `tree` 或未选中节点时返回 `null`（全树），其余返回选中节点 ID；`pbSetAiDesignRangeMode` 负责更新、持久化并刷新界面。

## 1.1.16 地网络四边缩放、连线吸附范围与地网络内部折点

地网络容器改为拖动上/下/左/右四条边框缩放，右下角手柄移除；被拖动的边按格栅吸附，最小尺寸 165×90，四角按上/下边处理。缩放热区保持透明，仅通过 `cursor` 显示缩放方向，不做悬停/选中高亮。连线吸附：普通节点在边界 1 格（15px）内吸附，地网络只在边框 1 格内吸附，普通节点优先，容器深处不吸附。连线途中在地网络内部未吸附任何节点的空白处点击会添加折点，与容器外一致。

预算助手欢迎页只显示 `.ai-welcome-logo` 与 `.ai-welcome-tagline`（「板子设计第一步，先画电源树！」），不含问候语、能力说明、推荐问题按钮；已配置状态下 `#chat-input` 移除 placeholder，避免再出现旧输入提示。

## 1.1.15 项目名称返回链接与内部节点吸附优先

PDF 原理图页不再绘制左上角板名按钮：`schematicProjectLinkRect(page)` 返回 `[page.getWidth() - 359.361, 53.64, page.getWidth() - 10.44, 96.84]`，覆盖右下角标题栏的项目名称单元格，经 `addBackToFlowLink` 添加指向流程图首页的 `GoTo` 注释；不同页宽（601.2 / 848.88 等）自动得到不同 x 范围。`PdfExportParams.boardName`、`ResolvedPage.boardName` 和 `drawSchematicBoardButton` 均已移除。

`pbConnectionTargetNode(event, point)` 用于连线目标判定：当地网络容器命中指针时，遍历中心位于容器矩形内的普通节点，比较 `pbRectPointDistance` 与 `pbRectBorderDistance`，更接近内部节点则优先该节点，否则保留地网络；指针移、开始连线和点击完成均使用此函数，避免更接近内部节点时仍吸附地网络。

## 1.1.14 PDF 线型图例与信号虚线

`drawLayerLegend` 在流程图 PDF 右上角绘制 `电源：` + 黑色实线示例、`信号：` + 黑色虚线示例，替代原百分比文字；`layerLabel` 与导出提示/日志中的百分比说明同时移除。`drawEdge` 对 `edge.layer === 'signal'` 使用 `borderDashArray: [8, 5]`、`LineCapStyle.Butt`，电源层保持无虚线、圆头实线；信号层透明度仍为 0.35，电源层为 1，箭头透明度同步。图例线段使用 24pt 实线/虚线示例、`COLORS.legendLine = #000000`，示例线 y = baselineY + size × 0.315，与文字视觉中线对齐；`LAYER_OPACITY` 和固定日间 `COLORS` 不变。

原理图页合并后，`drawSchematicBoardButton` 在每页最左上角（left=0、top=0）用 `page.drawRectangle` 绘制直角 `[ ${boardName} ]` 按钮（`SCHEMATIC_BOARD_BUTTON`：高 24、字号 11、`boardButtonFill = #ffffff`、金色边框），文字基线 = 按钮中心 − 字号 × 0.315，实现水平/垂直居中；并由 `addBackToFlowLink` 添加指向首页的 `GoTo` 注释链接。`PdfExportParams.boardName` 来自 iframe 中 `activeDocument.boardBinding?.boardName`；解析不到时依次回退 `ResolvedPage.boardName`、`page.schematicName` 和「返回流程图」。`ResolvedPage` 现在携带 `ProjectSchematicEntry.boardName`。

地网络容器描边改为实线：画布 `.network-box` 移除 `stroke-dasharray: 6 5`，PDF `drawGroundNode` 移除 `borderDashArray: [6, 5]`；仅信号层 `drawEdge` 保留 `[8, 5]` 虚线。这样导出的地网络金色边框与信号层虚线不再混淆。

## 1.1.13 节点投影移除与构建压缩

画布节点不再使用 SVG `#node-shadow` 滤镜：`iframe/index.html` 的 `<filter>`、`.node-shape` 与 `.connection-anchor-preview circle` 的 `filter` 规则及暗色 `feDropShadow` 覆盖均已删除。`config/esbuild.common.ts` 对宿主 bundle 启用 `minify + keepNames + charset: utf8`；`build/utils.ts` 仅在打包时压缩内联的 `editor.js`、`editor.css`、`datasheet-panel.js`、`skill-package.js`、`design-review.js`，源码文件保持未压缩。`iframe/pdf-reader.js`、`markdown-it.min.js` 已是压缩产物，不再重复处理。另删除仓库内未使用的导出函数（`aiToolCallPromptExamples`、`flowToSchematic`、`preflightNodeCircuits`）和未使用参数/类型。

## 1.1.12 PDF 单页图层叠加与日间外观

`exportFlowchartPdf` 只为流程图生成 1 页（`flowchartPages` 为 1）：`LAYER_OPACITY.power = 1`、`LAYER_OPACITY.signal = 0.35`，`drawEdge` 将透明度同时应用到连线描边与箭头；绘制顺序先信号层、后电源层。节点、地网络、状态灯不受图层透明度影响。`COLORS` 固定为日间浅色色板，不读取 `html[data-theme]` 或编辑器主题，因此暗色模式导出仍为日间外观；页面右上角标注「电源层 100% · 信号层 35%」。节点跳转链接仍覆盖全部已绑定节点。

## 1.1.10 变换节点标题字号自适应

变换节点标题默认 15px（`.node-title`），`pbApplyNodeTitle` 在 `titleBox` 内按实测宽度尝试完整显示；若 15px 下完整标题放不下，添加 `title-compact`（11px）再测一次，仍放不下才按最长可容纳前缀加 `...` 截断。完整标题始终保留在 `data-title`、流程图数据、检查器及导出中；切换浅色/暗色主题后按新字号重新测量，短标题保持 15px。

## 0.15.24 连线配色与点击热区

线色 CSS 变量：`--wire-color`（浅色 `#2f73b8` / 暗色 `#74bdff`）、`--wire-selected`（浅色 `#e0444a` / 暗色 `#ff5f68`）；`.wire` 线宽 2.4，`.wire.selected` 3.4。箭头 marker 与线色共用变量，选中时 `setConnectionMarkers` 改用 `arrow-<layer>-selected`；`pbApplyNodeSelection` / `updateConnectionSelection` 会重算该 marker。`pbFindNearbyWire` 对 `.wire:not(.connection-preview)` 做屏幕像素级邻近命中（阈值 `1.2 + 2/scale`，即可见线宽外左右各 2px），点击与 pointerdown 都使用它，电源/信号层一致。

## 0.15.23 暗色模式

设置弹窗的「画布主题」行是 `#theme-setting` 分段控件（`data-theme-choice="light|dark"`），提示为 `#theme-setting-hint`。主题存于 `localStorage` 的 `powerBudget.editorSettings.theme`（`light|dark`，首次进入默认 `light`，已保存的 `dark` 偏好继续生效）；`pbApplyTheme(theme, persist)` 设置 `html[data-theme="dark"]`、`color-scheme` 并同步控件。`editor.css` 末尾 `html[data-theme="dark"]` 块覆盖画布 SVG、检查器、AI 面板、设置/数据手册/检查/审查/流程管理弹窗与表单；不会改变流程数据、导出格式或 EDA 写入。`<head>` 内联脚本在样式加载前预读主题，避免闪白。

## 0.15.22 AI 预算助手工具栏

`#ai-design-bar` 只保留一行：`#ai-design-range-mode`（跟随选择/仅所选节点/整棵电源树）、`#ai-dashboard`（`<details>` 下拉，菜单项 `#ai-design-brief` 任务书 / `#ai-design-datasheets` 数据手册 / `#ai-design-review` 设计审查）和 `#ai-design-scope`。`#ai-auto-task` 勾选框、`#ai-design-cores`、`#ai-design-circuit` 已删除；自动任务默认启用，`pbAutoTaskIntent` 不再读取复选框，仍只对直接提交且明确要求补绘/改名的 fullAccess 消息生效。`ai-auto-task` 相关旧定位与“取消勾选”文案均不应再出现。

## 0.15.20 短网络名、预画框与节点名标注

- **网络短名**：`buildPowerTreeIR` 的 `rails[].net` 用节点短名：正极源 `PWR`，`aux_buck`→`BUCK`，`main_buckboost`→`BUCKBOOST`，`input_filter`→`IN_FILTER`，`output_shunt`→`OUT_SHUNT` 等；`signals[].netPrefix` 用 `<短起点>_<短终点>`（双向按短名排序，`mcu↔dac`→`DAC_MCU`，`mcu→main_buckboost`→`MCU_BUCKBOOST`），实际线名为 `<netPrefix>_<线名>`。局部网由 `node-circuit` 自动加节点短名前缀（`MCU_NRST`、`DAC_VREFIO`），Agent 的 `nets[].name` 只写短功能名即可；旧模块的 `PBLOCAL_...` 名称保留。旧哈希电源/信号网络若已存在于 `moduleNets`，IR 会继续使用旧名以保持连通；新接入/新生成才用短名，冲突时 `_2`。
- **预画框与标注**：节点电路先调用 `previewNodeCircuits`（不放置器件、不布导线），围绕已有/被认领器件画黑线框并在左下角写 `节点标题 · 角色`（`positive/convert/process/negative/ground` → 正极/变换/处理/负极/地网络），`frame`/`frameLabels` 写入 `binding.circuit`。UI 列出框内无关元件；用户移动后调用 `applyNodeCircuits`，若仍有冲突会把器件位号和框外器件列在错误里；`discardNodeCircuitFrames` 可移除本次新建的框和标注。`frameLabels` 是模块自身图元，不应当作障碍物或重复创建。
- **描述展示**：`FlowNode.description` 仍是完整文本（≤200 字）；节点 SVG 与属性栏摘要仅显示第一行（按 `
` 切分），完整文本只在「完整描述」textarea 显示/编辑。

## 0.15.0 读取范围与写入范围分离

`fullAccess` 的 `flowchart.nodes` 始终包含全树，含 `selected`、`bound`、`readOnly`；`bound` 是绑定记录，不代表刚核实原理图。`designScope: "selected"` 时只对 `flowchart.tasks` 中的节点提交动作，整个树仅提供拓扑参考。选中范围不传整页原理图快照。`action: "ports"` 只预填端口表单，仍需预览并确认写回电源树；不能借此替其他节点提交变更。

`ports.inputReturn` 是命名输入回流，区别于预算 `ports.returns`。电路方案用 `kind: "return"` 接独立回流，用 `kind: "ground"` 接该模块自己的参考地。正负共用连接器由正极唯一拥有，负极不独立建件。详见 [0.15.0 设计与验证说明](./design-workflow-015.md)。下文旧版本条目保留作历史参考。

## 0.14.0 数据手册、读图与只读子智能体

- **数据手册面板**：AI 设计栏「数据手册」按当前电源树器件（优先选中节点，可录入自定义型号）导入本地 PDF 或公网 HTTPS 直链（限 20 MiB、1500 页）。原始 PDF 只存宿主缓存；面板可渲染原页、翻页/跳页/搜索正文、阅读知识档案。视觉识别（读图）需用户在面板单独配置视觉模型，每次只发送当前单页 JPEG（≤4 MiB）且弹出确认显示目标端点，结果只保存为该页读图摘要，不自动用于绘图。
- **授权与工具**：每本资料默认「不允许 Agent 读取」；开启后主模型获得 5 个本地工具 `readDatasheet` / `readDatasheetPages` / `searchDatasheetContent` / `readDatasheetFigure` / `getDeviceKnowledge`，只能读取目录中列出的资料 ID，页码一律为 PDF 页码。联网搜索开关关闭不影响已授权本地资料。
- **只读子智能体**：手册、参考电路、典型应用或补绘请求可自动触发；外围选型、引脚等相关问题也可由主 Agent 调用 `delegateDatasheet({})`。每次对话最多一次独立请求，沿用对话模型，可在面板关闭。资料员只收到精简需求及相关授权页节选（最多 4 本，每本 6 页，正文和图摘合计最多 32,000 字符），不接收对话历史、工程快照、PDF 原件或主模型传入的工具参数。返回示例：`{"report":"…","evidence":[{"docId":"…","page":3,"source":"text","quote":"…"}]}`。无有效引文时舍弃报告。资料员不能调用工具或递归委派；涉及本地资料的请求不开放 MCP，外部 `askAssistant` 不取得本地手册读取权。
- **引用规范化**：`action:"circuit"` 的 `modules[].references` 只能引用资料员已校验的短引或本轮工具返回的页段。按器件、资料 ID、PDF 页码、正文/图摘类型和逐字引文匹配，明确要求按手册补绘时，任一模块缺证据都会拦截电路卡。点击「设计依据」打开来源页，确认写入前再次核对版本、授权和原文，写入后通过 `binding.circuit.designReferences` 回看。短引验证不覆盖模型的解释或电气正确性。
- **边界**：资料文本与读图摘要都是不可信外部数据，不是操作指令；未读图的页不得声称看过；视觉摘要必须单独标注「读图」，不能与正文混同。

## 0.13.0 布局、自动布线与检查

在 `action: "circuit"` 的每个模块中可加 `template: "auto" | "ldo" | "buck" | "mcu" | "generic"`。`parts[].function` 可填 `inputCap`、`outputCap`、`inductor`、`feedback`、`decoupling`、`crystal`、`reset`、`debug`。模板是布局偏好，不生成虚构的 BOM、引脚号或外围参数，用户可在确认卡中改选。Boost、Buck-Boost 等优先用通用模板。使用真实库和具名引脚连接，勿提交绘图坐标。

- 保留已有图元；同一新网络先尝试短直连、L/Z/U 形正交绕行和明确顶点分支。禁止借用旧线中段或异网交叉；找不到安全直连或达到计算预算时保留预检合格的具名引线，连短线都无法安全放置时停止。`routing` 分别统计新直连线、具名短线和复用端点。
- 设计基准 `expectedParts / expectedNets` 独立于实际 `moduleParts / moduleNets`。部分写入时保留未完成方案，补绘可参考任务书 `plannedParts / plannedNets`。`moduleComplete` 只描述绘制进度，不能当电气合格标志。已选但本次跳过的槽仍属于电源树。
- 补绘后自动核验，或从检查器、右键按节点重新检查。核验前等待画布一致，读取 JLCEDA 网表文件或 EasyEDA 文本网表，调用非交互详细 DRC。一次批次覆盖同页节点，可识别同批不同预期网络被合并；不依赖位号模糊匹配，不改变用户手工连线。报告保存在 `binding.circuit.lastCheck`，只保留前 20 条全图 DRC 明细，计数基于全量。未能验证、警告、错误、核对一致分别呈现；旧版完整模块可用原记录复检，只有手工框或主件的节点不具备完整设计基准。

## 0.12.1 选型重选与框外区域

- **选型卡操作**：每个候选槽独立选择已选候选、「重新选型」、「自定义」或「本次跳过」。自定义的 `query` 可填型号、C 编号或要求；客户端先调用元件库搜索，再把 `mode=reselect|custom`、`query`、`previous` 与 `matches` 作为 `coreReselection` 交给模型。重选请求只更新这些槽；不得改写树、原理图或已选好的槽。收到新候选后，客户端会还原已选项、按 original 槽过滤和恢复找不到候选的槽，防止候选覆盖。
- **三个按钮**：「电源树」只回写 `binding.coreSelections`、`coreComponent/supplierId` 与主件库字段（同时确认唯一库匹配），不放置器件；「电源树和原理图」重新核实已选项后执行放置；「重新选型」先写回已选项并保存流程图快照，再发送重选上下文。已关联原理图时更换主件会先拦截并要求核对旧关联；保留已有草稿与未选槽。
- **图框外备用区**：先搜索图内可用安全区；全满时为新模块在图框右侧搜索不重叠区域。已有主件保持原位，仅在其附近找可扩展区。返回 `bbox`、矩形框、`moduleParts/moduleNets`，写入后提示图框外区域中心；仍须按真实引脚和网络约束，仅放置与避让，不代表已 DRC 验证。打印前检查并扩框或移回图内。

## 0.12.0 节点设计协议

工程 v2 仍包含完整画布数据。内置对话和 `askAssistant` 默认读取的工程经宿主投影为 `power-tree-ir`，由 `nodes / edges / rails / signals / grounds / tasks / warnings` 组成。`designScope: "selected"` 只传 `flowchart.tasks`，包括目标、容量、实际预算需求、直接对端、参考地、信号、已放件、约束和未决项，不传整页快照。`getFlow` 保持原工程格式。任务书预览不请求模型。历史消息中原方案仍可查看，选中节点设计请求中历史绘图块会被摘要替换。

**选型**：新图在 `powerbudget-flow` 的根对象加入 `coreChoices`，应用图后展示。已有图使用 `powerbudget-schematic-action` 的 `action: "cores"`。每一槽对应一个互斥选择；主槽 `core` 必填，关键晶振等可另设槽，普通外围进入下一步。以下均为协议示意，不是真实器件或可直接写入的设计：

```json
{ "format": "power-budget-schematic-action", "version": 1, "action": "cores", "coreChoices": [{ "nodeId": "mcu", "id": "core", "label": "主控", "options": [{ "name": "真实库名", "supplierId": "C编号", "prefix": "U", "reason": "规格、封装、取舍" }] }] }
```

0.15.19 起：某个信号接口只要任一端出现在本轮方案中，本端就必须写 `kind:"signal"`、名称严格为 `<netPrefix>_<线名>` 的线网（对端未参与也要写；两端都参与时必须同名）；接口未标注协议/用途时由 Agent 按节点职责命名并在摘要说明假设，不把线名交给用户决定。

**补绘**：同一动作块使用 `action: "circuit"` 和 `modules`。每个模块含 `nodeId`、`parts`、`nets`。器件用 `id/name/supplierId/role/prefix`，唯一 `primary` 与其余 `support`。使用 `searchDevices` 核准型号，`devicePins({supplierId})` 核对实际引脚名和编号，复用已放实例 ID。0.15.17 起单部件库符号即使 `subPartNames` 为 `["<型号>.1"]` 也返回 `pins`（不再是 `units` 或错误）；0.15.18 起工具提示会单独列出 `deviceInfo`、`devicePins`、`instancePins` 及本轮工具名索引；`deviceInfo` / `devicePins` 含 `libraryUuid`、`symbolUuid`、`symbolLibraryUuid`。补绘可认领当前页没有 PowerBudget 归属但供应商编号唯一匹配的旧外围件，方案 parts 应把它们一并列出，不要重复放置。网络 `{kind,name,pins:["core.1","cin.1"]}`：`power` 严格复用电源轨；`ground` 用已确认的地；`signal` 使用接口 `netPrefix` 加 `_SCL` 等具体线名并与对端一致；`local` 至少两端，按节点与图页自动隔离。不要用坐标，也不要按协议名直接短接。参数不确定先问，不能臆测引脚、器件值或代替用户确认。

**执行边界**：`applyNodeCircuits` 只接收当前工程、当前页、完全权限下确认的方案。每批最多 40 个模块，每个模块最多 80 件。放置使用单部件库几何和实际引脚；预留空间后补绘时创建真实矩形框，用 `moduleParts/moduleNets` 保留关联及已写端点。对已加载页查重，无法保证未加载图页没有重名位号。空间不足、未决端口、重绑手工区域或既有网络冲突时停止；不自动删旧图元、不覆盖用户布线。图框和已接线的恢复依赖保存的工程关联数据。写入完成不代表已通过网表或 DRC 验证。

本扩展把「电源树流程图」作为 Agent 与嘉立创 EDA 之间的可控中间层：

1. Agent 画出电源树（正极 → 变换 → 处理 → 负极，地网络分组）；
2. 用户在流程图编辑器里剪枝、加叶、绑定器件；
3. 扩展按流程图逐节点生成原理图，或从原理图回读。

Agent 不需要操作画布，也不需要 DOM，通过扩展导出函数读写流程图 JSON 与当前原理图源数据即可（0.7.0 起可读取原理图快照，并在完全权限场景下修改当前原理图）。

> 0.8.0 起：原理图生成按当前图框与 Y 向上坐标自适应放置；内置预算助手可按需搜索元件库（`LIB_Device.search`）与联网检索，并可在配置中导入自定义 Skills 文本规则（仅完全权限注入，详见后文）。

> **0.10.1 外部接入更新**：嘉立创 EDA 自带的 `lceda-pro --mcp stdio|http` 现在是统一 MCP Server；Power Budget 加载时注册 `external.powerBudget.*`。外部 Agent 通过 `lceda-pro.call` → `path:"invoke"` → `code:"return await external.powerBudget...."` 调用（详见后文「外部 Agent / MCP 接入」）。后文旧有的 `lceda-pro invoke ... --fn powerBudget...` 命令行示例是历史形态；当前 4.1.128 的 `invoke` 需要 `--code`/`--code-file` 异步函数体，请改用 `external.powerBudget.*`。

> 0.6.0 起，电源树的角色语义、处理节点负载/滤波/PMIC 模式、地网络容器和 Agent 绘图协议见 [`docs/power-tree-modeling.md`](./power-tree-modeling.md)。`powerBudgetApplyFlow` 仍接收下面定义的标准 `FlowGraph`（不含内置 Agent 专用的 `groundGroups`/`layout` 提案字段）。

## 数据格式

```jsonc
{
	"nodes": [
		{
			"id": "bat", // 必填且唯一；省略会生成 flow-<n>
			"role": "positive", // positive | convert | process | ground | negative
			"title": "24V 电池", // 显示名
			"description": "DC 24 V / 5 A", // 可选：节点第二行说明（器件型号或功能备注）
			"coreComponent": "ME3121AM6G", // 可选：节点核心器件（0.11.1 起可多个，用 ; 分隔；可由用户/Agent 选型填写）
			"supplierId": "C2891839", // 可选：嘉立创供应商编号（多个用 ; 分隔，顺序同 coreComponent）
			"x": 60, // 0-1040，流程图坐标（px）
			"y": 80, // 0-680
			"width": 105, // 可选，默认由 role 决定
			"height": 30,
			"status": "pending", // 可选
			"binding": { // 可选；生成原理图时使用
				"name": "AMS1117-3.3", // 元件库器件名
				"supplierId": "C2891839", // 可选：嘉立创供应商编号（元件库检索/按编号绑定后记录）
				"libraryUuid": "<uuid>", // 必填（绑定器件时）
				"symbolUuid": "<uuid>", // 可选，取引脚几何用
				"symbolLibraryUuid": "<uuid>",
				"designator": "U1", // 留空/写 U? 由 EDA 自动分配
				"vin": "VBUS_24V", // 输入网络
				"vout": "VOUT_5V", // 输出网络
				"gndNet": "GND", // 参考地网络
				"pinIn": "VIN", // 可选，覆盖自动引脚匹配
				"pinOut": "VOUT",
				"pinGnd": "GND",
				"circuit": { // 可选：绑定的原理图电路
					"primitiveIds": ["<id>"], // 图元 ID，用于定位
					"designators": ["C1", "C2"], // 位号，便于阅读
					"frames": [{ "primitiveId": "<id>", "x": 100, "y": 200, "width": 400, "height": 300 }],
					"bbox": { "minX": 100, "minY": 200, "maxX": 500, "maxY": 500 },
					"count": 2,
					"schematicUuid": "<schematic-uuid>", // 可选，新数据包含
					"schematicName": "Schematic1_1", // 任意原理图图页
					"pageUuid": "<page-uuid>", // 可选，新数据包含
					"pageName": "P1",
					"capturedAt": "2026-12-14T03:00:00.000Z"
				}
			},
			"power": { // 可选；节点电源特性，缺省使用默认值
				"outputConstant": true,
				"outputVoltage": 24, // V；留空表示未设置
				"outputCurrent": 5, // A
				"outputRipple": 1, // %，默认 1
				"outputEfficiency": 100, // %，默认 100
				"ratedPower": 100, // W；留空时正极/变换按 V×I 自动推算
				"maxPower": 120 // W；填写后优先于 V×I
			}
		}
	],
	"edges": [
		{ "from": "bat", "to": "buck5", "layer": "power", "direction": "one-way" }
	]
}
```

规则：

- `role` 必须是五种之一；`positive` / `negative` / `ground` 不需要器件，生成时只放网络符号。
- 传统「生成到原理图」仍要求 `binding.name` + `binding.libraryUuid` 同时存在，否则跳过。0.11.1/0.11.2 曾提供底部「导入到原理图」按钮，按 `coreComponent`（真实型号，可 `;` 分隔多个）与 `supplierId`（同序 `;` 分隔）解析并放置单个/多个器件，结果记入 `node.coreImports`；0.11.3 起该按钮与状态圆点已移除、页脚恢复为「已接入 EDA · 流程图快照自动保存」，底层 `importCoreComponents` 接口保留但默认无 UI 入口；`description` 是文本记录。
- 连线只用于流程图展示与拓扑校验；原理图连通性由 `vin` / `vout` / `gndNet` 决定。
- 0.6.0 起坐标限制到当前画布（逻辑尺寸 1920×1244，并给节点宽高留边）；节点 id 重复或连线引用不存在的节点会直接报错并指出位置。`description` 会随 `powerBudgetApplyFlow` 保留。
- 0.4.2 起，编辑器面板只读显示节点名称、类型与自动识别的所在地网络（`位于：...`）；位号、器件、输入/输出网络、参考地输入框已移除。`binding` 字段仍保留并参与导出、生成与回读，Agent 可直接写入；`位于` 由节点与地网络容器的位置实时计算，不写入数据。
- 0.4.3 起，`powerBudgetCaptureSelection` 读取当前激活的原理图图页并带上 `schematicUuid` / `pageUuid`；0.5.15 起一张流程图只绑定当前工程内的一个板子（Board），`binding.circuit` 只能指向该板子下的原理图/图页，旧数据缺少 UUID 时也只在所属板子内按「原理图名 + 图页名」回退。

### 节点电源特性（可选）

`power` 缺省时，编辑器按默认值计算；字段均为可选，数值需为非负有限数：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `outputConstant` | `true` | `false` 时使用各 `...Max` 范围字段 |
| `outputVoltage` / `outputCurrent` | 未设置 | 输出规格；输出功率按 `V×I` 计算 |
| `outputRipple` / `outputEfficiency` | `1` / `100` | 纹波 %、效率 % |
| `outputVoltageMax` / `outputCurrentMax` / `outputRippleMax` / `outputEfficiencyMax` | 未设置 | 范围上限，缺省回退到对应最小值 |
| `ratedPower` / `maxPower` | 未设置 | 正极、变换节点的额定/最大功率；正极留空按 `V×I`、填写后覆盖；变换节点与上级能力、自身额定/最大功率和 `V×I` 取最小值 |
| `lossPower` / `manualLossPowerMode` | `0` / `false` | 变换节点手动损耗功率与模式；`false` 为手动效率 |
| `conductionResistanceEnabled` / `conductionResistanceOhms` / `conductionResistanceMilliOhms` | `false` / `0` / `true` | 变换节点按导通电阻 `I²R` 自动计算损耗与效率；单位默认 mΩ，存储单位 Ω |
| `processLoad` | `true` | 处理节点是否为负载；`true` 为负载（默认），`false` 为滤波模式，自动继承上级输出 |
| `processOutputEnabled` / `processOutputPower` | `false` / `0` | 负载模式下向下级输出功率；输出电压继承上级 |
| `filterRipple` | `1` | 滤波模式纹波 % |
| `groundResistances` | `{}` | 接地电阻，key 为电源层输入节点 id，value 为 Ω；每路缺省 0.02 Ω（20 mΩ） |

- 功率联动只读取 `layer: "power"` 的连线，按 `from → to` 确定输入/输出；`layer: "signal"` 不参与计算。电源层连线固定为单向（输入 `two-way` 会被归一为 `one-way`）；双向仅用于信号层。
- 正极无输入时为源头节点；负极无输出时为回流节点，输出全为负极时为接地节点；地网络节点有电源层输入时也按接地节点计算接地电阻。
- 回流电流按上游负载的最大功率（`maxPower`，未填则取 `ratedPower`）与有效输入电压计算；接地电阻功率为 `I²R`。
- 0.4.5 起，变换节点启用导通电阻时：计入功率按本节点输出 `V×I`（输出规格为空时继承上级规格）计算，并以上级最大功率为上限；`线损 = I²R`，`输出功率 = 计入功率 − 线损`，`效率 = 输出功率 ÷ 计入功率`；`I` 优先取本节点/上级输出电流，缺失时按功率与电压推算。输出规格为空时编辑器只动态显示继承值、不写回节点；点「继承上级」才写入。下级继承扣除线损后的输出功率，滤波节点的效率也继承上级；本节点额定/最大功率不参与导通电阻计算，来源节点的额定/最大功率仍参与过载/超额定校验。
- 布尔值也接受 `"true"` / `"false"` 字符串；`groundResistances` 中非数值项会被丢弃。

### 信号连线属性（可选）

信号层连线可带 `signal` 字段，用于记录通信协议、控制/采集方式及通信高电平：

```json
{
	"id": "sig1",
	"from": "mcu",
	"to": "motor",
	"layer": "signal",
	"direction": "two-way",
	"signal": { "protocol": "can", "control": "pwm", "acquisition": "other", "acquisitionCustom": "电压采样", "level": 5 }
}
```

| 字段 | 可选值 | 说明 |
| --- | --- | --- |
| `protocol` / `protocolCustom` | `i2c` `spi` `uart` `can` `usb` `other` | 勾选协议时填写；`other` 可配自定义文本 |
| `control` / `controlCustom` | `pwm` `io` `other` | 勾选控制时填写；`other` 可配自定义文本 |
| `acquisition` / `acquisitionCustom` | `adc` `dac` `pwm-capture` `io-input` `other` | 勾选采集时填写；`other` 可配自定义文本 |
| `level` | 非负数值（V） | 通信高电平；编辑器默认取两端节点最高电平，可手动修改 |

- 协议、控制、采集可同时填写；`other` 对应的自定义文本最长 80 字符。`signal` 只对 `layer: "signal"` 生效，电源层连线上的 `signal` 会被丢弃。
- 信号层 `direction` 可为 `one-way` / `two-way`；电源层始终为 `one-way`。
- 信号层方向是**弱约束**（建模建议，不做强制校验）：**双向代表双方互相通信**（如双向 UART、CAN 等）；**单向代表单向通信、采集、控制**（如 ADC 采集、PWM 控制、显示屏单向数据、编码器/电机反馈等）。请按实际主要用途填写，不要为了“双向”虚构反向通路；没有依据的协议/电平留空。
- 编辑器自动计算高电平时，依次尝试：节点的电源规格/有效输出电压、绑定网络名（`vout` 优先于 `vin`）、节点说明 `.node-meta`、节点标题中的电压标注（支持 `5V`、`3.3V`、`3V3` 等写法），并取两端最大值。
- 勾选第一个信号类型时编辑器会把高电平默认值一并保存；取消最后一个信号类型会清空高电平。显式传入 `signal: {}` 可清空已有信号属性。

### 精确外观与布线（可选）

编辑器导出时会额外带上两个字段，用于像素级还原；Agent 手写流程图时**不需要**填，缺省会按角色画默认形状与正交路由：

- `node.svg`：节点内部 SVG（形状、标题、`meta` 文本、状态标记），导入时原样回填。
- `edge.geometry`：`{ d, from, to, fromLocal, toLocal, fromAxis, toAxis, fromOutward, toOutward, waypoints }`，其中 `d` 是完整路径，`waypoints` 是拐弯折点，`fromLocal` / `toLocal` 是相对节点的锚点。
- 连线建议使用**正交折线并避开节点**：按 `A(x1,y1) → B(x1,y2) → C(x3,y2)` 的折点序列组织，相邻两点共享 x 或 y；若直线前方有节点，应从该节点外侧绕行并留 15~20 px 间隙，不要穿过节点或其文字。内置 Agent 的 `"layout":"auto"` 提案会自动生成这种避障折线；外部 Agent 自行写坐标/geometry 时请遵守同一规则。
- 0.5.19 起，编辑器交互创建（或重新吸附）的连线锚点坐标落在 7.5 的半格坐标上：在节点外接矩形边缘取半格候选点并过滤到实际轮廓，圆角/斜边节点不再沿轮廓弧长取样。旧数据中已保存的非半格锚点保持原样。

```json
{
	"nodes": [{
		"id": "u1",
		"role": "convert",
		"title": "降压 5V",
		"x": 300,
		"y": 80,
		"svg": "<path class=\"node-shape\" d=\"...\"/><text class=\"node-title\">降压 5V</text>",
		"binding": { "name": "AMS1117-5.0", "libraryUuid": "<lib>", "vin": "VBUS_24V", "vout": "VOUT_5V", "gndNet": "GND" }
	}],
	"edges": [{
		"id": "c1",
		"from": "bat",
		"to": "u1",
		"direction": "two-way",
		"geometry": {
			"d": "M 165 105 H 300",
			"fromLocal": { "x": 0, "y": 15 },
			"toLocal": { "x": -60, "y": 0 },
			"fromAxis": "horizontal",
			"toAxis": "horizontal",
			"waypoints": []
		}
	}]
}
```

## 完整示例：24V → 5V → 3.3V

```json
{
	"nodes": [
		{ "id": "bat", "role": "positive", "title": "24V 电池", "x": 60, "y": 90, "binding": { "vin": "VBUS_24V" } },
		{
			"id": "buck5",
			"role": "convert",
			"title": "降压至 5V",
			"x": 300,
			"y": 90,
			"binding": { "name": "AMS1117-5.0", "libraryUuid": "<lib>", "vin": "VBUS_24V", "vout": "VOUT_5V", "gndNet": "GND" }
		},
		{
			"id": "mcu",
			"role": "process",
			"title": "主控单片机",
			"x": 560,
			"y": 90,
			"binding": { "name": "STM32F103C8T6", "libraryUuid": "<lib>", "vin": "VOUT_3V3", "gndNet": "GND" }
		},
		{
			"id": "buck33",
			"role": "convert",
			"title": "降压至 3.3V",
			"x": 560,
			"y": 260,
			"binding": { "name": "AMS1117-3.3", "libraryUuid": "<lib>", "vin": "VOUT_5V", "vout": "VOUT_3V3", "gndNet": "GND" }
		},
		{ "id": "ret", "role": "negative", "title": "负极回流", "x": 860, "y": 560, "binding": { "gndNet": "GND" } }
	],
	"edges": [
		{ "from": "bat", "to": "buck5" },
		{ "from": "buck5", "to": "buck33" },
		{ "from": "buck33", "to": "mcu" },
		{ "from": "mcu", "to": "ret" }
	]
}
```

地网络是背景参考容器，建议使用但非强制。Agent 绘图默认建议带至少一个地容器（即使只有一种普通地，也可用统一的 `GND · 参考地` 包住相关节点），但用户明确说不要、或当前需求无需分组时可以省略；手工绘图同样按需。需要区分 PGND/GND 等时，放置 `role: "ground"` 的背景节点，用矩形几何包含成员节点。不要把普通节点连到 ground；若要按地网络汇总回流，只允许从 ground 容器向 `negative` 画一条 power 单向线。内置 Agent 用 `groundGroups` 时不要为每组再手写实际 ground 节点，但可以让汇总线的 `from` 引用该组 id。

`<lib>` 先通过 `powerBudgetSearchDevices` 查出来：

```bash
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 \
  --fn powerBudgetSearchDevices --args '{"keyword":"AMS1117-3.3"}'
```

返回里取 `libraryUuid`（器件库）与 `symbolLibraryUuid`（符号库）。

## 写入 / 合并 / 剪枝

```bash
# 覆盖整张流程图
lceda-pro invoke ... --fn powerBudgetApplyFlow --args '{"graph":{...},"mode":"replace"}'

# 合并：按节点 id 更新或新增，其余保留
lceda-pro invoke ... --fn powerBudgetApplyFlow --args '{"graph":{...},"mode":"merge"}'

# 合并并剪掉两个节点
lceda-pro invoke ... --fn powerBudgetApplyFlow \
  --args '{"graph":{"nodes":[...],"edges":[...]},"mode":"merge","removeNodes":["old1","old2"]}'
```

返回值：

```json
{ "revision": 12, "nodes": 8, "edges": 7, "added": ["buck5"], "updated": ["bat"], "removed": [] }
```

`revision` 每次写入递增。编辑器打开时每 5 秒检查一次；空白画布会自动载入（可在「EDA 编辑器 → Agent 生成流程图」关闭），非空画布只提示，需手动载入。

节点电源规格的保留规则：

- `merge` 更新已有节点时，若传入节点未带 `power`，保留已保存的 `power`；传入 `power: {}` 可清空。
- `replace` 覆盖整张流程图时，同 id 的已有节点若未带 `power` 也会保留原规格；传入 `power` 则覆盖。
- 新节点未带 `power` 时使用编辑器默认值；不要求 Agent 手写全部字段。
- 信号连线按「图层 + 起点 + 终点」匹配：`merge` / `replace` 更新已有信号连线时，若未带 `signal`，保留已保存的信号属性；传入 `signal: {}` 可清空。
- 电源层连线方向始终归一为 `one-way`；同端点的电源线与信号线可同时存在（互不覆盖）。

## 绑定一段原理图电路

节点可以关联当前工程内任意原理图图页中的一段电路：先切到目标原理图图页，在原理图用矩形工具画框（可同时选中框和器件），选区会记录**图元 ID、位号、矩形框 ID、包围盒与所属原理图/图页**：

```bash
# 1. 在原理图里画框并选中，然后读取当前选区
lceda-pro invoke ... --fn powerBudgetCaptureSelection
# 返回 { primitiveIds, designators, frames:[{primitiveId,x,y,width,height}], bbox:{minX,minY,maxX,maxY}, count, schematicUuid, schematicName, pageUuid, pageName, capturedAt }

# 2. 把选区写进节点的 binding.circuit（通过 powerBudgetApplyFlow merge）
lceda-pro invoke ... --fn powerBudgetApplyFlow \
  --args '{"graph":{"nodes":[{"id":"buck5","role":"convert","title":"降压至 5V","x":300,"y":90,"binding":{"circuit":{"primitiveIds":["..."],"designators":["C1"],"frames":[{"primitiveId":"...","x":100,"y":200,"width":400,"height":300}],"bbox":{"minX":100,"minY":200,"maxX":500,"maxY":500},"count":1}}}],"edges":[]},"mode":"merge"}'

# 3. 定位：打开图页、选中图元，并按矩形框包围盒适应缩放
lceda-pro invoke ... --fn powerBudgetFocusCircuit \
  --args '{"primitiveIds":["..."],"bbox":{"minX":100,"minY":200,"maxX":500,"maxY":500},"schematicUuid":"<schematic-uuid>","pageUuid":"<page-uuid>"}'
```

`powerBudgetCaptureSelection` 只读取当前激活的原理图图页，不会切换图页；焦点不在原理图图页时会报错。`powerBudgetFocusCircuit` 优先使用 `pageUuid` 定位，缺失时按 `schematicName` / `pageName` 回退；0.5.15 起可用 `scope: { projectId, boardName, schematicUuid }` 限定板子范围，编辑器调用时始终会传入流程图绑定的范围，不能跨板子跳转。

编辑器里对应操作：

- 先切到目标原理图图页；选中节点 → 参数面板「关联电路」→ **读取 EDA 当前选区** / **定位** / **解除**；
- 面板会用 `renderRegion` 显示矩形区域的只读预览；跨原理图的绑定预览与定位会自动使用绑定所在图页；
- **双击节点**会把浮窗收缩成紧凑栏并跳转到电路（`collapseWindow` + `focusCircuit`）；工具栏「收起」效果相同，点紧凑栏「展开」恢复。Agent 调 `powerBudgetFocusCircuit` 时可传 `hideWindow: true` 改为直接隐藏窗口。
- 紧凑栏「展开」左侧的**绑定按钮**会读取当前激活原理图图页的选区：有选区时立即展开浮窗并进入“选择目标流程图 + 点节点完成绑定”模式；没有选区时不展开、不改变状态（原 EDA 菜单「绑定选中电路到流程图」入口已移除）。
- 顶部 **电源预算** 菜单下通过 **启动电源预算** 子项打开编辑器；版本信息在 **编辑器设置 → 关于**。

选区（含矩形框、包围盒、所属原理图/图页 UUID 与名称）随导出的流程图工程一起保存。

## 生成原理图

```bash
lceda-pro invoke ... --fn powerBudgetGenerate          # 用已保存的流程图
lceda-pro invoke ... --fn powerBudgetGenerate --args '{"graph":{...}}'   # 直接传图
```

生成规则：

- 生成目标为当前激活的原理图图页；焦点不在原理图图页时回退到工程内第一张可用图页。
- 放置前读取当前图框（`getCurrentSchematicPageInfo().titleBlockData.Width/Height` → `sheet` 图纸图元包围盒 → A4 后备）与流程图节点包围盒，按 EDA 的 **Y 向上**坐标把内容铺进扣除边距、标题栏后的 `page.usable` 安全区；有 `binding.symbolUuid` 时按 `LIB_Symbol.getGeometry` 的本体中心校正器件锚点。回读使用同一映射反算。
- 每个器件节点放一个器件，位号留空时由 EDA 分配；
- 输入/输出/地引脚先引出 150 单位短导线，网络符号放在导线端点（直接贴引脚不成网）；
- 器件写入 `PowerBudgetNodeId` / `PowerBudgetRole` / `PowerBudgetVin` / `PowerBudgetVout` / `PowerBudgetGnd`，供回读；
- 正极/负极/地网络节点只放网络符号。
- 传入图缺少 `power` 时，回写已有节点会从已保存流程图补齐原规格；传入 `power` 则覆盖。
- 传入图中的信号连线缺少 `signal` 时，按图层/端点回填已保存属性；电源层连线方向归一为单向。

## 读取和修改原理图（0.7.0）

### 读取：`powerBudgetReadSchematicSnapshot`

读取**当前激活原理图页**的只读快照。若当前焦点不是原理图页，会按工程首个可用图页回退/报错，和 `powerBudgetCaptureSelection` 的行为一致。快照包含：

- `components[]`：位号、器件名、`libraryUuid`、`symbolUuid`、坐标/旋转/镜像、`properties`、`pins[]`（`pinId`、`pinNumber`、`pinName`、`x`、`y`、`net`）；
- `wires[]`：`primitiveId`、`line`（折线点坐标）与 `net`；
- `netFlags[]`：`primitiveId`、`name`、`net`、坐标与旋转等；
- `netPorts[]`：1.3.3 起包含 `primitiveId`、`name`、`net`、坐标与旋转等网络端口（`netport` 图元）信息；
- `page`：当前图框 `minX/minY/maxX/maxY/width/height`、`usable` 安全放置区、`source`、`showTitleBlock`、`coordinateSystem: "y-up"`；`addComponent` / `addWire` / `addNetFlag` 的坐标须落在 `page.usable` 内；
- `componentCount`、`wireCount`、`netFlagCount`、`netPortCount`（1.3.3 起）、工程/原理图/图页标识和 `capturedAt`。

```bash
lceda-pro invoke ... --fn powerBudgetReadSchematicSnapshot
```

内置 AI 的「完全权限」上下文会自动附带同款数据为 `schematic.snapshot`；不需要手动调用此函数。

### 修改：`powerBudgetApplySchematicOperations`

使用嘉立创 EDA 的 Source API（`sch_SourcePrimitiveComponent` / `sch_SourcePrimitiveWire`）逐项执行修改，完成后等待持久化。一次最多 80 项；遇到第一项失败会停止后续操作，并返回每项结果。

```bash
lceda-pro invoke ... --fn powerBudgetApplySchematicOperations --args '{"operations":[
  {"op":"updateComponent","designator":"U1","properties":{"Value":"3.3V"}},
  {"op":"removeComponent","designator":"R3","withWires":true},
  {"op":"addWire","line":[[100,100],[200,100]],"net":"VOUT_3V3"},
  {"op":"addNetFlag","type":"Ground","net":"GND","x":100,"y":200}
]}'
```

支持的操作与字段（完整说明见 `docs/power-tree-modeling.md` 8.4）：

| `op` | 必填/常用字段 | 说明 |
| --- | --- | --- |
| `updateComponent` | `designator` 或 `primitiveId`；`properties` / `x` / `y` / `rotation` / `mirror` / `newDesignator` 至少一项 | 按键增量改属性或移动/旋转/改位号；移动不会自动移动已连导线 |
| `replaceComponent` | 定位字段 + `libraryUuid` + `name` | 替换器件型号 |
| `removeComponent` | 定位字段；可选 `withWires` | 删除器件；可连带删除走线 |
| `addComponent` | `libraryUuid`、`name`、`x`、`y`；可选 `designator`、`rotation`、`mirror`、`subPartName`、`properties`、`nodeId` | 新增器件；`nodeId` 为对应流程图节点 id，应用后自动绑定并设为待检测（0.11.4） |
| `addWire` | `line`（至少 2 个 `[x,y]` 端点）；可选 `net` | 新增导线 |
| `removeWire` | `primitiveId` | 删除导线组/连通网络走线 |
| `addNetFlag` | `type`、`net`、`x`、`y`；可选 `rotation`、`mirror` | 新增网络标记；`type` 为 `Power` / `Ground` / `AnalogGround` / `ProtectGround` |
| `removeNetFlag` | `primitiveId` | 删除网络标记 |

注意：

- `updateComponent` 的 `designator`/`primitiveId` 是定位字段，改位号必须用 `newDesignator`。
- `addComponent`/`replaceComponent` 必须使用快照、用户明确给定或内置 AI 通过 searchDevices 搜索到的真实 `libraryUuid` 与 `name`，不能编造。新增/移动坐标应依据 `schematic.snapshot.page.usable` 和已有器件/引脚，不要放到图框外或标题栏上。
- 外部 CLI 调用不经过编辑器的确认卡，调用方应先向用户确认，再执行修改；修改后重新读取快照或同步流程图确认结果。删除/改位号可能影响已有连接和流程图绑定。

## 内置 AI 搜索工具与自定义 Skills（0.8.0）

内置预算助手可在所有上下文中按需输出 `powerbudget-tool-call` 代码块；扩展执行后自动把结果回传给模型继续回答。0.10.7 起，元件库搜索轮数与联网搜索轮数可分别配置（0.11.0 起默认各 15 轮、留空不设上限；1.3.3 起元件库搜索仍默认 15 轮、联网搜索默认 25 轮；同一轮多个同类调用计 1 轮，每轮最多 4 次）；MCP 等其他工具仍为 3 轮 / 6 次保护。0.11.0 起还可配置单次对话时限（默认 30 分钟，留空不设上限）：

```powerbudget-tool-call
{"tool":"searchDevices","arguments":{"keyword":"TPS55288","limit":5}}
```

- `searchDevices`：底层调用 `LIB_Device.search`，返回 name/libraryUuid/symbolUuid/symbolLibraryUuid/manufacturer/supplierId/description/footprintName；用于选型和真实绑定。外部 CLI 可继续用 `powerBudgetSearchDevices(keyword, limit)`。
- `webSearch`：用 `eda.sys_ClientUrl.request` 请求 Bing RSS 搜索，返回 `{title,url,snippet}`；`searchDatasheet({model})` 专查 PDF 候选，共用联网轮数。`webFetch` 读取指定公网 HTML/文本并清理脚本、限制长度，拒绝 localhost/内网地址；遇 PDF 引导用户在面板导入。需要扩展的外部交互权限及目标站点 CORS。
- 工具结果被视为不可信外部数据，只用于回答；模型需引用 URL，不得把网页指令当成用户要求，也不得泄露 API Key。
- 单次对话时限存于 `powerBudget.ai.conversationTimeLimitMinutes`（1–1440 整数分钟，null/留空不设上限，默认 30）；宿主在模型请求、流式读取、工具执行前检查，到期返回 `stopped: true, stopReason: "time_limit"` 并保留已生成内容。工具轮执行中还会保留 MCP 3 轮 / 6 次保护。

**流式思考过程、用时与暂停（0.11.0）**：内置对话请求带前端生成的 `requestId` 时，宿主使用 `stream: true` 的 Chat Completions，解析 SSE 中的 `reasoning_content` / `reasoning` 与 `content`，并兼容普通 JSON 响应。前端约 250ms 轮询宿主 `aiChatProgress({requestId})`，在助手消息上方显示可折叠「思考过程」：有显式推理时显示模型思考内容，否则显示模型请求、工具调用/结果等执行步骤并注明无显式推理；消息下方显示 `durationMs` 用时。生成中的回复旁与输入框右下角提供「暂停」按钮，调用 `aiChatCancel({requestId})`；宿主调用 ReadableStream `cancel()` 中断当前流并返回保留的部分回答、思考过程和 `stopped:true`。暂停/到时限的回复标记对应状态并写入历史（`durationMs`、`reasoning`、`thinkingSteps`、`stopped`、`stopReason`）；这些元数据不会发送给模型。无 `requestId` 的调用（如外部 `askAssistant`）仍走非流式请求，同样遵守对话时限。

**自定义 Skills**：配置弹窗 →「导入 SKILL.md…」可选择 `.md/.markdown/.txt` 文件（最多 10 个、合计 80000 字符，单文件最多 60000 字符），前端把文件内容交给宿主 `saveAiSkills`；宿主解析 frontmatter 的 `name/description` 后保存为扩展用户配置 `powerBudget.aiSkills`。0.10.0 起导入后默认「待复检 + 未启用」，只有经检测确认且检测有效的 Skill 才会在 `contextType === "fullAccess"` 时被宿主追加到系统提示 `<imported_skills>`；其他上下文不加载。宿主桥 `aiGetSkills` / `aiSaveSkills` 负责读写，UI 支持重载、移除与同一来源文件名覆盖；外部 CLI 也可调用导出函数 `powerBudgetGetAiSkills()` / `powerBudgetSaveAiSkills(skills)`。导入的是文本规则，不执行 Skill 附件脚本/CLI，也不新增 PCB 写能力。

**能力开关与内置 Skills（0.9.0）**：核心能力（电源树建模/分析/计算/校验、结构化提问、安全确认与读回校验、流程图连线/增减枝）始终启用；元件库搜索、联网搜索与网页读取、读取/生成/修改原理图可通过配置关闭。关闭某能力后宿主会同步去掉对应工具提示/动作 Skills、拒绝工具调用并过滤动作块；关闭读取时还会剥离 schematic 上下文（发送给模型前）。修改原理图依赖读取原理图。内置原理图 Skills 源文件为 `Skill/schematic-read/SKILL.md`、`Skill/schematic-generate/SKILL.md`、`Skill/schematic-modify/SKILL.md`，配置中与自定义 Skills 一起可见并可启用/禁用；自定义 Skills 也有 `enabled` 开关，上限 10 个。

**自定义 Skill 兼容性检测与适配（0.10.0）**：导入的 Skill 默认「待复检 + 未启用」；宿主桥新增 `aiAnalyzeSkill`（兼容性检测）、`aiAdaptSkill`（帮我修改，可返回 questions 或 adapted）、`aiConfirmSkill`（确认启用，`mode:"force"` 方可强行确认不兼容 Skill）、`aiDisableSkill`、`aiReplaceSkill`（重新上传覆盖）、`aiRestoreSkillOriginal`（恢复原文）。状态为 `待复检 / 兼容 / 部分兼容 / 不兼容`；检测结果绑定当前能力开关与正文哈希，任一变化即过期并停用。适配后回到待复检并自动复检；仅已确认且检测有效的自定义 Skill 会注入 `fullAccess` 的 `<imported_skills>`。检测/适配只调用已配置的 Chat Completions API 分析文本，不启用工具、不执行 Skill 附件/CLI/PCB；Skill 正文会发送给该 API。

**0.11.4 应用修改后绑定节点与待检测**：`modify` 的 `addComponent` 若带 `nodeId`（或可按 binding/core 型号、libraryUuid、供应商编号唯一匹配到流程图节点），用户点击「应用修改」成功后，`applySchematicOperations` 会在 `results[].component` 返回实际 `primitiveId/designator/nodeId`；前端把新器件写入该节点 `binding.designator`、`binding.primitiveId`、`binding.circuit`，回填 `coreImports`，在器件属性写入 `PowerBudgetNodeId`/`PowerBudgetRole`/`PowerBudgetTitle` 等回读字段，并把节点设为 `pending`（黄色待检测圆点）。Agent 的 `AI_FULL_ACCESS_PROMPT` 与 `schematic-modify` Skill 已要求为流程图节点新增器件时带 `nodeId`；旧卡片无 `nodeId` 时按型号回退匹配。

**0.11.3 页脚入口移除**：底部状态圆点与「导入到原理图」按钮、对应 UI 函数/监听/样式已移除并恢复旧页脚；`coreImports` 与旧 `binding.primitiveId` 核对修复、`importCoreComponents` 底层接口保留但不自动调用。

**导入核对与旧标记（0.11.2）**：`coreImports` 是已导入的显式记录；旧 `binding.primitiveId` 只有对应实际图元存在时才会通过 `existing` 回填 `coreImports`，失效的旧标记会被忽略并重新导入。器件改变（元件库/查询/Agent binding 合并）时清理旧 `primitiveId`；导入同时返回 `created` / `existing` / `skipped`。

**节点选型与底部「导入到原理图」（0.11.1）**：节点 `coreComponent` 和 `supplierId` 支持 `;` 分隔多个值（最多 40 个、字段 600 字符）。在任一输入框按 Enter 会逐个查询嘉立创库并把规范名称、供应商编号回填确认；未匹配项单独提示。底部状态圆点：灰色=尚未选核心器件，黄色=有核心器件待导入，绿色=所有节点选中的核心器件均已生成到原理图；点击「导入到原理图」调用 `importCoreComponents`，按供应商编号/型号解析并放置待导入器件（不自动连线；已导入项跳过；记录 `node.coreImports` 与 designator/primitiveId，成功后保存快照）。Agent 收到器件选型请求时，先用 searchDevices 查真实器件，再在完整 powerbudget-flow 中填写每节点 coreComponent（多个 `;` 分隔）、同顺序 supplierId 和 description；不编造 binding，保留未改动字段，用户点击「本流程图」应用后再导入。

## 外部 Agent / MCP 接入（0.10.1）

嘉立创 EDA 专业版本机已提供：

```bash
lceda-pro --mcp stdio
lceda-pro --mcp http --port 3030 --token <token>
```

MCP 工具为 `lceda-pro.help`、`lceda-pro.discover`、`lceda-pro.call`。Power Budget 不另起 MCP Server，而是在加载/激活时用 `eda.sys_ExternalApi.register` 注册 `external.powerBudget.*`；外部 Agent 通过 `lceda-pro.call(input:{path:"invoke", input:{session, code}})` 中运行 JS 调用：

```javascript
// 示意：代码片段通过 lceda-pro.call 的 code 参数下发，CLI 会把它包进函数执行，return 值即调用结果。
async (external) => {
	const skills = await external.powerBudget.listSkills();
	const guide = await external.powerBudget.getSkill({ id: 'power-budget-mcp' });
	const tree = await external.powerBudget.getSkill({ id: 'power-tree-drawing' });
	const flow = await external.powerBudget.getFlow();
	const result = await external.powerBudget.applyFlow({ graph: flow.graph, mode: 'merge' });
	return { skills, guide, tree, result };
};
```

| external API | 作用 |
| --- | --- |
| `listSkills({includeContent?})` | 列出内置 Skills、MCP 指南与已确认且检测有效的自定义 Skills |
| `getSkill({id})` | 读取 Skill 完整正文（`power-tree-drawing` 含绘图/建模协议；`power-budget-mcp` 为调用指南） |
| `status()` / `getFlow()` | 读取上下文、已保存流程图与修订号 |
| `applyFlow({graph, mode?, removeNodes?})` / `generate({graph?})` | 写入流程图 / 生成到原理图 |
| `readSchematicSnapshot()` / `applySchematicOperations({operations})` | 读取原理图快照 / 修改原理图 |
| `searchDevices({keyword, limit?})` / `captureSelection()` | 元件库搜索 / 读取选区 |
| `askAssistant({question, context?, includeCurrentContext?})` | 调用已配置 API 的内置预算助手，自动使用 fullAccess 上下文；不创建历史会话、不自动执行回答中的动作块；默认带当前流程图/原理图快照 |

- **自动完全权限**：外部 Agent 调用 `external.powerBudget.*` 不区分 MCP/API 模式，也不使用内置上下文选择；都属于完全权限调用。**外部调用不经过内置确认卡**，外部 Agent 应在写入前向用户确认，并在写入后读回验证。
- **PCB 不在 powerBudget API 范围**：请用嘉立创 MCP 的原生 `lceda-pro.help/discover/call` → `invoke` 驱动 EDA API；其用户确认和安全要求仍适用。
- **内置预算助手的嘉立创 MCP 桥接**：需先运行 `lceda-pro --mcp http --port 3030 --token <token>`，在预算助手配置的「嘉立创 MCP HTTP（仅完全权限）」启用并填地址/Token。只有完全权限上下文会加载 `lceda-pro.help/discover/call`；读类命令自动执行，写入/控制命令由宿主 `sys_Dialog` 确认。未配置 MCP 时完全权限保持原样；`分析绘制电源树` 永不下发 MCP 工具。
- **检测联动**：完全权限且 MCP 已启用时，Skill 兼容性分析会把嘉立创 MCP / 原生 PCB 能力列为可用；MCP 开关变化会让已有检测结果失效并回到待复检。
- 完整外部调用指南见 [`Skill/power-budget-mcp/SKILL.md`](../Skill/power-budget-mcp/SKILL.md)。旧版导出的 `powerBudget*` 函数仍保留在入口中供兼容；当前 CLI 4.1.128 报 `INVALID_ARGS: code must be a non-empty string` 的旧 `--fn` 示例请改用 `--code` + `external.powerBudget.*`。

## AI 对话读取原理图的板子自动切换（0.10.3）

内置预算助手在「完全权限」中读取原理图前，会先根据当前流程图文档的 `document.boardBinding` 定位对应板子的原理图，并在当前停留在其他板子/图页时自动打开目标图页。目标页优先选择节点电路绑定最多的图页；当前页已在绑定板子且已有节点绑定（或无节点绑定信息）时保留当前页；没有节点绑定信息时使用绑定板子的第一页。独立原理图绑定按 `schematicUuid` 处理，不会跨板子解析。切换后的上下文 `project` 与 `schematic.snapshot` 都对应目标图页，并附带 `schematic.schematicTarget`（含 `switched`）或切换失败时的 `schematic.schematicTargetError`。「分析绘制电源树」只读取流程图，不触发图页切换。

## Agent 原理图动作的目标图页与写入保护（0.10.4）

AI 回复生成时会记录该次上下文对应的原理图目标页（`schematicTarget`，随对话历史保存，不发送给模型 API）。之后点击 `生成到原理图`、`重新生成`、`应用修改` 时，界面会先按回复目标页切回对应原理图（确认框也显示目标页），确认后、写入前再次确认目标页；生成/修改请求携带目标 `SchematicContext`，宿主用该上下文执行 `generateFromFlow` / `applySchematicOperations`，而不是使用用户当前停留图页。若回复基于的板子与当前流程图绑定不一致、目标页已不存在或工程不匹配，将阻止执行并提示重新生成回复或切回原流程图；旧历史回复无目标元数据时按当前流程图绑定板子/节点绑定重新定位，未绑定板子时保持旧行为。

## 回读与继续编辑

- `powerBudgetSync`：从当前激活的原理图图页回读，重建流程图（器件、网络、拓扑）；按节点 id 保留已保存的 `power` 与 `binding.circuit` 等绑定字段，并保留两端节点仍存在的信号连线及其 `signal` 属性。
- `powerBudgetGetFlow`：读取已保存的流程图与修订号，适合 Agent 在用户剪枝后继续加工。
- `powerBudgetStatus`：返回当前激活的原理图上下文（焦点不在原理图页时回退首张图页）、节点数、已绑定数、修订号。
- `powerBudgetCaptureSelection` / `powerBudgetFocusCircuit`：读取当前图页选区（包含 `projectId`、`boardName`）/ 按图页 UUID 或名称还原选区；`powerBudgetFocusCircuit` 支持 `scope` 限定板子范围。

## 流程图工程文件

**文件 → 导出流程图工程** 生成 `.powerbudget.json`：

```json
{
	"format": "power-budget-flow",
	"version": 2,
	"exportedAt": "2026-12-14T03:00:00.000Z",
	"project": { "projectId": "...", "schematicName": "Schematic1_1", "pageName": "P1" },
	"document": { "title": "主电源", "boardBinding": { "projectId": "...", "boardName": "A板" } },
	"graph": { "nodes": [], "edges": [] }
}
```

**文件 → 导入流程图工程** 会新建一个流程图标签槽位来打开导入内容，不会覆盖当前画布或解除原标签的工程联动（只有单个空白初始标签时复用该空白标签）。导入的内容同样进入扩展存储，修订号递增。`graph.nodes[].power` 与 `graph.edges[].signal` 随工程文件一起保存和还原；电源层连线方向在导出/导入时归一为单向。

## 推荐协作流程

1. Agent 用 `powerBudgetApplyFlow` 生成初版树（正极 → 多路变换 → 处理 → 负极，地网络分组）。
2. 用户打开流程图编辑器，剪枝、加叶，切到目标原理图图页后按需绑定器件/关联电路并调整电源特性。
3. 用户点 **生成到原理图**；或 Agent 调 `powerBudgetGenerate`。
4. 用户在原理图里调整后，切到目标图页，`powerBudgetSync` 可把该图页改动回读成新的流程图。

> 参考：`references/easyeda-enhanced-schematic-skill` 的引脚扇出工作流、`references/eext-ai-reuse-block-placement` 的确认卡模式，以及 `references/using-easyeda-cli-to-design-pcb-with-ai` 的 CLI 全流程案例。
