# 电源预算 1.0.16 · 海报系列

三张 1800×2400 PNG，统一使用墨蓝 + 琥珀 / 电光蓝的视觉语言。

| 文件 | 主题 | 内容 |
|---|---|---|
| `exports/poster-01.png` | **电源预算——电源树驱动的硬件开发** | 原创 PCB 矢量插画 + 小车电源树，讲述从硬件到设计地图的闭环。 |
| `exports/poster-02.png` | **让 Agent 真正帮助到您** | 六项能力、AI 对话示意、路线图与 Beta 说明。 |
| `exports/poster-03.png` | **快速上手** | 5 个节点（正极 / 变换 / 处理 / 负极 / 地网络）、放置约束、快捷键。 |

## README 展示版

因插件库包体限制为 5MB，README 只保留第一张 `images/poster-01.jpg`（由 `exports/poster-01.png` 压缩为 900×1200 JPG，约 151KB）。`poster-02.png` / `poster-03.png` 的源文件仍保留在此目录，但不再在 README 展示、也不随 `.eext` 打包。`posters/` 本身在 `.edaignore` 中排除，只跟随仓库。

8 个动态演示 GIF 仍在 `images/`，README 使用标准 Markdown + 相对路径（`images/<文件名>.gif`）在 GitHub 展示；`.edaignore` 排除 `/images/*.gif`，打包时 `build/utils.ts` 会把 README 的动态演示段替换为 GitHub 链接，避免 29.5MB 的 GIF 进入 `.eext`，同时保持包内无裂图。

图片 / GIF 的嵌入方式与参考插件做法见 [docs/readme-media.md](../docs/readme-media.md)。

## 源文件

- `poster-01.html` / `poster-02.html` / `poster-03.html`：海报版式与文案（1200×1600 CSS px，1.5× 渲染）
- `poster.css`：共享品牌样式与字体声明（使用仓库 `font/SourceHanSansCN-*.otf`）
- `assets/pcb-photo.png`：第一张海报使用的电源板 3D 渲染图（由使用者提供，原始文件 `images/poster-01.png`）
- `assets/pcb.svg`：早期原创电源板示意插画（当前版面不再使用）
- `assets/power-tree.png`：由《小车电源树（示例）》PDF 第 1 页裁剪
- `assets/agent-panel.png`：1.0.16 时代 AI 预算助手界面截图裁剪
- `assets/logo.png`：扩展 Logo
- `assets/qr-github.png`：第一张海报右上角的 GitHub 二维码（原始文件：`images/二维码.png`）
- `render_posters.py`：使用本机 Edge headless 重新渲染 PNG

## 重新渲染

```powershell
# 需要 Windows + Microsoft Edge；从仓库根目录或 posters/ 目录运行
python posters/render_posters.py
```

> 说明：`assets/pcb.svg` 为海报制作的电源板**示意插画**，不是实际 PCB 工程文件；`assets/agent-panel.png` 为界面截图，仅用于展示功能。
