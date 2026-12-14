# 电源预算

嘉立创 EDA 专业版扩展工程，目标是用可读、可控的电源流程图辅助原理图设计。

## 设计目标

以电源从正极流向负极为主线，将电路拆分为可单独描述输入/输出规格的节点：

- **正极**：电源入口。
- **变换**：电压变换节点，例如 DC-DC 或 AC-DC，用于升压或降压。
- **处理**：信号处理节点，例如单片机、滤波电路。
- **地网络**：作为背景网络，标识变换和处理节点使用的参考地。
- **负极**：电源回流终点。

项目希望根据各节点的输入、输出规格生成对应原理图，让设计过程更可审查，而不是黑盒式生成。

## 界面与快捷键

当前扩展已包含流程图编辑器的界面：AGV 电源树示例、流程图标签、节点放置、连线、图层切换、参数检查器和 AI 对话面板。未选中节点时，检查器按正极、变换、处理、地网络、负极分组显示节点；树中单击节点可在画布上选中并以青色高亮，双击或直接单击画布节点可打开参数面板。新建空白流程图显示白色网格画布。0.3.x 已接入原理图生成与回读，并把流程图快照保存在扩展配置里；AI 面板仍未连接模型服务。

新建节点按 15 px 栅格定义尺寸：正极 7×2、变换 9×3、处理 9×4、负极 7×2、地网络 11×6。放置节点时显示 40% 透明的鼠标跟随预览；正极、变换、处理和负极分别使用开始、判断、处理和结束形状；地网络是半透明容器，可拖动右下角按栅格调整大小，且只允许与负极节点连线，普通内部节点仍可互相连线。连线端点贴合节点轮廓，开始和目标端点均沿节点边缘按 7.5 px 半格栅吸附；连线工具悬停节点时显示圆形吸附预览，路径为水平/垂直折线；信号图层连线与电源图层同色且均为实线。单击连线可在检查器中修改图层或方向并删除；移动节点时，相关连线端点随节点移动并保持栅格路由。

标签宽度为 134 px，可通过左右箭头滚动。快捷键 `1` / `2` / `3` 分别切换选择、连线和文本工具；`Q` / `W` / `E` / `R` / `T` 分别进入正极、变换、处理、负极和地网络的放置模式；`S` / `D` 分别切换电源图层和信号图层；**`（反引号，数字 1 左边的键）切换连线方向（单向 ↔ 双向）**。连线可选单向或双向：点击起始节点边缘后，在画布上点击添加折点，点击目标节点完成；按 Esc 或切换工具会取消未完成连线。地网络仅允许与负极连线。滚轮缩放，Ctrl+滚轮慢速缩放，Shift/Alt+滚轮分别纵向/横向平移；Tab 或 F 适应画布。按住右键拖动可平移画布，即使指针位于节点上；不拖动的右键单击节点仍可打开重命名、状态和删除菜单。Ctrl+Z / Ctrl+Shift+Z 撤销/重做；图层眼睛默认处于显示状态，点击切换非选中图层显隐；浮窗仅保留 EDA 收起按钮，不提供最大化入口。

## 0.3.x 新增：电源树与原理图双向绑定

流程图不再只是界面原型，而是可以真正操作嘉立创 EDA 原理图：

- **流程图 → 原理图**：为每个已绑定器件的节点放置器件，并按「引脚 → 短导线 → 网络符号」的方式把输入、输出、地接成网络。器件上会写入 `PowerBudgetNodeId` / `PowerBudgetRole` / `PowerBudgetVin` / `PowerBudgetVout` / `PowerBudgetGnd` 属性。
- **原理图 → 流程图**：按上述属性回读器件，结合网表的引脚网络重建节点、连线与正极/负极/地网络，画布布局同步回流程图。
- **元件库检索**：在联动面板里搜索嘉立创器件库，选中节点后一键绑定器件；位号留空由 EDA 自动分配。
- **Agent 协作**：Agent 可以先用 `powerBudgetApplyFlow` 画好电源树，你在编辑器里剪枝、加叶、绑定器件，再一键生成原理图。

### 生成规则

1. 只有绑定了器件（`libraryUuid` + `name`）的变换/处理节点才会放置器件；未绑定的节点计入「跳过」。
2. 输入/输出/地引脚按名称与所在边自动匹配（`VIN/IN/VI/VCC`、`VOUT/OUT/VO`、`GND/VSS/0V`），也可在绑定信息里显式指定引脚名。
3. 每根引脚先引出一段 150 单位导线，网络符号必须放在导线端点上才会成网——这是实测确认的 EDA 行为，直接贴引脚不会连通。
4. 流程图坐标按 1:6 映射到原理图坐标（10 mil 单位），每个节点独立生成，互不覆盖。
5. 流程图快照按工程保存在扩展用户配置里，带修订号；Agent 写入后编辑器会提示载入。

### 使用步骤

1. 在嘉立创 EDA 专业版打开工程，进入原理图。
2. 菜单 **电源预算 → 流程图编辑器**。
3. 点击工具栏 **EDA 联动**，面板会显示当前工程/原理图/图页。
4. 选中节点 → 在「元件库检索」里搜索并点击器件完成绑定 → 填写输入/输出/地网络。
5. 点击 **生成到原理图**；需要回读时点击 **从原理图同步**。
6. Agent 写入流程图后，面板的 **载入 Agent 流程图** 会变为「有更新」，点击即可载入（空白画布会自动载入）。

## Agent 绘制电源树

Agent 只需产出流程图 JSON，通过扩展导出函数写入，不需要操作画布：

```bash
# 写入/覆盖整张电源树（只写扩展存储，不动原理图）
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 \
  --fn powerBudgetApplyFlow \
  --args '{"graph":{"nodes":[{"id":"bat","role":"positive","title":"24V 电池","x":60,"y":80,"binding":{"vin":"VBUS_24V"}},{"id":"buck5","role":"convert","title":"降压至 5V","x":300,"y":80,"binding":{"name":"AMS1117-3.3","libraryUuid":"<lib>","vin":"VBUS_24V","vout":"VOUT_5V","gndNet":"GND"}}],"edges":[{"from":"bat","to":"buck5"}]}}'

# 读取已有电源树，供 Agent 继续剪枝/加叶
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetGetFlow

# 按保存的电源树生成原理图
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetGenerate
```

`mode=merge` 时按节点 id 合并，`removeNodes` 可剪枝；完整数据格式与工作流见 [`docs/agent.md`](./docs/agent.md)。

## 开发

扩展版本按 `0.3.x` 命名，日常修订递增最后一位。构建成功后，扩展包位于 `build/dist/power-budget_v0.3.1.eext`。

本机 Node.js 位于 WSL（v20.20.2，满足 SDK 要求的 ≥ 20.17.0）：

```bash
cd /mnt/c/Users/12139/Desktop/电源预算/power-budget
npm install
npm run build
node scripts/smoke-test.mjs   # 用 mock eda 验证打包产物的导出与生成链路
```

`scripts/` 与 `references/` 只用于开发验证，已从扩展包中排除。

## 导入嘉立创 EDA 专业版

在嘉立创 EDA 专业版中选择 **高级 → 扩展管理器 → 导入**，然后选择构建生成的 `.eext` 文件。

## Agent / CLI 调用

扩展内置 CLI 通道，无需额外插件：

```bash
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetStatus
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetSync
lceda-pro invoke --session <id> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetSearchDevices --args '{"keyword":"AMS1117-3.3"}'
```

`sessionId` 用 `lceda-pro session list` 获取。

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

## 许可证

Apache-2.0
