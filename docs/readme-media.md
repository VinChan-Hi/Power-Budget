# README 图片 / GIF 与扩展包打包说明

## 官方文档说了什么

- 嘉立创 EDA 专业版《扩展广场》发布要求（[中文文档](https://prodocs.lceda.cn/cn/api/guide/extensions-marketplace.html)）：
  - 扩展详情页会展示扩展文件中的 `README.md` 和 `CHANGELOG.md` 内容；
  - 要求 `README.md` 详细说明功能与用法；
  - 图标要求 1:1、PNG/JPEG、≤5 MiB。
- 官方文档**没有为 README 图片规定专用语法**：README 是标准 Markdown（也渲染常见 HTML 标签），图片直接使用标准 Markdown `![说明](路径)` 或 `<img src="路径">` 即可。
- 官方「For AI / 如何开始」文档：<https://prodocs.lceda.cn/docs/how-to-start-for-ai.md>。它讲的是 CLI、扩展工程脚手架和 `.eext` 导入流程，未单独规定 README 媒体规则。

## 可工作的参考做法（见微 v2.21.2）

下载并解包 `schematic-reader_v2.21.2.eext` 后可见：

```
README.md
CHANGELOG.md
extension.json
images/logo.png
images/install-menu.png
images/demo-*.png
```

它的 README 使用标准 Markdown 相对路径：

```markdown
![在嘉立创 EDA 专业版的高级菜单中找到扩展管理器](./images/install-menu.png)
```

扩展广场会把这些图展示为 `https://image.lceda.cn/extensions/images/<hash>.png`；而在**扩展管理器**的详情页里，随 `.eext` 打包的 `images/` 才是扩展管理器能直接读取的来源。

## 这次海报不显示的根因与修复

1. 1.0.16 第一次打包时，`/posters/` 被写入 `.edaignore` 排除，而 README 里的海报引用的是 `posters/exports/...` 相对路径。
2. `.eext` 里没有这些文件，扩展管理器只能显示破图 / alt 文本。
3. 修复：
   - 生成 1200×1600 的 README 展示版到仓库根目录 `images/poster-01.png`、`poster-02.png`、`poster-03.png`；
   - README 改为引用 `images/poster-0*.png`；
   - 保留 `/posters/` 排除，避免把源文件和 1800×2400 原图也塞进 `.eext`；
   - `images/` 仍默认打包（不要加到 `.edaignore`）；
   - 海报以外、只在仓库里的文档链接改用 GitHub 绝对地址。

这样 GitHub 和扩展管理器里都能显示；目前 1.0.16 的 `.eext` 中 `README.md` 已带三张图。

## 后续加 GIF 的做法

1. 把 GIF 放到仓库根目录 `images/` 下，例如 `images/demo-agent.gif`；可建子目录 `images/demos/`。
2. 在 README 里用标准写法引用：

   ```markdown
   ![Agent 修改方案演示](images/demo-agent.gif)
   ```

   或带宽度控制：

   ```html
   <img src="images/demo-agent.gif" alt="Agent 修改方案演示" width="760">
   ```

3. 确认它没有被 `.edaignore` 排除，然后重新 `npm run build` 生成新的 `.eext`。可以用下面命令核对：

   ```powershell
   python -c "import zipfile; z=zipfile.ZipFile('build/dist/power-budget_v1.0.16.eext'); print([n for n in z.namelist() if n.startswith('images/')])"
   ```

4. 建议 GIF 宽度 760–1200px、单张控制在几 MB 内；过大会拖慢扩展下载和 README 加载。GIF 在扩展管理器（Chromium 内核）和 GitHub 都按标准动画显示。
5. 这是基于官方 Markdown 展示规则与见微等已上架插件的**已验证图片打包方式**；GIF 本身没有额外语法，沿用同一 `images/` 相对路径即可。本次没有在扩展管理器内实际验证 GIF 动画（当前无法自动化打开该界面），但 PNG 的同一打包路径已修复并确认 `.eext` 包含图片。
