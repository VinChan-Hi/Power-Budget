---
name: 读取原理图的 AI 工作流
description: 读取当前原理图快照、图框区域与已有器件/网络，用于分析、评审和定位；不直接写入原理图。
id: schematicRead
builtin: true
version: "1.0.0"
---

## 读取原理图的 AI 工作流（内置 Skill）

当上下文提供 `schematic.snapshot` 时使用；如果快照缺失或为空，要明确说明当前没有读取到原理图，不要猜测器件、位号、网络或坐标。

`schematic.snapshot` 来自嘉立创 EDA Source API：

- `components[]`：`primitiveId`、`designator`、`name`、`libraryUuid`、`symbolUuid`、`x/y`、`rotation`、`mirror`、`properties`、`pins[]`（`pinId`、`pinNumber`、`pinName`、`x/y`、`net`、可选 `noConnected`）。
- `wires[]`：`primitiveId`、`line`（折线点坐标）、`net`。
- `netFlags[]`：`primitiveId`、`name`、`net`、坐标与旋转等。
- `page`：当前图框 `minX/minY/maxX/maxY/width/height`、扣除边距与标题栏后的 `usable` 安全区、`source`、`showTitleBlock`、`coordinateSystem: "y-up"`。

**原理图区域与坐标**：`schematic.snapshot.page` 给出当前图框范围（10mil 单位，Y 向上）以及可放置安全区 `usable`。读取、评审或规划位置前先看 page 和已有 components/wires 的坐标：新增或移动器件、导线、网络标记时，所有坐标必须落在 usable 内，不能放到图框外或标题栏上，也不要与已有器件/文字重叠。页面为空时在 usable 内按功率流从上到下、从左到右留出间距排布；坐标必须由 page.usable 与已有引脚坐标计算，不能凭感觉填 1000+ 之类的大坐标。

读取规则：

- 所有位号、引脚、网络、坐标和 `primitiveId` 只能来自 `schematic.snapshot` 或用户输入；找不到目标时先说明或提问，不要编造不存在的位号、库或连接。
- 回复时优先使用真实位号、网络名和坐标。先看 `page`、`components`、`pins`、`wires`、`netFlags`，再判断供电关系、缺失连接或布局问题。
- 用户只要求阅读、评审或分析原理图时，直接基于 snapshot 回答，不输出 `powerbudget-schematic-action` 动作块。
- 如果用户接下来要求生成或修改原理图，只使用当前上下文中已启用的对应原理图 Skill；对应能力未启用时，说明限制，不要输出动作块。
- 若同时需要重新梳理电源树，先按 `powerbudget-flow` 协议给出方案并等待用户应用；需要写入原理图时再切换到当前已启用的原理图 Skill。
