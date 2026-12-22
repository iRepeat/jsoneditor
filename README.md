# JsonEditor

基于 [josdejong/jsoneditor](https://github.com/josdejong/jsoneditor) 的 JSON 编辑器

两种部署形态：

* **Chrome / Edge 扩展（MV3）** —— 直接作为插件安装
* **PWA** —— 建议部署到 GitHub Pages，可安装到桌面，Service Worker 预缓存全量资源

## 安装：扩展

1. `chrome://extensions`（Edge 为 `edge://extensions`）→ 开启「开发者模式」→「加载已解压的扩展程序」→ 选仓库根目录
2. 三个入口：
   * 工具栏图标
   * `Alt+Shift+J`（在 `chrome://extensions/shortcuts` 可改）
   * 地址栏输入 `json` + Tab，可选 clipboard / none / last

## 安装：PWA

1. Settings → Pages → Deploy from a branch → `master` + `/ (root)`，之后在站点地址栏点「安装」。

2. 剪贴板：

   - 首次读剪贴板会弹一次授权，同意后即可打开自动读取。

   - 拒绝或不支持时提示按 `Ctrl+V`，粘贴后同样自动格式化。

## 打开参数

| 参数 | 行为 |
| --- | --- |
| 无 | 上次编辑的内容 |
| `?none` | 空编辑器 |
| `?clipboard` | 读剪贴板并格式化 |

## 功能

* code / form / text / tree / view / preview 六种模式，默认 code
* 编辑内容自动存 IndexedDB，不带参数打开即恢复
* 「保存」+「历史 ▾」：手动存档，保留最近 20 条
* 「T+ / T-」字体缩放并记忆
* 剪贴板内容非法时保留原文并提示，可用工具栏的修复按钮
* `window.editor` 暴露编辑器实例，方便在 DevTools 里操作

## 结构

```
index.html            入口
manifest.json         MV3 清单
app.webmanifest       PWA 清单
sw.js                 PWA 离线缓存
extension/            扩展入口（图标 / 快捷键 / omnibox）
src/main.js           装配 + 按参数加载内容
src/editor/           编辑器实例、工具栏、字体缩放
src/platform/         剪贴板、IndexedDB、SW 注册
src/data/             草稿与历史记录
src/ui/               toast、下拉菜单
vendor/               jsoneditor + ace worker-json
assets/               图标
```

## 其他说明

1. 自定义按钮从外部追加到 `.jsoneditor-menu`，没有改动 `vendor/`，内核可直接换版本。

2. `src/editor/editor.js` 把 ace 的 `json_worker` 指向 `vendor/worker-json.js`：ace 默认内嵌成 `data: URL`，会被扩展页的 CSP 拦掉，导致编辑区没有语法错误提示。

## 鸣谢

* [Jos de Jong](https://github.com/josdejong) 的 [jsoneditor](https://github.com/josdejong/jsoneditor)
* 前身是 [sunzsh/chromeapp-jsonedit](https://github.com/sunzsh) 及其贡献者 [sungf](https://github.com/sungf)、[zhaoeryu](https://github.com/zhaoeryu)、[git-403](https://github.com/git-403)、[Cherry-toto](https://github.com/Cherry-toto)
