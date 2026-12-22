# README 图片 / GIF 与扩展包打包说明

## 官方仓库是怎么放图的

参考官方扩展仓库 **[easyeda/eext-run-api-gateway](https://github.com/easyeda/eext-run-api-gateway)**（Run API Gateway v2.0.2）：

- README 使用**标准 Markdown 相对路径**，并直接放在表格里：

  ```markdown
  |连接|Agent|
  |---|---|
  |![连接](images/settings-connection-zh.jpg)|![接入 Agent](images/settings-agent-zh.jpg)|
  ```

- 图片放在仓库根目录的 **`images/`** 下：`settings-connection-zh.jpg`、`settings-agent-zh.jpg` 等；实测为 **JPG、约 50–70KB、660×1006 左右**，Logo 用 PNG。
- 它的 `.edaignore` 排除了 `/docs/`、`/src/`、`/build/`、`/tools/` 等源码/文档目录，**但没有排除 `/images/`，也没有排除 `README.md` / `README.en.md` / `CHANGELOG.md`**。
- 它的打包函数（`build/utils.ts` → `getPackageFileList` / `packageExtension`）就是：**读取 `.edaignore` 过滤根目录全部文件，然后把剩下的文件原样 zip 进 `.eext`**。因此 `README.md` 与 `images/*.jpg` 自动一起进入 `.eext`；扩展管理器展示 README 时相对路径就能取到图片。
- README 里指向仓库其他文档的链接用 GitHub 绝对 URL（如 `https://github.com/easyeda/eext-run-api-gateway/blob/main/README.en.md`），不依赖 `.eext` 里存在这些文档。
- `.edaignore` 里被排除的 `/docs/` 目录中的说明，用 GitHub 链接指出去。

结论：**不需要把图片变成 base64、也不需要外链图床；把图片放到仓库根目录 `images/`，用标准 Markdown `![alt](images/xxx.jpg)` 引用，并随 `.eext` 打包即可。** 官方仓库用 JPG 存界面截图以控制包体；海报这类含渐变的图也可以用 JPG（文字边缘清晰度可接受）；Logo/图标仍用 PNG。GIF 同样放在 `images/` 并用相同 Markdown 语法引用。

## 官方文档中的相关说明

- 《扩展广场》发布要求（[中文文档](https://prodocs.lceda.cn/cn/api/guide/extensions-marketplace.html)）：扩展详情页会展示扩展文件中的 `README.md` 和 `CHANGELOG.md`；要求 README 详细说明功能与用法；图标须 1:1、PNG/JPEG、≤5 MiB。未规定 README 图片专用语法。
- 《For AI: EasyEDA Pro Getting Started》（<https://prodocs.lceda.cn/docs/how-to-start-for-ai.md>）：主要说明 CLI 操作与扩展工程脚手架 / 导入流程，没有单独的 README 媒体规则。
- README 使用标准 Markdown；扩展管理器的展示页渲染标准 Markdown 图片，且能访问随 `.eext` 打包的相对路径资源。官方仓库本身正是这样工作的。

## 这次海报的根因与修复

1. 1.0.16 第一次打包时，`/posters/` 被写进 `.edaignore` 排除，而 README 当时引用 `posters/exports/...`；`.eext` 里没有这些文件，所以扩展管理器只显示 alt 文本。
2. 修复：
   - 由 `posters/exports/` 的 1800×2400 PNG 生成 **1200×1600 JPG** 到根目录 `images/poster-01.jpg` 等（约 0.3MB/张）；
   - README 顶部和表格改用 **`images/poster-*.jpg` 相对路径**；表格使用与官方相同的标准 Markdown 图片语法；
   - `.edaignore` 仍排除 `/posters/`（源文件和 PNG 原图，不进包），**不排除 `/images/`**，图片随 `.eext` 打包；
   - 只存在于仓库的文档链接改为 GitHub 绝对地址；
   - 1.0.16 安装包中已确认 `README.md` 引用的三张图都在 zip 内。

## 后续加 GIF 的做法

1. 把 GIF 放到仓库根目录 `images/` 下，例如 `images/demo-agent.gif`（可建 `images/demos/`）。
2. 在 README 里用标准写法引用：

   ```markdown
   ![Agent 修改方案演示](images/demo-agent.gif)
   ```

   或带宽度控制：

   ```html
   <img src="images/demo-agent.gif" alt="Agent 修改方案演示" width="760">
   ```

3. 确认 `.edaignore` 没有排除 `images/`，然后重新 `npm run build` 生成新的 `.eext`。可以用下面命令核对：

   ```powershell
   python -c "import zipfile; z=zipfile.ZipFile('build/dist/power-budget_v1.0.16.eext'); print([n for n in z.namelist() if n.startswith('images/')])"
   ```

4. 建议 GIF 宽度 760–1200px、单张控制在几 MB 内；GIF 与 JPG/PNG 走同一条 `images/` 相对路径和打包链路，无需额外配置。
5. 官方 gateway 仓库没有 GIF 示例，只用了 JPG；GIF 的语法仍是标准 Markdown 图片语法。本次未在扩展管理器中直接验证 GIF 动画（当前无法自动化打开该界面），但图片打包链路已经通过官方仓库源码和 1.0.16 包内容核对确认。
