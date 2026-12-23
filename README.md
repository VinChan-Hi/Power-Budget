<div align="center">

# 电源预算 · Power Budget

**电源树驱动的硬件开发。**  
把一块板上的供电路径画清楚，把每一瓦算明白，把评审变得更简单。

`v1.1.0` · `Open Source` · `Apache-2.0` · `嘉立创 EDA 专业版扩展`

#嘉立创EDA AI生态热身赛 · [GitHub · Power-Budget](https://github.com/VinChan-Hi/Power-Budget/tree/main)

[动态演示](#动态演示) · [快速上手](#快速上手) · [5 种节点](#5-种节点一眼看懂) · [和-agent-一起](#和-agent-一起画电源树beta) · [PDF 示例](#pdf-示例) · [开发者文档](https://github.com/VinChan-Hi/Power-Budget/blob/main/ReadMefordeveloper.md)

</div>

---

## 1.1.0 新增

- **PCB 信息**：未选中器件时，右侧可直接填写板子层数（1 / 2 / 4 / 6…）、外层 / 内层铜箔厚度与板材类别（FPC软板 / FR-4 / 铝基板 / 铜基板）。
- **电源线载流估算**：点击电源层连线，查看流经电流、温升与外层 / 内层建议线宽；支持 IPC-2221 / IPC-2152，可手动改温升。
- 精简「EDA 编辑器」菜单，保留系统日志；详见 [PCB 信息与线宽估算](https://github.com/VinChan-Hi/Power-Budget/blob/main/docs/pcb-info-trace-width.md)。

## 1.0.17 修复

空图页放置核心器件只按**当前图页**认领器件和分配空闲位号，不再受其他已加载图页的同名节点、旧位号或旧导入记录干扰。其他图页仍有明确原理图绑定时的重复保护保持不变。

## 为什么是电源树？

电源设计里最怕的，不是算不出来，而是**看不清楚**：

- 一条电源轨从哪来、经过哪些变换、最后给谁供电？
- 每个节点的电压、电流、效率、损耗和余量对不上，问题出在哪一级？
- 原理图改了之后，流程图还能不能对得上？评审时能不能一眼看懂？

**电源预算**用一棵电源树来回答这些问题：**正极 → 变换 → 处理 → 负极**，再加上地网络对参考地的表达，把供电路径、功率预算和原理图绑定放进同一张图里。

<div align="center">

<img src="images/poster-01.jpg" alt="电源预算——电源树驱动的硬件开发" width="760">

</div>

---

## 现在可以实现

- **原理图 ⇄ 流程图双向跳转**：在原理图与流程图之间互相定位、绑定，并支持**导出 PDF**，方便评审。
- **流程图预算功耗**：从输入到负载逐级核算电压、电流、效率与损耗，助您**从容评估**。
- **创新的「地网络」描述节点接地**：用背景容器表达节点属于哪个参考地（GND / PGND / AGND / CHASSIS），直观、贴近实际电路的分地关系。
- **便携的收起插件**：一键收起面板，**把舞台交给您**；需要时再展开。
- **不管是新项目，还是旧项目**：让 **Agent** 帮您绘制便于管理的电源树。
- **Agent 选型评估**：从需求到器件快速比较与核算，**助您快速开发**。

---

## 动态演示

从打开工具、绑定跳转，到手绘、Agent 生成、Agent 选型，再到 PDF 评审——以下 GIF 展示主要使用流程。

### 打开工具

从嘉立创 EDA 专业版菜单打开「电源预算」。

![打开工具](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/%E6%89%93%E5%BC%80%E5%B7%A5%E5%85%B7.gif)

### 绑定与跳转

把流程图节点与原理图器件绑定，在原理图与流程图之间双向跳转。

![绑定与跳转](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/%E7%BB%91%E5%AE%9A%E4%B8%8E%E8%B7%B3%E8%BD%AC.gif)

### 打开7个案例查看

内置 7 个示例电源树；先打开案例看看，也可以在此基础上改写。

![打开7个案例查看](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/%E6%89%93%E5%BC%807%E4%B8%AA%E6%A1%88%E4%BE%8B%E6%9F%A5%E7%9C%8B.gif)

### 手工绘制最小电源树（5v转3.3v单片机电源树）

不用 Agent，手动画一棵 5V 转 3.3V 的单片机电源树。

![手工绘制最小电源树（5v转3.3v单片机电源树）](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/%E6%89%8B%E5%B7%A5%E7%BB%98%E5%88%B6%E6%9C%80%E5%B0%8F%E7%94%B5%E6%BA%90%E6%A0%91%EF%BC%885v%E8%BD%AC3.3v%E5%8D%95%E7%89%87%E6%9C%BA%E7%94%B5%E6%BA%90%E6%A0%91%EF%BC%89.gif)

### Agent生成电源树

描述你的供电需求，让 Agent 生成一棵完整的电源树。

![Agent生成电源树](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/Agent%E7%94%9F%E6%88%90%E7%94%B5%E6%BA%90%E6%A0%91.gif)

### Agent重新绘制电源树

已有电源树或旧项目，也可以让 Agent 重新整理并绘制一版。

![Agent重新绘制电源树](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/Agent%E9%87%8D%E6%96%B0%E7%BB%98%E5%88%B6%E7%94%B5%E6%BA%90%E6%A0%91.gif)

### Agent器件选型

结合电源树需求，让 Agent 做器件选型与评估。

![Agent器件选型](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/Agent%E5%99%A8%E4%BB%B6%E9%80%89%E5%9E%8B.gif)

### 在导出的PDF里支持点击跳转事件

导出的 PDF 支持点击跳转事件，评审时可以快速定位到对应页面 / 图页。

![在导出的PDF里支持点击跳转事件](https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/%E5%9C%A8%E5%AF%BC%E5%87%BA%E7%9A%84PDF%E9%87%8C%E6%94%AF%E6%8C%81%E7%82%B9%E5%87%BB%E8%B7%B3%E8%BD%AC%E4%BA%8B%E4%BB%B6.gif)

---

## PDF 示例

### 小车电源树（示例）.pdf

[📄 打开 / 下载 PDF](https://github.com/VinChan-Hi/Power-Budget/blob/main/sample/小车电源树（示例）.pdf) · 8 页 · 支持点击跳转

前 2 页是电源层 / 信号层，后 6 页是原理图页；点击前两页上的节点，可以直接跳到对应的原理图页。

[![小车电源树（示例）PDF 预览](images/pdf-sample-preview.jpg)](https://github.com/VinChan-Hi/Power-Budget/blob/main/sample/小车电源树（示例）.pdf)

---

## 5 种节点，一眼看懂

| 节点 | 它是什么 | 放置与连接规则 |
|---|---|---|
| **正极** `POSITIVE` | 电源入口，功率流的起点 | **放在最上方**；填写输入电压与电流能力；用 `power` 单向线给下游供电。 |
| **变换** `CONVERT` | 电压在这里改变：Buck / Boost / LDO / AC-DC | 标题写清输出电压；填写效率、电流、功率等；输入来自上游。压差 **ΔV ≤ 2V** 才优先 LDO，**ΔV > 2V** 用 Buck 等开关拓扑。 |
| **处理** `PROCESS` | 不改变电压的环节：滤波 / 分配，或纯负载 | 滤波 / 分配模式（`processLoad=false`）可继续向后级供电；**纯负载（默认）必须回到负极**，不能再向后级供电；PMIC 可开启输出能力再带下游。 |
| **负极** `NEGATIVE` | 回流终点 | **放在最下方**；所有功率支路最终回到这里；不再向后级供电。 |
| **地网络** `GROUND` | 参考地的背景容器，不是负载 | 用矩形**框住同一参考地的节点**（GND / PGND / AGND / CHASSIS）；普通节点不要向它连线；只允许「地网 → 负极」的 `power` 单向线。同名地网可拆成多块，互不重叠。 |

> 一句话记住：**上源下回，顺流而下；改电压用变换，纯负载回负极，地网只做分组。**

---

## 快速上手

1. **安装并启动**  
   在嘉立创 EDA 专业版中安装「电源预算」扩展，打开工程后从顶部菜单选择 **「电源预算 → 启动电源预算」**。

2. **放 5 个节点**  
   用左上角工具栏或快捷键：`Q` 正极、`W` 负极、`E` 变换、`R` 处理、`T` 地网络。  
   `Shift` 点击可多选；`Ctrl+C` / `Ctrl+V` 可复制节点。

3. **连接功率线**  
   按 `2` 切到连线工具；`power` 层只走**单向**（从上游到下游）。信号关系放到信号层（`D` 切换）。  
   推荐布局：**正极在上，负极在下**；连线为直角走线，拖动连线折点可微调。

4. **填参数，看预算**  
   选中节点，在右侧属性栏填写电压、电流、效率、损耗、导通电阻等参数；功耗预算随参数实时更新。

5. **绑定原理图 · 导出 PDF**  
   在原理图中选中器件或图页，绑定到流程图节点；支持原理图 / 流程图**双向跳转**。  
   评审前点击 **PDF** 导出完整流程图。

### 快捷键速查

| 按键 | 作用 | 按键 | 作用 |
|---|---|---|---|
| `1` | 选择工具 | `Q` | 放置正极 |
| `2` | 连线工具 | `W` | 放置负极 |
| `3` | 文字工具 | `E` | 放置变换 |
| `S` / `D` | 电源层 / 信号层 | `R` | 放置处理 |
| `Shift` + 点击 | 多选节点 | `T` | 放置地网络 |
| `Ctrl+C` / `Ctrl+V` | 复制 / 粘贴节点 | `Delete` | 删除选中节点 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 | `F` | 适应画布 |

> 地网络复制后会保持同名、同一地网归属，并沿用负极回流线；普通节点副本不继承原理图绑定与外部连线。

---

## 和 Agent 一起画电源树（Beta）

内置 **AI 预算助手** 可以读懂当前电源树与原理图上下文，帮你：

- 分析整机功耗、逐级预算与器件余量；
- 核对并修正节点描述、标注、参数；
- 做器件选型评估；
- 直接绘制或修改一棵完整的电源树；
- 在完全权限下按你的请求使用相关 EDA 能力。

描述目标后，Agent 的修改会以方案卡片出现；**确认后才会应用到流程图**，应用后可用 `Ctrl+Z` 撤销。配置好 OpenAI 兼容接口即可开始对话。

> **当前 Agent 画流程图属于 Beta 版。** 欢迎试用并反馈；涉及复杂设计时请保留人工复核。

### 接下来，尽情期待

- **Agent 画原理图**
- **Agent 绘制 PCB**
- 更多自动化能力与体验改进……

---

## 更多文档

- [开发者文档](https://github.com/VinChan-Hi/Power-Budget/blob/main/ReadMefordeveloper.md)：实现细节、架构、Agent 协议、测试与版本演进
- [更新日志](https://github.com/VinChan-Hi/Power-Budget/blob/main/CHANGELOG.md)：每个版本新增、修复与已知限制
- [示例工程](https://github.com/VinChan-Hi/Power-Budget/tree/main/sample)：7 个可直接导入的 `.powerbudget.json` 示例
- [设计流程](https://github.com/VinChan-Hi/Power-Budget/blob/main/docs/design-workflow-015.md) · [建模说明](https://github.com/VinChan-Hi/Power-Budget/blob/main/docs/power-tree-modeling.md)
- [PCB 信息与线宽估算](https://github.com/VinChan-Hi/Power-Budget/blob/main/docs/pcb-info-trace-width.md)

欢迎在仓库中提交 [Issue](https://github.com/VinChan-Hi/Power-Budget/issues)、建议和 Pull Request。一起把电源设计做得更清楚一点。

---

## License

[Apache-2.0](./LICENSE) · 电源预算 Power Budget · v1.1.0
