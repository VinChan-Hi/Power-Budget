# PCB 信息与电源线载流估算（1.1.1）

## 界面预览

![PCB 信息（未选中时）](images/1.1.1-pcb-info.png)

![电源层连线载流估算](images/1.1.1-power-wire-trace-width.png)

> 截图为 1.1.1 功能演示（示例数据）；实际数值随电源树、层数、铜厚与温升变化。

## PCB 信息

未选中节点或连线时，右侧流程图树底部显示「PCB 信息」。每个流程图工程独立保存：

| 字段 | 默认 | 可选项 / 规则 |
|---|---|---|
| 板子层数 | 2 | 1、2、4、6、8、10、12、14、16、18、20；只允许 1、2 或偶数层，不允许 3、5 等大于 1 的奇数 |
| 外层铜箔厚度 | 1 oz | 0.5 / 1 / 2 / 3 oz |
| 内层铜箔厚度 | 0.5 oz | 0.5 / 1 / 2 / 3 oz；**仅 4 层及以上显示并参与内层建议** |
| 板材类别 | FR-4 | FPC软板 / FR-4 / 铝基板 / 铜基板 |

板材类别会随工程保存和导出，当前 IPC 拟合计算未按板材做系数修正；它作为工程记录，便于后续热设计或仿真输入。

## 电源线载流估算

点击电源层的连线（`.wire`，layer = `power`）时，连线属性下方显示「电源线载流估算」：

- **流经电流 (A)**：默认从电源树最大需求估算（例如负载 `maxPower / 电压`、变换输入功率 / 上游电压、回流路径由对应负载需求求和），显示为可编辑输入；无足够数据时以 1 A 起步。修改后写入该连线的 `edge.power.currentA`。
- **温升 (°C)**：默认按电流档自动填入，允许手动输入；手动值写入 `edge.power.tempRiseC` 与 `tempRiseManual: true`，之后改电流不会覆盖手动温升。手动温升旁有「恢复默认」，清除手动值后重新按电流档取默认。
- **计算标准**：默认 IPC-2221（保守）；可切 IPC-2152（Brooks & Adam 对 IPC-2152 图表的拟合）。
- **建议线宽 (mil)**：同时给出外层建议、内层建议；内层按 `innerCopperOz` 计算，外层按 `outerCopperOz` 计算。1、2 层板没有内层，内层建议按 0.5 oz 参考值展示并标注「参考」，不参与设计结论。
- 建议值仅作估算，实际走线还应结合过孔、载流降额、铜厚公差、散热条件、板材与工艺能力。

### 温升默认档

按需求约定（边界含上限）：

| 流经电流 | 默认温升 |
|---|---:|
| ≤5 A | 10 °C |
| >5–30 A | 20 °C |
| >30–40 A | 30 °C |
| >40–50 A | 40 °C |
| >50–100 A | 50 °C |
| >100 A | 60 °C |

> 需求中的「30-30A → 30°C」按笔误理解为 30–40 A；「30-50A → 40°C」按 40–50 A 理解，从而使用全部 6 个温升档并保持单调。表是 `src/flow/trace-width.ts` 的 `TEMP_RISE_BANDS` 单一常量，若原意不同只改这里及 `iframe/editor.js` 的 `PB_TEMP_RISE_BANDS` / `PB_TEMP_RISE_HINT`。

## 算法

### IPC-2221（默认，保守）

经典曲线拟合解析式：

```
I = k · ΔT^0.44 · A^0.725
```

- `I`：最大电流（A）
- `ΔT`：允许温升（°C）
- `A`：铜截面积（mil²）
- `k`：外层 `0.048`，内层 `0.024`（旧版标准对内层的降额）

求解 `A` 后：

```
W(mil) = A / (铜厚 oz × 1.378)
```

### IPC-2152（Brooks & Adam 2015 拟合）

KiCad 的 `tracks_width_versus_current_formula.md` 记录了 Brooks 与 Adam 对 IPC-2152 图表数据的拟合式：

```
ΔT = K · I^a · W^b · Th^c
```

- 外层（所有铜重）：`K=215.3, a=2, b=-1.15, c=-1.0`
- 内层（按最接近的标称铜重选系数）：

| 内层铜重 | K | a | b | c |
|---:|---:|---:|---:|---:|
| 0.5 oz | 120 | 2 | -1.10 | -1.52 |
| 1 oz | 200 | 1.9 | -1.10 | -1.52 |
| 2 oz | 300 | 2 | -1.15 | -1.52 |
| 3 oz | 262.5 | 1.9 | -1.15 | -1.52 |

由 `ΔT` 反解：

```
W = (K · I^a · Th^c / ΔT)^(1 / |b|)
```

其中 `Th = 铜厚 oz × 1.378 mil`。IPC-2152 的数据显示内层散热并不像 IPC-2221 旧公式假设的那样差，因此同铜重下内层建议可能接近甚至略小于外层；这是两种标准的差异，不是计算错误。IPC-2152 为图表数据拟合，超出常用范围或极端散热条件下的结果应谨慎使用。

## 建议线宽单位切换（1.1.1）

- 建议线宽默认用 **mil** 显示；点击单位切换的 `mm` 按钮，外层 / 内层数值立即换算为毫米（`1 mil = 0.0254 mm`）。再点 `mil` 可切回。
- 仅转换显示值；`calculateTraceWidths` 的结果、`edge.power` 保存的参数仍是 mil，单位不是每条连线的数据。
- 选择写入编辑器本地设置 `powerBudget.editorSettings.traceWidthUnit`（`mil` 或 `mm`，默认 `mil`），重选连线、切换文档、重新打开编辑器后保持。
- 电流 A、温升 °C、铜厚 oz 与板层数不受此切换影响。

![mil 与 mm 单位切换](images/1.1.1-trace-unit-mm.png)

## 数据与持久化

- `FlowEdge.power`：`{ currentA?, tempRiseC?, tempRiseManual?, standard? }`，保存在连线的 `data-power` 中，跟随 SVG 场景和撤销历史。
- `FlowGraph.meta.pcbInfo`：PCB 信息；在 `pbGraph()`、`normalizeGraph()`、`applyFlowGraph()` 中保留与规范化。
- 流程图工程文件：`document.pcbInfo` 与 `graph.meta.pcbInfo` 同步写入；打开旧工程无该字段时回退默认：2 层 / 外层 1 oz / 内层 0.5 oz / FR-4。
- `applyFlowGraph` 的 Agent 合并会保留已有 `edge.power`，避免 Agent 只改拓扑时丢失人工填写的电流/温升。

## 代码位置

- `src/flow/trace-width.ts`：公式、温升档、PCB/连线参数规范化；由 `src/flow/engine.ts` 再导出。
- `src/flow/host.ts`：新增 `traceWidth` 桥接方法，编辑器通过 `pbRequest('traceWidth', ...)` 调用。
- `iframe/index.html` / `iframe/editor.css` / `iframe/editor.js`：PCB 信息区、电源线属性面板与交互。
- `scripts/trace-width-selftest.ts`：默认值、层数规则、温升边界、IPC-2221/2152 数值与规范化测试。
- `scripts/node-design-ui-test.py`：新增「PCB info + power trace width」UI 回归步骤。

## 参考资料

- IPC-2221 公式与常数：<https://www.lcsc.com/tools/conversion-calculator-pcb-trace-width>、<https://jp.nextpcb.com/blog/pcb-trace-width-calculator-ipc-2221-guide>
- IPC-2152 拟合式与系数：<https://github.com/kicad/kicad-source-mirror/blob/master/pcb_calculator/tracks_width_versus_current_formula.md>
- Douglas G. Brooks, Johannes Adam, “Trace Currents and Temperatures Revisited” (2015)；IPC-2152 *Design Guide for Determining Component Mounting and Interconnect Current Carrying Capacity* (2009)。
