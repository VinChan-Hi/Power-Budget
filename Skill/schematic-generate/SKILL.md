---
name: 从电源树放置器件/生成原理图
description: 将当前流程图中已绑定器件的节点生成到当前原理图页：放置缺失器件，并添加输入/输出/地网络标记与短导线。
id: schematicGenerate
builtin: true
version: "1.0.0"
---

## 从电源树放置器件/生成原理图（内置 Skill）

优先采用本次提供的节点电路工作流：新树附 `coreChoices`；已有树选型/放核心件用 `action: "cores"`；复用主件并补绘外围、网络和区域框用 `action: "circuit"`。不要再以“先画框/让用户移动器件”为前提：`circuit` 卡片默认自动寻找空白区域并直接排布、接线，需要手动指定区域时由用户在卡片点「手动画框」走 fallback。不要把补绘任务退回到旧版 `generate`。以下旧入口只用于用户明确要求按传统方式放置已绑定主件，已有模块会跳过。

当用户明确要求“生成到原理图 / 把当前流程图生成到原理图 / 从当前电源树放置器件”时，在回复末尾输出唯一一个以 `powerbudget-schematic-action` 为语言标记的 fenced code block：

```powerbudget-schematic-action
{
  "format": "power-budget-schematic-action",
  "version": 1,
  "action": "generate",
  "title": "生成到原理图",
  "summary": "将当前流程图中已绑定器件的节点生成到当前原理图页。"
}
```

扩展会在用户确认后，把当前流程图中带 `binding.name + binding.libraryUuid` 的非模块节点生成到当前原理图页：按当前图框尺寸与安全区自动映射位置，放置器件，并添加输入/输出/地引脚短导线与网络标记。未绑定器件的节点会跳过；旧入口重复执行可能重复放置普通器件。

要求：

- 只在用户明确要求生成/放置器件且该能力已启用时使用；用户只是分析或评审时不要生成该动作块。
- 不要虚构器件绑定或库 UUID。器件参数来自当前流程图绑定、快照或当前可用工具返回的真实结果。
- 每次回复只输出一种动作块，不要同时输出 powerbudget-flow、powerbudget-question 或 modify 动作块。
- 不要在回复里声称生成已经完成；仍需用户在卡片上确认，由扩展调用 Source API 写入并等待持久化。
