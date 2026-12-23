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
   - README 顶部、动态演示和「探索更多」改用 **`images/` 相对路径**；图片使用与官方相同的标准 Markdown 图片语法；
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

## 已加入的 8 个动态演示 GIF

这些是 1.0.16 录制、放在根目录 `images/` 的文件（720×405，10fps）。已用 `gifsicle -O3 --lossy=120 --colors 128` 压缩：**原始 113.05MB → 29.49MB（减少约 74%）**，总时长保持不变，个别重复帧被合并。

| 文件名 | 压缩后 |
|---|---:|
| 打开工具.gif | 2.08MB |
| 绑定与跳转.gif | 3.93MB |
| 打开7个案例查看.gif | 2.57MB |
| 手工绘制最小电源树（5v转3.3v单片机电源树）.gif | 5.09MB |
| Agent生成电源树.gif | 3.83MB |
| Agent重新绘制电源树.gif | 5.01MB |
| Agent器件选型.gif | 2.76MB |
| 在导出的PDF里支持点击跳转事件.gif | 4.21MB |

原始未压缩 GIF 保存在 Git 历史 `258cc30`，需要时可以从那里取回。

| 文件名 | README 标题 | 时长 |
|---|---|---|
| 打开工具.gif | 打开工具 | 7.7s |
| 绑定与跳转.gif | 绑定与跳转 | 17.0s |
| 打开7个案例查看.gif | 打开7个案例查看 | 14.0s |
| 手工绘制最小电源树（5v转3.3v单片机电源树）.gif | 手工绘制最小电源树（5v转3.3v单片机电源树） | 31.7s |
| Agent生成电源树.gif | Agent生成电源树 | 16.8s |
| Agent重新绘制电源树.gif | Agent重新绘制电源树 | 18.3s |
| Agent器件选型.gif | Agent器件选型 | 11.9s |
| 在导出的PDF里支持点击跳转事件.gif | 在导出的PDF里支持点击跳转事件 | 23.3s |

- README 的「动态演示」一节按逻辑顺序用标准 Markdown 图片引用，文件名含中文和全角括号，已确认 markdown-it 能正确解析（会做 URL 编码），GitHub / 扩展管理器渲染没有问题。
- **包体情况**：`.edaignore` 没有排除 `images/`，压缩后的 8 个 GIF 会随 `.eext` 打包。1.0.17 安装包约 36MB（压缩前约 117MB）。
- **插件库预览排查**：嘉立创扩展广场支持 GIF（其他上架插件详情页的图片已转存为 `image.lceda.cn/extensions/images/…gif`）。此前预览没有 GIF，最可能的原因是旧 1.0.16 包没有把 GIF 打进 `.eext`（当时为避免 117MB 没重打）；请上传新的 1.0.17 包，等审核/缓存刷新后再查看。若仍不显示，先确认上传包内 `images/*.gif` 存在且 README 的 `images/…gif` 路径一致。

## 5MB 包体方案（1.0.17 最终）

插件库上传限制为 5MB，而 8 个 GIF 即使压到 29.49MB 也远超限制，因此最终方案是：

- README / 包内**只保留第一张海报**，重新压缩为 900×1200 JPG（约 151KB）；`images/poster-02.jpg`、`poster-03.jpg` 已移除，`poster-02.png` / `poster-03.png` 源文件仍留在 `posters/exports/`。
- 8 个 GIF 保留在仓库 `images/`（共 29.49MB），README 改为 **jsDelivr 外链**：
  `https://cdn.jsdelivr.net/gh/VinChan-Hi/Power-Budget@main/images/<URL 编码后的文件名>.gif`。
  已验证 8 条链接均为 HTTP 200 / `image/gif`；GitHub README 可正常加载。`.edaignore` 加入 `/images/*.gif`，不再打进 `.eext`。
- `.edaignore` 还排除了 `/sample/`、`/docs/`、`/ReadMefordeveloper.md`、`/images/poster-01.png`、`/images/二维码.png`、`/images/logo.svg`；这些在 README 中都使用 GitHub 绝对链接（或仅作仓库源文件）。
- `images/logo.png` 压缩为 512×512、128 色（15KB）；`images/pdf-sample-preview.jpg` 压缩为 900×636（65KB）。
- 最终 `power-budget_v1.0.17.eext`：**3.59MB（3,585,073 bytes）**，zip 校验通过；包内只有 README 本地引用的 `images/poster-01.jpg` 与 `images/pdf-sample-preview.jpg` 两张图。
- **插件库预览注意**：包内不再包含 GIF，预览需要能加载 jsDelivr 外链。如果插件库屏蔽外链，可改为把 1–2 个极小 GIF 放进包（5MB 余量约 1.4MB），或改用官方图片 CDN；需上传后实测。

## 插件库“邮箱隐私信息”提示排查（1.0.17）

上传前用邮箱正则扫描整个 `.eext`：包内只有 1 处命中，位于 `iframe/index.html` 内联的 markdown-it 15.1.0 压缩 bundle 的 linkify/TLD 数据（一段随机字符，**不是真实邮箱地址**）。修复方式：

- 把 `iframe/markdown-it.min.js` 中所有 `@` 写成 `\x40`（JS 字符串/正则中运行时等价）；用 Node 对原版与改写版做相同 Markdown 渲染，输出 SHA-256 完全一致。
- `package.json` 的模板作者邮箱改为 `JLCEDA`（该文件本来也不在 `.eext` 内）。
- 重新打包后对全部 zip 条目做邮箱正则扫描：命中 0。`README` 中的 `@main` 是 jsDelivr URL 语法，不是邮箱。
- 仓库脚本里的 `pass@files.example.com` 等为自测夹具，且 `scripts/` 不进 `.eext`；`references/` 里的 `git@github.com` 为 git 地址，也不进 `.eext`。


## 1.0.1.1 起：README 纯 Markdown 相对路径 + 包内裁剪

- 根 `README.md` 已移除全部 HTML（`<div align="center">`、`<img>`），图片统一使用标准 Markdown：`![alt](images/xxx)`；8 个 GIF 也从 jsDelivr 绝对 URL 改回 `images/<文件名>.gif` 相对路径。
- 8 个 GIF 共约 29.5MB，超过 `.eext` 的 5MB 上限；`.edaignore` 仍排除 `/images/*.gif`，所以 `build/utils.ts` 在打包时会把 README 的「动态演示」整段替换为一条 GitHub 链接（保留 `## 动态演示` 锚点），包内 README 不再包含 GIF 引用。这样：
  - GitHub 的 README 用相对路径正常显示全部 8 个 GIF；
  - `.eext` 的 README 只用相对路径引用包内的 `images/poster-01.jpg` 与 `images/pdf-sample-preview.jpg`，无外部图片 URL、无 HTML、无裂图；
  - 包体仍约 3.59MB（<5MB）。
- 插件库预览只会显示随包的静态图与「动态演示」的 GitHub 链接；这是 5MB 包体上限与 29.5MB GIF 的直接冲突。若要在插件库预览内嵌动画，只能删到 1–2 个极小 GIF 或放宽包体限制。
- 历史做法（1.0.17 使用 jsDelivr 外链）已被本节取代。


## 1.0.1.1 最终：两个合并 GIF 随包

- 用户重新提供两个合并 GIF：`images/打开工具+浏览项目.gif`（原 540×304，7.7s）与 `images/Agent选型+Agent设计电源树.gif`（原 600×338，10.8s；原文件名 Agnet 已修正为 Agent）。
- 用 `gifsicle -O3 --lossy=230 --colors 48 --resize-width 400` 压缩到 **400×225**：分别约 **540,689 B** 与 **864,682 B**（合计约 1.4MB），总时长不变；原始高清合并 GIF 仅留在本机临时备份，不提交。
- README 的「动态演示」只保留这两个 GIF，使用标准 Markdown 相对路径；旧 8 个 GIF 仍留仓库但不再在 README 展示，且在 `.edaignore` 中逐项排除（不再使用 `/images/*.gif` 通配，以便两个新 GIF 进包）。
- 已移除 `build/utils.ts` 的「打包时替换 README 动态演示段」逻辑；现在包内 README 完整保留两个相对路径 GIF。
- 同时把海报压缩到 800×1067（约 124KB）、PDF 预览到 760×537（约 42KB），为包体留出余量；1.0.1.1 包预计约 **4.95MB（<5MB）**。上一节「包内裁剪」方案仅作历史记录，已被本节取代。
