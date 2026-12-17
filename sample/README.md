# Power Budget 6.0 示例流程图

本目录是 Power Budget 6.0 的电源树示例集：5 个 `.powerbudget.json` 覆盖 6 张用户截图，可直接通过编辑器「文件 → 导入流程图工程」导入，也可作为手写/让 Agent 生成流程图时的格式参考。

> **说明**：所有电气参数均为演示用示例值；为了形成完整可算的功率链，部分截图里没有的元素（如 PMIC 的 5 V 输入与后端负载、ACDC 的 220 V 输入功率等）由示例补全，并在正文中注明。参数不代表真实器件选型、安规、热设计或认证结论。

## 文件一览

| 文件 | 对应截图 | 标题 | 演示重点 |
| --- | --- | --- | --- |
| [01-5v-motor-mcu.powerbudget.json](./01-5v-motor-mcu.powerbudget.json) | 图 1 | 5V 电机与单片机供电（示例） | 5 V 双分支：3.3 V 降压 → STM32、5 V → DRV8833；`GND · 3.3V 参考地` 与 `PGND · 功率地` 两个地网络容器 |
| [02-stm32-5v-to-3v3.powerbudget.json](./02-stm32-5v-to-3v3.powerbudget.json) | 图 2 | 5V 转 3.3V 单片机供电（示例） | 最小链路：5 V → 3.3 V（AMS-1117）→ STM32 → 负极回流；单一普通地时不画地网络容器 |
| [03-2400w-acdc.powerbudget.json](./03-2400w-acdc.powerbudget.json) | 图 3 / 图 4（清理后的 2400 W ACDC） | 2400W ACDC 电源树（示例） | 220 V AC → EMI → 整流 → LLC → 输出滤波 → 输出 12 V；反激辅助电源 + STM32G4；TVS 保护；4 个地容器；2 条信号线 |
| [04-pmic-multi-rail.powerbudget.json](./04-pmic-multi-rail.powerbudget.json) | 图 5 | PMIC 多路供电（示例） | PMIC 处理节点「负载兼输出」模式（`processLoad:true` + `processOutputEnabled:true` + `processOutputPower`）驱动 1.8 V / 1.2 V / 0.6 V 三路变换 |
| [05-car-power-tree.powerbudget.json](./05-car-power-tree.powerbudget.json) | 图 6 | 小车电源树（示例） | 原「小车」14 节点实例的便携版：保留标题、描述、功率字段、状态值、信号连线、4 个地容器和原坐标/走线 |

## 导入方法

1. 打开 Power Budget 6.0 流程图编辑器（嘉立创 EDA 专业版：顶部 **电源预算 → 启动电源预算**）。
2. 点击 **文件 → 导入流程图工程**，选择本目录里的 `.powerbudget.json` 文件。
3. 导入会按 `replace` 替换当前流程图（画布为空或建议先另存当前图）；标题取自 `document.title`，视图为 `0 0 1920 1244`。按 `F` 可适应画布。
4. 默认显示**电源图层**；按 `D` 切到**信号图层**（或点图层按钮）可查看信号连线，按 `S` 回到电源层。单击节点可在右侧查看电源特性与功率校验；选中信号层连线可查看 `signal` 属性。
5. 导入不会带入真实工程的原理图绑定，因此「定位 / 联动」不可用；需要保存为本地工程时用 **文件 → 另存为本地文件**。

## 6.0 建模语义速记

### 五种 role

| role | 含义 | 图中示例 |
| --- | --- | --- |
| `positive` | 电源入口，无 power 输入 | `5V输入电源`、`220V AC`、`动力电池` |
| `convert` | 电压变换（整流、LDO、DC-DC、boost/buck、反激等），可带效率/损耗 | `3.3V降压`、`整流`、`隔离式DC-DC`、`1.8V` 等 |
| `process` | 处理节点，分滤波 / 纯负载 / 负载兼输出三种模式 | `EMI滤波`、`单片机电路`、`PMIC`、`输出滤波电路` |
| `ground` | 地网络容器，仅作背景分组，**不是连线端点** | `GND · 3.3V 参考地`、`PGND · 功率地` 等 |
| `negative` | 负极回流，所有功率路径的汇合终点 | `负极回流` |

### `process` 的三种模式

| 模式 | 关键字段 | 语义 |
| --- | --- | --- |
| 滤波 / 直通 | `processLoad:false`（`processOutputEnabled:false`） | 继承上级输出电压、电流、功率和效率，自身只使用 `filterRipple`；起滤波、EMI、输出滤波、汇流等直通作用 |
| 纯负载（sink） | `processLoad:true`、`processOutputEnabled:false` | 本级需求取 `maxPower`（未填则 `ratedPower`）；不向后级供电；**必须终止于 `negative` 负极回流**，不能连到地容器 |
| 负载兼输出（PMIC 型） | `processLoad:true`、`processOutputEnabled:true`、`processOutputPower>0` | 既消耗自身的 `maxPower/ratedPower`，又向后续变换器提供 `processOutputPower` 的供电能力；输出电压继承上级；下级需求不得超过 `processOutputPower` |

补充：`convert` 由 `outputVoltage` / `outputCurrent` / `outputEfficiency` 等描述自身输出能力；`ratedPower` / `maxPower` 为可选的额定/最大功率上限。`positive` 的 `ratedPower` / `maxPower` 省略时按 `outputVoltage × outputCurrent` 推算。功率联动只读取 `layer:"power"` 的连线，并按 `from → to` 单向计算。

### 地网络容器（6.0 重点）

- 只有一个普通参考地时**可以省略**地容器（示例 02、04 即如此）；存在多个不同地域（GND / PGND / DGND / CHASSIS 等）时，用 `ground` 节点把相关节点圈起来。
- 容器标题建议用 `网络名 · 说明` 形式，如 `GND · 3.3V 参考地`、`PGND · 功率地`；编辑器取 `·` 之前的名称作为「位于」显示的的网络名。
- **地容器不能作为电源/信号连线的端点**：本目录所有样例都没有任何连到 `ground` 的边。
- 归属关系是几何判定（节点矩形与容器矩形重叠）；请把节点完整放进容器、并避免容器盖住无关节点。样例中所有预期成员均在容器内且留有 ≥15 px 内边距。
- 6.0 的功率路径统一由负载/功率节点经电源层边汇入 `negative`；`ground` 只负责给节点标注参考地，不再用 `PGND → 负极回流` 之类的连线表达地回流（图 3/4 的旧草稿正是这样接的，清理版已去掉）。
- 示例 03 的域划分：`CHASSIS · 机壳地`（EMI 滤波、TVS 保护）、`GND · 一次侧参考地`（整流、隔离式 DC-DC）、`PGND · 功率地`（输出滤波电路、输出 12 V）、`DGND · 数字地`（反激降压、单片机控制）。隔离式 DC-DC 跨隔离边界，示例按原边归入 `GND · 一次侧参考地`，实际工程可按原/副边拆分。

### 图层与方向

- `power` 层：**只能单向**（`direction:"one-way"`）；功率预算只读这一层。
- `signal` 层：可单向或双向；可带 `signal`（`protocol` / `control` / `acquisition` / `level`）。示例 03、05 含信号线（控制 PWM、ADC 采样等），切到信号层可见。
- 示例文档 `activeLayer` 均为 `power`。在电源层视图下，非当前层连线按编辑器规则绘制在地容器和节点下方，属正常现象。

### 文件与外形

- 每个文件都使用 6.0 导出封装：`format:"power-budget-flow"`、`version:2`、`document`（`title` / `viewBox` / `activeLayer` / `grid` / `snap`，**无 boardBinding**）与 `graph`。
- 所有样例**不含 `svg` 与 `binding`**；转换/处理节点的型号、说明放在 `description` 中（编辑器显示为节点第二行 meta）。
- 为贴近截图的自上而下/分支版式，样例的每条边都带一份精简 `geometry`（`d`、`waypoints`、端点局部坐标、`fromAxis`/`toAxis`、`fromOutward`/`toOutward`）。`geometry` 在格式里是可选的；从零手写流程图时省略它，编辑器会使用默认端口连线。若要改变布局，直接拖动节点/折点即可，或删除 `geometry` 让编辑器重新生成。
- 画布 1920×1244；节点坐标在 15 px 栅格上，示例 01–04 的连线锚点/折点在 7.5 px 半格上。`05-car-power-tree` 保留原文件的旧版 `geometry`（其锚点/折点来自旧版本，不完全在半格上），但节点坐标、容器位置仍全部在原 15 px 栅格内。

## 各示例说明

### 01 · 图 1：5V 电机 + 单片机双分支（两个地容器）

- 电源树：`5V输入电源` → `3.3V降压`（AMS-1117）→ `单片机电路`（STM32）；`5V输入电源` → `电机驱动`（DRV8833）；两个处理负载都接到 `负极回流`。
- 地容器：`GND · 3.3V 参考地` 完整包住 `3.3V降压` 与 `单片机电路`；`PGND · 功率地` 完整包住 `电机驱动`；两个容器不重叠，`负极回流` 在容器之外。没有任何电源/信号线连到容器。
- 模式：`单片机电路`、`电机驱动` 均为 `processLoad:true`、`processOutputEnabled:false`（纯负载，流向负极回流）；`3.3V降压` 为 convert，输出 3.3 V。`AMS-1117` / `STM32` / `DRV8833` 是第二行 `description`（节点标题仍取自截图）。
- 示例参数：5 V / 3 A（额定 12 W、最大 15 W）；LDO 3.3 V / 0.8 A、效率 66%、额定 2.0 W / 最大 2.64 W；STM32 最大 0.6 W、DRV8833 最大 6 W。按编辑器口径源端约 6.91 W、回流约 1.38 A。

### 02 · 图 2：5 V → 3.3 V → STM32 最小链路

- `5V输入电源` → `3.3V降压`（AMS-1117）→ `单片机电路`（STM32）→ `负极回流`，一条直线自上而下。
- 只有单一普通参考地，按 6.0 约定**不画地容器**（节点「位于」显示 `—` 是预期结果）。
- 示例参数：5 V / 1 A；LDO 3.3 V / 0.8 A、效率 66%、额定 2.0 W / 最大 2.64 W；STM32 最大 0.8 W。源端约 1.21 W、回流约 0.24 A。

### 03 · 图 3 / 图 4：清理后的 2400 W ACDC

这份是图 3 / 图 4 草稿的**清理合并版**（不再保留有接地错误的旧草稿）：

- 主功率链：`220V AC` → `EMI滤波`（滤波）→ `整流`（310 V 母线）→ `隔离式DC-DC`（LLC 拓扑）→ `输出滤波电路`（滤波）→ `输出12V`（最高 200 A）→ `负极回流`。
- 辅助/保护分支：`EMI滤波` → `TVS保护` → `负极回流`；`整流` → `反激降压`（AC-DC，3.3 V 辅助）→ `单片机控制`（STM32G4）→ `负极回流`。
- **修正旧草稿的接地错误**：旧稿把 `输出12V` 连到 `PGND`、把 `PGND` / `DGND` / `GND` 当作末端连到 `负极回流`。6.0 中这些改成地容器：`输出12V` 不再接地，而是建模为 **处理·纯负载**（`processLoad:true`、`processOutputEnabled:false`、`maxPower:2400`，`最高200A · 2400W`），由 `输出滤波电路` 馈入、汇入 `负极回流`；其 12 V 由上级继承，2400 W ÷ 12 V = 200 A，回流约 200.24 A。若希望把「输出 12 V」当母线，可将其改为 `convert` 并新增一个负载节点。
- 地容器（4 个）：`CHASSIS · 机壳地` = EMI滤波 + TVS保护；`GND · 一次侧参考地` = 整流 + 隔离式DC-DC；`PGND · 功率地` = 输出滤波电路 + 输出12V；`DGND · 数字地` = 反激降压 + 单片机控制。`负极回流` 在容器之外。`TVS保护` 是保护支路（纯负载、正常 0 W），从 EMI 接到负极回流，不再接到地容器。
- 信号层（切 `D` 查看）：`单片机控制 → 隔离式DC-DC`（`control:"pwm"`、`level:3.3`）；`输出12V → 单片机控制`（`acquisition:"adc"`、`level:3.3`，输出采样反馈）。
- 示例参数（含 220 V 输入为例）：AC 220 V 以等效 220 V / 16 A 参与预算（额定 3000 W、最大 3300 W，未建模频率/功率因数）；整流 310 V / 10 A、效率 98%；LLC 12 V / 220 A、效率 94%、额定 2600 W / 最大 2640 W；反激 3.3 V / 0.4 A、效率 78%；STM32G4 最大 0.8 W；`输出12V` 负载 2400 W。源端合计约 2606.34 W ≤ 额定 3000 W，回流约 200.24 A。
- 布局备注：`输出12V → 单片机控制` 的采样信号在 `(1387.5, 960)` 与一条功率线交叉（仅图形交叉，无连接）；如需完全零交叉可把该信号改为沿画布外侧走线。

### 04 · 图 5：PMIC 三路输出（负载兼输出模式）

图 5 原图只有 PMIC 与 1.8 V / 1.2 V / 0.6 V 三路输出。为形成闭环预算，本示例**补全**了：5 V 输入电源、三路示例负载（DDR 内存 / MPU 内核 / NPU 加速核）和 `负极回流`；新增部分在标题/描述中均标为「示例」。

- `PMIC`：`processLoad:true`、`processOutputEnabled:true`、`processOutputPower:6`（W，向下级供电能力），自身 `ratedPower:0.4` / `maxPower:0.6`（PMIC 自身损耗）；`description:"给MPU供电"`。三路输出分别从 PMIC 左、下、右端口引出。
- 三路变换：`1.8V`（1.8 V / 1.0 A、效率 90%、额定/最大 1.8 W）→ `DDR 内存`（最大 1.0 W）；`1.2V`（1.2 V / 2.0 A、效率 88%、额定/最大 2.4 W）→ `MPU 内核`（最大 1.8 W）；`0.6V`（0.6 V / 2.0 A、效率 85%、额定/最大 1.2 W）→ `NPU 加速核`（最大 0.8 W）。三个负载均为 `processLoad:true`、`processOutputEnabled:false`，分别汇入 `负极回流`。
- 示例参数：源 `5V输入电源` 5 V / 2.5 A（额定 10 W、最大 12.5 W）；PMIC 下级需求约 4.10 W ≤ `processOutputPower` 6 W；PMIC 自身 0.6 W 后总需求约 4.70 W，源端约 4.70 W；回流约 3.39 A。只有单一普通地，故不画地容器。

### 05 · 图 6：原「小车」14 节点实例（便携版）

- 来自 Documents 中原「小车」文件：**14 个节点、14 条连线**（12 条 power + 2 条 signal）、4 个地容器、全部标题/描述/功率字段/状态、节点坐标与地容器位置、原连线 `geometry` 均保留；标题改为 `小车电源树（示例）`。
- 已去除：`document.boardBinding`、所有节点的 `binding`（含 `circuit` / 图元 ID）、`svg`、真实 `projectId` / 原理图名等工程信息；`project` 改为示例占位。
- 节点状态：`node-10`（电机驱动）为 `status:"complete"`，其余为 `pending`。**说明**：当前产品的状态圆点只在节点绑定原理图电路后显示；本示例去掉了全部真实绑定，所以导入后不会看到状态点（这是预期行为）。`status` 字段已保留，重新绑定后 `node-10` 会显示为「通过」。
- 信号连线：`connection-14` 为 `主控单片机 → 电机驱动`（`signal:{control:"pwm",level:3.3}`）；`connection-15` 为 `上位机 → 主控单片机`（signal 层单向，无附加 signal 属性）。切到信号层查看。
- 功率数值原样保留（含 `防反接保护` 的 20 mΩ 导通电阻模式、`node-10` 的 `processOutputPower:5`——其 `processOutputEnabled:false`，按纯负载计，不向后级供电）。按示例参数源端合计约 33.53 W ≤ 额定 35 W / 最大 42 W；回流约 5.39 A。
- 布局：保留原坐标与原走线（旧版 `geometry`，其端点未按 7.5 px 半格重新吸附）；因不含 `svg`，节点标题/描述由编辑器按默认样式绘制，与截图在文字位置、个别长描述宽度上可能略有差异。原图中地容器标题与部分连线有交叠，本示例保持原样（如需清理可拖动节点或重设容器）。地容器位置与成员：`DGND · 5 V 参考地`（node-8、node-9）、`PGND · 功率地`（node-10）、`GND · 3.3 V 参考地`（node-11、node-12）、`CHASSIS · 机壳地`（node-13）。

## 校验

本目录附带零依赖校验脚本 [`validate.py`](./validate.py)（Python 3.8+）：

```powershell
cd sample
python validate.py
```

脚本会检查：JSON 可解析、`format/version`、节点 id 唯一、边端点存在且无自环/重复、power 层单向、signal 层方向合法、没有任何连线端点落在地网络上、节点/容器/连线在 1920×1244 画布内、节点坐标 15 px 栅格、连线 `geometry` 与编辑器 `connectionPathData()` 复算一致且锚点落在节点边界、连线路由（中间段）不穿过任何普通节点、地容器完整包住预期成员（≥10 px 内边距）且不覆盖无关节点/容器、普通节点互不重叠，以及各 `process` 模式、正负极连接、功率层无环等语义约束。`05-car-power-tree` 的旧版 `geometry` 端点允许 1.5 px 容差、不强制半格（已在脚本中注明）。

本次自检结果：**5 个文件全部通过，0 errors**。

| 文件 | 节点 | 连线（power / signal） | 地容器 | 连线交叉 |
| --- | --- | --- | --- | --- |
| 01-5v-motor-mcu | 7 | 5 / 0 | 2 | 0 |
| 02-stm32-5v-to-3v3 | 4 | 3 / 0 | 0 | 0 |
| 03-2400w-acdc | 14 | 11 / 2 | 4 | 1（信号与功率线，仅图形交叉） |
| 04-pmic-multi-rail | 9 | 10 / 0 | 0 | 0 |
| 05-car-power-tree | 14 | 12 / 2 | 4 | 11（沿用原文件走线） |

> 若你修改了示例（尤其增删地容器成员或改节点 id），请同步更新 `validate.py` 中的 `EXPECTED_GROUNDS` / `EXPECTED_NODE_COUNTS` 期望表后重新运行。

## 其他说明

- 示例主要用于演示 6.0 的建模语义与导入效果，不是可直接投板的真实电源设计；实际使用时请用真实规格替换 `power` 数值并核对器件额定值、降额与安规。
- 03 的 220 V AC 在预算工具中以等效 220 V 直流值参与计算；工具不建模频率、谐波、功率因数与瞬态钳位能量，TVS 支路按正常 0 W 处理。
- 示例 03 的 `隔离式DC-DC`、`TVS保护`、`输出12V` 等节点的模式与域归属是示例性解释，可结合真实原理图调整（例如拆出原/副边、把输出 12 V 改为 `convert` + 负载等）。
- 除本目录外，`sample/` 不修改仓库其他文件；本目录内文件可整体拷贝、分享或作为模板复制。
