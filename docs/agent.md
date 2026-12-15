# Agent 协作：电源树流程图与原理图

本扩展把「电源树流程图」作为 Agent 与嘉立创 EDA 之间的可控中间层：

1. Agent 画出电源树（正极 → 变换 → 处理 → 负极，地网络分组）；
2. 用户在流程图编辑器里剪枝、加叶、绑定器件；
3. 扩展按流程图逐节点生成原理图，或从原理图回读。

Agent 不需要操作画布，也不需要 DOM，只通过扩展导出函数读写流程图 JSON 即可。

## 数据格式

```jsonc
{
  "nodes": [
    {
      "id": "bat",              // 必填且唯一；省略会生成 flow-<n>
      "role": "positive",       // positive | convert | process | ground | negative
      "title": "24V 电池",       // 显示名
      "x": 60,                  // 0-1040，流程图坐标（px）
      "y": 80,                  // 0-680
      "width": 105,             // 可选，默认由 role 决定
      "height": 30,
      "status": "pending",      // 可选
      "binding": {              // 可选；生成原理图时使用
        "name": "AMS1117-3.3",        // 元件库器件名
        "libraryUuid": "<uuid>",      // 必填（绑定器件时）
        "symbolUuid": "<uuid>",       // 可选，取引脚几何用
        "symbolLibraryUuid": "<uuid>",
        "designator": "U1",           // 留空/写 U? 由 EDA 自动分配
        "vin": "VBUS_24V",            // 输入网络
        "vout": "VOUT_5V",            // 输出网络
        "gndNet": "GND",              // 参考地网络
        "pinIn": "VIN",               // 可选，覆盖自动引脚匹配
        "pinOut": "VOUT",
        "pinGnd": "GND",
        "circuit": {                          // 可选：绑定的原理图电路
          "primitiveIds": ["<id>"],           // 图元 ID，用于定位
          "designators": ["C1", "C2"],        // 位号，便于阅读
          "frames": [{ "primitiveId": "<id>", "x": 100, "y": 200, "width": 400, "height": 300 }],
          "bbox": { "minX": 100, "minY": 200, "maxX": 500, "maxY": 500 },
          "count": 2,
          "schematicName": "Schematic1_1",
          "pageName": "P1",
          "capturedAt": "2026-12-14T03:00:00.000Z"
        }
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
- `convert` / `process` 只有 `binding.name` + `binding.libraryUuid` 同时存在才会放置器件，否则跳过。
- 连线只用于流程图展示与拓扑校验；原理图连通性由 `vin` / `vout` / `gndNet` 决定。
- 坐标超出范围会被夹到 0-1040 / 0-680；节点 id 重复或连线引用不存在的节点会直接报错并指出位置。

### 精确外观与布线（可选）

编辑器导出时会额外带上两个字段，用于像素级还原；Agent 手写流程图时**不需要**填，缺省会按角色画默认形状与正交路由：

- `node.svg`：节点内部 SVG（形状、标题、`meta` 文本、状态标记），导入时原样回填。
- `edge.geometry`：`{ d, from, to, fromLocal, toLocal, fromAxis, toAxis, fromOutward, toOutward, waypoints }`，其中 `d` 是完整路径，`waypoints` 是拐弯折点，`fromLocal` / `toLocal` 是相对节点的锚点。

```json
{
  "nodes": [{ "id": "u1", "role": "convert", "title": "降压 5V", "x": 300, "y": 80,
    "svg": "<path class=\"node-shape\" d=\"...\"/><text class=\"node-title\">降压 5V</text>",
    "binding": { "name": "AMS1117-5.0", "libraryUuid": "<lib>", "vin": "VBUS_24V", "vout": "VOUT_5V", "gndNet": "GND" } }],
  "edges": [{ "id": "c1", "from": "bat", "to": "u1", "direction": "two-way",
    "geometry": { "d": "M 165 105 H 300", "fromLocal": { "x": 0, "y": 15 }, "toLocal": { "x": -60, "y": 0 },
      "fromAxis": "horizontal", "toAxis": "horizontal", "waypoints": [] } }]
}
```

## 完整示例：24V → 5V → 3.3V

```json
{
  "nodes": [
    { "id": "bat", "role": "positive", "title": "24V 电池", "x": 60, "y": 90, "binding": { "vin": "VBUS_24V" } },
    { "id": "buck5", "role": "convert", "title": "降压至 5V", "x": 300, "y": 90,
      "binding": { "name": "AMS1117-5.0", "libraryUuid": "<lib>", "vin": "VBUS_24V", "vout": "VOUT_5V", "gndNet": "GND" } },
    { "id": "mcu", "role": "process", "title": "主控单片机", "x": 560, "y": 90,
      "binding": { "name": "STM32F103C8T6", "libraryUuid": "<lib>", "vin": "VOUT_3V3", "gndNet": "GND" } },
    { "id": "buck33", "role": "convert", "title": "降压至 3.3V", "x": 560, "y": 260,
      "binding": { "name": "AMS1117-3.3", "libraryUuid": "<lib>", "vin": "VOUT_5V", "vout": "VOUT_3V3", "gndNet": "GND" } },
    { "id": "gnd", "role": "ground", "title": "GND · 3.3V 参考地", "x": 560, "y": 420, "binding": { "gndNet": "GND" } },
    { "id": "ret", "role": "negative", "title": "负极回流", "x": 860, "y": 560, "binding": { "gndNet": "GND" } }
  ],
  "edges": [
    { "from": "bat", "to": "buck5" },
    { "from": "buck5", "to": "buck33" },
    { "from": "buck33", "to": "mcu" },
    { "from": "mcu", "to": "gnd" },
    { "from": "gnd", "to": "ret" }
  ]
}
```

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

## 绑定一段原理图电路

节点可以关联原理图里的一段电路：在原理图用矩形工具画框（可同时选中框和器件），选区会记录**图元 ID、位号、矩形框 ID 与包围盒**：

```bash
# 1. 在原理图里画框并选中，然后读取当前选区
lceda-pro invoke ... --fn powerBudgetCaptureSelection
# 返回 { primitiveIds, designators, frames:[{primitiveId,x,y,width,height}], bbox:{minX,minY,maxX,maxY}, count, schematicName, pageName, capturedAt }

# 2. 把选区写进节点的 binding.circuit（通过 powerBudgetApplyFlow merge）
lceda-pro invoke ... --fn powerBudgetApplyFlow \
  --args '{"graph":{"nodes":[{"id":"buck5","role":"convert","title":"降压至 5V","x":300,"y":90,"binding":{"circuit":{"primitiveIds":["..."],"designators":["C1"],"frames":[{"primitiveId":"...","x":100,"y":200,"width":400,"height":300}],"bbox":{"minX":100,"minY":200,"maxX":500,"maxY":500},"count":1}}}],"edges":[]},"mode":"merge"}'

# 3. 定位：打开图页、选中图元，并按矩形框包围盒适应缩放
lceda-pro invoke ... --fn powerBudgetFocusCircuit \
  --args '{"primitiveIds":["..."],"bbox":{"minX":100,"minY":200,"maxX":500,"maxY":500}}'
```

编辑器里对应操作：

- 选中节点 → 参数面板「关联电路」→ **读取 EDA 当前选区** / **定位** / **解除**；
- 面板会用 `renderRegion` 显示矩形区域的只读预览；
- **双击节点**会把浮窗收缩成紧凑栏并跳转到电路（`collapseWindow` + `focusCircuit`）；工具栏「收起」效果相同，点紧凑栏「展开」恢复。Agent 调 `powerBudgetFocusCircuit` 时可传 `hideWindow: true` 改为直接隐藏窗口。
- 紧凑栏「展开」左侧的**绑定按钮**会读取当前原理图选区：有选区时立即展开浮窗并进入“选择目标流程图 + 点节点完成绑定”模式；没有选区时不展开、不改变状态（原 EDA 菜单「绑定选中电路到流程图」入口已移除）。
- 顶部 **电源预算** 菜单下通过 **流程图编辑器** 子项打开编辑器；版本信息在 **编辑器设置 → 关于**。

选区（含矩形框与包围盒）随导出的流程图工程一起保存。

## 生成原理图

```bash
lceda-pro invoke ... --fn powerBudgetGenerate          # 用已保存的流程图
lceda-pro invoke ... --fn powerBudgetGenerate --args '{"graph":{...}}'   # 直接传图
```

生成规则：

- 每个器件节点放一个器件，位号留空时由 EDA 分配；
- 输入/输出/地引脚先引出 150 单位短导线，网络符号放在导线端点（直接贴引脚不成网）；
- 器件写入 `PowerBudgetNodeId` / `PowerBudgetRole` / `PowerBudgetVin` / `PowerBudgetVout` / `PowerBudgetGnd`，供回读；
- 正极/负极/地网络节点只放网络符号。

## 回读与继续编辑

- `powerBudgetSync`：从原理图回读，重建流程图（器件、网络、拓扑）。
- `powerBudgetGetFlow`：读取已保存的流程图与修订号，适合 Agent 在用户剪枝后继续加工。
- `powerBudgetStatus`：返回工程/原理图上下文、节点数、已绑定数、修订号。
- `powerBudgetCaptureSelection` / `powerBudgetFocusCircuit`：读取 / 还原原理图选区。

## 流程图工程文件

**文件 → 导出流程图工程** 生成 `.powerbudget.json`：

```json
{
  "format": "power-budget-flow",
  "version": 1,
  "exportedAt": "2026-12-14T03:00:00.000Z",
  "project": { "projectId": "...", "schematicName": "Schematic1_1", "pageName": "P1" },
  "graph": { "nodes": [], "edges": [] }
}
```

**文件 → 导入流程图工程** 会按 `replace` 写入并刷新画布；导入的内容同样进入扩展存储，修订号递增。

## 推荐协作流程

1. Agent 用 `powerBudgetApplyFlow` 生成初版树（正极 → 多路变换 → 处理 → 负极，地网络分组）。
2. 用户打开流程图编辑器，剪枝、加叶、在面板里绑定器件与网络。
3. 用户点 **生成到原理图**；或 Agent 调 `powerBudgetGenerate`。
4. 用户在原理图里调整后，`powerBudgetSync` 可把改动回读成新的流程图。

> 参考：`references/easyeda-enhanced-schematic-skill` 的引脚扇出工作流、`references/eext-ai-reuse-block-placement` 的确认卡模式，以及 `references/using-easyeda-cli-to-design-pcb-with-ai` 的 CLI 全流程案例。
