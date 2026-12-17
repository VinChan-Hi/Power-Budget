# 电源树建模规范（0.6.0）

这篇文档把“流程图 = 一块板子的电源树”这套建模思想写成可执行规则。它同时用于：

- 内置预算助手的 **Agent 绘图** 模式（系统提示词 `src/flow/agent-prompt.ts`）；
- 外部 Agent 通过 `powerBudgetApplyFlow` 写入流程图；
- `sample/` 示例与人工绘图。

## 1. 目标与边界

用一张有向流程图表达一块板子的功率流与参考地划分：

```text
正极（输入源）→ 变换（电压变化）→ 处理（滤波 / 负载 / PMIC）→ 负极（回流）
↑ 地网络容器（背景参考地标识；Agent 绘图默认必带）
```

- 正极、负极分别对应流程图的开始与结束，决定供电路径的源头与回收点。
- 变换代表电压发生变化的环节；处理代表不改变电压的环节。
- 地网络是后加的背景容器，用来标出节点属于哪个参考地；它不是功率路径的终点。
- 只有电源层连线参与功率计算；信号层连线只表达控制、采集、通信关系。
- 这是电源预算与原理图生成的中间模型，**不是完整的电路网表或电气 DRC**。保护器件、反馈网络等细节由具体器件/原理图或器件说明字段表达。

## 2. 五种节点角色

| role | 含义 | 位置与连接 | 典型示例 | `power` 关注字段 |
| --- | --- | --- | --- | --- |
| `positive` | 电源输入，流程起点 | 一般在上方；无功率输入；至少有一条供电输出 | 5V 输入电源、动力电池、220V AC | `outputVoltage` 必填（明确电压时）；电流/功率/额定/最大值 |
| `convert` | 电压变化处 | 上游输入，下游输出；每条路径需要在这里改变电压 | 3.3V 降压、LDO、Buck/Boost、整流、AC-DC、DC-DC、隔离 LLC、反激、12V 输出 | `outputVoltage`（变换后的电压）、`outputCurrent`、`outputEfficiency`、`ratedPower`、`maxPower`、`lossPower`、`conductionResistance*` |
| `process` | 不改变电压的处理环节；见下节三种模式 | 接在电源路径中；电压继承上级 | 输入滤波、共模电感、采样/检测、MCU 负载、电机驱动、PMIC | `processLoad`、`processOutputEnabled`、`processOutputPower`、`ratedPower`、`maxPower`、`filterRipple` |
| `ground` | 参考地背景容器 | 只做几何包含；**不能**作为 power/signal 连线的端点 | `GND · 3.3V 参考地`、`PGND · 功率地`、`DGND`、`CHASSIS` | 容器本身不需要电源规格；接地电阻用 `groundResistances` |
| `negative` | 回流终点，流程结束 | 一般在底部；接收来自负载端的功率层连线；一般无输出 | 负极回流 | 通常不填电源规格 |

## 3. 处理节点的三种工作方式

处理节点（`process`）由 `power.processLoad` 与 `power.processOutputEnabled` 区分：

### 3.1 滤波 / 检测 / 十字路口（`processLoad: false`）

- 不改变电压，自动继承上级输出电压、电流与功率。
- 自身不消耗“负载功率”，可向后级继续供电，也可以一分多。
- 典型：输入滤波、EMI 滤波、共模电感、TVS/保护、检测电路、分配节点。
- 不要给它填写与上级不同的 `outputVoltage`；纹波可以用 `filterRipple`。

### 3.2 纯负载（`processLoad: true`，`processOutputEnabled: false`，默认）

- 作为负载消耗电能，不再向后级供电；有效输出功率为 0。
- **必须用 power 层单向连线接到 `negative`**，形成 `正极 → … → 负载 → 负极` 的闭环。
- 不能再从该节点引出供电输出。它的负载大小用 `ratedPower` / `maxPower` 表示。
- 典型：单片机电路、电机驱动、传感器板、后级整机负载。

> 说明：当前编辑器的示意电压计算中，处理节点的继承电压字段仍可能显示上级电压；这里的“0V / 不输出”指该纯负载不再向后级提供功率，不能拿它作为后级供电来源。接线规则以本规范与 Agent 自检为准。

### 3.3 PMIC 式“既负载又输出”（`processLoad: true`，`processOutputEnabled: true`）

- 自身是负载（`ratedPower` / `maxPower`），同时向下游提供功率（`processOutputPower`，单位 W）。
- 输出电压仍继承上级；从它引出的多条下游支路使用 `convert` 节点表达各路电压变化（例如 1.8V、1.2V、0.6V）。
- 不能把 `process` 当作升降压转换器；只要一条支路的电压需要变化，就用下游的 `convert`。
- 典型：PMIC 给 MPU 多路供电、电源管理模块既消耗也提供多路二次电源。

## 4. 连线与图层

| layer | 方向 | 用途 |
| --- | --- | --- |
| `power` | 只能 `one-way`（电源层 `two-way` 会被归一为单向） | 功率流：电源→变换/处理→负载→负极 |
| `signal` | `one-way` 或 `two-way` | 控制、采样、通信；不参与功率计算 |

- 主路径从正极向下/向右到达负极；可以分支，但每个纯负载分支都应回到负极。
- 边端点只能是 `role !== ground` 节点且 id 必须存在。
- 可选给信号边加 `signal`：`protocol`、`control`、`acquisition`、`level` 等。
- `edge.geometry` 与 `node.svg` 是编辑器保存的精确外观/布线；人工或 Agent 新建图可以省略，使用自动排版与布线。

## 5. 地网络与“不能把输出接到地”

地网络是 **背景参考域容器**，不是负载，也不是功率箭头或回流终点。

- 手工绘图时地容器可按需省略；但 **Agent 绘图默认每次都必须至少使用一个地网络容器**，即使整个电路只有一种普通地、即使只是简单的 5V→3.3V→STM32 单链，也默认用统一的 `GND · 参考地` 容器包住相关节点。只有用户明确要求本次不要画地网络时，Agent 才可省略。
- 如果存在多个参考地/功率地（如 PGND、GND、DGND、CHASSIS），用 `ground` 容器分别包住属于该接地域的器件/环节，标题建议 `PGND · 功率地`、`GND · 3.3V 参考地`。
- 判断归属于哪个地网络的是**节点矩形与容器矩形是否重叠**（检查器会显示“位于：…”）；容器要确实包围目标节点。一个节点可以同时落入多个重叠容器时显示多个名称。
- **不要从节点向地网络节点画 power 边**。地网络只作为背景容器。
- 输出电源轨（如 12V 输出、3.3V 输出）也不能用接到地节点/容器的箭头表示“接地”；它应作为正常供电节点连到真实负载，或在使用 PMIC/电源模块的语义下作为给后级供电的节点，并用 groundGroups/ground 容器标注其参考地。`sample/03-2400W-ACDC电源树.powerbudget.json` 用一个 2400W 的 `process` 纯负载来代表“输出 12V / 最高 200A”的后级总负载，再连回负极，并在 PGND 容器内标注其参考地。

在 Agent 绘图的 `powerbudget-flow` 方案里，推荐用顶层 `groundGroups` 声明地容器，扩展会按成员节点的位置自动生成 `ground` 背景节点：

```json
{
  "groundGroups": [
    { "id": "gnd-33", "title": "GND · 3.3V 参考地", "nodes": ["ldo33", "mcu"] },
    { "id": "pgnd", "title": "PGND · 功率地", "nodes": ["motor-driver"] }
  ]
}
```

外部 Agent 直接写 `powerBudgetApplyFlow` 的 `graph` 时，需要按实际坐标把 `role: "ground"` 节点放入 `nodes`（`x/y/width/height`），并通过几何包含来表达归属；同样不要连边到 ground。

## 6. 布局与布线约定

- 画布逻辑尺寸 `1920 × 1244`；默认节点尺寸：正极 `105×30`、变换 `135×45`、处理 `135×60`、负极 `105×30`、地网络 `165×90`。
- 建议从上到下排布：正极在上、负极在下；分支横向展开；地容器浮在对应分支外侧，不与其他地或无关分支大面积交叠。
- 节点坐标使用 15 px 栅格；连线锚点按 7.5 px 半格约束。
- 内置 Agent 提案可只写拓扑并设置 `"layout":"auto"`，扩展会自动按拓扑层次排布，按上下/左右相对位置生成正交连线路由，并按 `groundGroups` 生成容器包围盒。

## 7. 电气参数与不确定性

- 效率使用百分数，如 `81` 表示 81%；电压单位 V、电流 A、功率 W、电阻 Ω（`conductionResistanceMilliOhms` 仅表示输入单位偏好）。
- 不要编造器件库 UUID、位号或原理图绑定；这些只能在嘉立创 EDA 中检索/绑定后写入。
- 用户未给出的电流、效率、功率不要伪装成确定值。可省略这些数值，或作为“示例假设”在 `summary` / 正文里明确说明。
- 预算由编辑器按当前参数与拓扑计算，不能把模型写的参数当作实测值。 

## 8. 内置 Agent 绘图协议（摘要）

选择 AI 面板的 **Agent 绘图** 上下文，模型在最终回复结尾输出唯一一个 `powerbudget-flow` 代码块：

```json
{
  "format": "power-budget-flow-proposal",
  "version": 1,
  "title": "方案标题",
  "summary": "一句话说明",
  "layout": "auto",
  "graph": { "nodes": [], "edges": [] },
  "groundGroups": []
}
```

- `graph` 必须是**完整最终图**，不是增量。应用会替换当前画布。
- 节点可含 `id`、`role`、`title`、`description`、`power`，以及可选的 `x/y/width/height`；不要给模型输出的 `svg` 或 `geometry`（扩展会自动排版/布线）。
- 现有图小改时沿用原节点 id、输出完整最终图。扩展会尽量保留同 id 且未改动的绑定、状态、电源规格和外观。
- 回复正文先解释设计；原始 JSON 不会直接显示在气泡正文里，而是显示为可确认的方案卡片。点击 **应用到当前流程图** 后才会应用，非空画布还会再次确认；应用支持一次 Ctrl+Z 撤销。
- 结构错误（非法角色、重复/缺失节点、错边端点等）会阻止应用。建模提醒（例如纯负载未回到负极、PMIC 设了输出功率却未填 outputPower）会显示在卡片中供确认，不会擅自改写用户方案。
- 无法确定关键电压/负载/地划分时，模型应先问澄清问题，不应凭空生成一个伪精确方案。

### 8.1 向用户提问（`powerbudget-question`）

信息不足时，Agent 不输出绘图块，而是在回复末尾输出一个 `powerbudget-question` 代码块：

```json
{
  "format": "power-budget-question",
  "version": 1,
  "id": "input-voltage",
  "question": "主电源的输入电压是多少？",
  "options": [
    { "label": "5V（USB / 适配器）", "description": "常见 5V 直流输入" },
    { "label": "12V 适配器" },
    { "label": "电池供电" }
  ],
  "allowCustom": true,
  "customLabel": "其他电压，手动输入",
  "placeholder": "例如：24V / 48V / 7.4V 锂电池",
  "multiple": false
}
```

- `question` 必填；`options` 可选（字符串或 `{label, description}` 对象）；`allowCustom` 默认 true，文本输入允许用户输入任意回答；`multiple` 默认 false（单选），设为 true 为多选；`id`、`customLabel`、`placeholder` 可选。
- 同一回复中不要同时出现 `powerbudget-question` 与 `powerbudget-flow`：先问清楚，收到用户回答（下一条用户消息）后再绘图。
- 界面把提问块显示为提问卡片。用户勾选选项、在文本框中输入，点击「发送回答」（或文本框按 Enter）后，回答会作为下一条用户消息自动发送给 AI；已回答的卡片会被锁定，重新打开历史时也保持已回答状态。
- 解析失败或缺少 `question`、`options` 非数组等异常会显示在提问卡片中，不发送无效回答。

**地网络默认**：Agent 每次绘图默认必须给出至少一个 `groundGroups`（或 explicit ground）容器；除非用户明确说不要地网络，不能自己为了方便而省略。没有多地域需求时使用统一的 `GND · 参考地` 容器围绕相关节点即可。

## 9. 示例

`sample/` 包含与讨论截图对应的示例。导入方式：**文件 → 导入流程图工程 → 选择 `.powerbudget.json`**（0.6.2 起导入到新的流程图标签槽位，不覆盖当前画布），或直接使用工具栏「案例」菜单。样例为演示布局与参数，实际设计请按器件手册、板级电流和热设计替换数值。

## 10. 待确认的建模取舍

以下是在没有额外信息时采用的保守约定；如果实际板级规范不同，改动时应同步 Agent 提示词与这些文档：

1. 纯负载要求画到负极、且不再向后级供电；旧版手工流程图可能存在没有连回负极的负载，编辑器不会自动改写它。
2. PMIC 式处理节点的 `processOutputPower` 是给下游的总输出功率预算，不按每个下游分支自动求和分摊；多路输出各自用 `convert` 节点并填写目标电压。
3. 地网络容器按矩形几何重叠判定“位于”，不依赖 power 连线；同一节点默认只归一个地，若确有混合参考地可重叠多个容器。
4. 2400W AC-DC 样例是依据截图和常见拓扑做的演示性整理（包含隔离级、辅助电源、控制、多路输出与参考地划分），并不是截图器件的完整 BOM 或经过安规/热设计验证的方案。
