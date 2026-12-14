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

## 0.3.0 新增：电源树与原理图双向绑定

流程图不再只是界面原型，而是可以真正操作嘉立创 EDA 原理图：

- **流程图 → 原理图**：为每个已绑定器件的节点放置器件，并按「引脚 → 短导线 → 网络符号」的方式把输入、输出、地接成网络。器件上会写入 `PowerBudgetNodeId` / `PowerBudgetRole` / `PowerBudgetVin` / `PowerBudgetVout` / `PowerBudgetGnd` 属性。
- **原理图 → 流程图**：按上述属性回读器件，结合网表的引脚网络重建节点、连线与正极/负极/地网络，画布布局同步回流程图。
- **元件库检索**：在联动面板里搜索嘉立创器件库，选中节点后一键绑定器件；位号留空由 EDA 自动分配。
- **Agent 接口**：所有能力同时导出为函数，CLI 可直接调用（见下文）。

### 生成规则

1. 只有绑定了器件（`libraryUuid` + `name`）的变换/处理节点才会放置器件；未绑定的节点计入「跳过」。
2. 输入/输出/地引脚按名称与所在边自动匹配（`VIN/IN/VI/VCC`、`VOUT/OUT/VO`、`GND/VSS/0V`），也可在绑定信息里显式指定引脚名。
3. 每根引脚先引出一段 150 单位导线，网络符号必须放在导线端点上才会成网——这是实测确认的 EDA 行为，直接贴引脚不会连通。
4. 流程图坐标按 1:6 映射到原理图坐标（10 mil 单位），每个节点独立生成，互不覆盖。
5. 流程图快照按工程保存在扩展用户配置里，用于恢复无器件节点（正极/负极/地网络）的布局。

### 使用步骤

1. 在嘉立创 EDA 专业版打开工程，进入原理图。
2. 菜单 **电源预算 → 流程图编辑器**。
3. 点击工具栏 **EDA 联动**，面板会显示当前工程/原理图/图页。
4. 选中节点 → 在「元件库检索」里搜索并点击器件完成绑定 → 填写输入/输出/地网络。
5. 点击 **生成到原理图**；需要回读时点击 **从原理图同步**。

## 开发

扩展版本按 `0.3.x` 命名，日常修订递增最后一位。构建成功后，扩展包位于 `build/dist/power-budget_v0.3.0.eext`。

本机 Node.js 位于 WSL（v20.20.2，满足 SDK 要求的 ≥ 20.17.0）：

```bash
cd /mnt/c/Users/12139/Desktop/电源预算/power-budget
npm install
npm run build
node scripts/smoke-test.mjs   # 用 mock eda 验证打包产物的导出与生成链路
```

`scripts/` 只用于开发验证，已从扩展包中排除。

## 导入嘉立创 EDA 专业版

在嘉立创 EDA 专业版中选择 **高级 → 扩展管理器 → 导入**，然后选择构建生成的 `.eext` 文件。

## Agent / CLI 调用

扩展内置 CLI 通道，无需额外插件。以工程 UUID 为例：

```bash
# 查询当前工程与流程图规模
lceda-pro invoke --session <sessionId> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetStatus

# 原理图 → 流程图
lceda-pro invoke --session <sessionId> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetSync

# 流程图 → 原理图（使用上次在编辑器里保存的流程图）
lceda-pro invoke --session <sessionId> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetGenerate

# 元件库检索
lceda-pro invoke --session <sessionId> --ext-uuid 3a40c3b345894009847cca15e975a2e6 --fn powerBudgetSearchDevices --args '{"keyword":"AMS1117-3.3"}'
```

`sessionId` 用 `lceda-pro session list` 获取。也可以直接改 `extension.json` 里的菜单命令，从 GUI 触发同样的逻辑。

## 已知限制

- 器件必须先在元件库检索里绑定，复制粘贴出来的器件不会自动带流程图绑定。
- 网络符号只有落在导线端点才成网，手工拖动符号后需要重新接线。
- 云端工程没有本地落盘屏障，`waitForPersistReady` 返回 `notApplicable`，生成后建议稍等再读网表。
- 扩展 API 的 `dmt_Project.deleteProject` 在团队工程上可能返回 `false`，临时工程需要在工程列表里手动删除。

## 许可证

Apache-2.0
