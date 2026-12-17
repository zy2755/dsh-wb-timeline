# dsh-wb-timeline

把 WorkBuddy 原生的「刻度式提问导航」移植到 **DeepSeek Harness 桌面版** 的 cordis 插件。

对话右侧一条细轨，按你发过的**提问**排成刻度；悬停或点击从刻度条里「生长」出提问列表（`clip-path` 动画），点任意一条平滑滚到对应消息并高亮。滚动时当前提问自动点亮。另外还带一个开关：可以隐藏 dsh 聊天区左侧自带的「轮次导航」。

<p align="center">
  <img src="./preview-closed.png" width="49%" alt="收起态：右侧只露一列刻度" />
  <img src="./preview-open.png" width="49%" alt="展开态：刻度条生长成提问列表面板" />
</p>

## 特性

- **只列你的提问**：不混入工具调用、系统事件、模型→子代理的指令；引用回复会自动剥掉开头的引用块，只显示你自己的话。
- **和 WorkBuddy 同款手感**：刻度间距 14px、展开行高 26px、面板最大高 400px、`0.543s cubic-bezier(.16,1,.3,1)` 的 `clip-path` 生长动画；悬停时文字右移 8px 变亮、刻度变长；当前项纯色 + 24px 指示条。
- **亮暗自适应**：按页面真实背景亮度切换配色，不依赖 `prefers-color-scheme`。
- **两种数据源**：优先用 `ctx.sessions` 的事件流；拿不到就退回读渲染好的对话 DOM，**冷启动也能出现**。
- **可靠跳转**：消息不在当前视口时自动加载更早历史；目标被折叠进过程块时自动点开展开按钮，渲染后再滚动 + 高亮。
- **可选隐藏原生轮次导航**：默认隐藏 dsh 自带的左侧 `<nav aria-label="轮次导航">`，避免两条导航并存。展开面板底部和「设置 → 通用 → 显示」各有一个开关，改一个两处同步。
- **零宿主依赖**：浏览器半部在模块求值时自启动 DOM 和定时器，不依赖 `apply()`、slots、HMR。

## 安装（桌面版）

适用于 DeepSeek Harness 桌面版（`dsh ^0.3.0-rc.3` 一脉）。插件是单文件浏览器模块 `client.js` + 宿主空壳 `index.js`。

1. 把本仓库放到你的 dsh desktop profile 的 `created-plugins/dsh-wb-timeline/` 下，例如：

   ```bash
   git clone https://github.com/zy2755/dsh-wb-timeline.git \
     ~/.dsh/profiles/desktop/created-plugins/dsh-wb-timeline
   ```

2. 在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 里加：

   ```json
   "@dsh-local/dsh-wb-timeline": "link:./created-plugins/dsh-wb-timeline"
   ```

   并在 `dsh.profile.bundles` 里追加 `"@dsh-local/dsh-wb-timeline"`。

3. 在 profile 目录执行 dsh 内置 pnpm 安装（建立符号链接），然后重启 DeepSeek Harness：

   ```bash
   node ~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.cjs install
   ```

4. 启动后如果右侧刻度没出现，到插件页点一次「重试页面同步」或重启客户端。左侧自带导航默认就是隐藏的；想恢复可在展开面板底部点一下「隐藏轮次导航」开关，或去设置页关掉「隐藏自带的轮次导航」。

## 开关 / 偏好

| 键 | 默认 | 含义 |
|---|---|---|
| `localStorage['dsh-wb-timeline.hideNativeTurnRail']` | `true` | 隐藏 dsh 自带轮次导航。设成 `false` 恢复显示 |

## 目录结构

```
dsh-wb-timeline/
├── client.js          # 浏览器半部：全部实现（自启动，含样式与设置行注册）
├── index.js           # 宿主半部：空 apply()
├── cordis.patch.yml   # insert 到 profile 的 bundle patch
├── package.json       # dsh.client.inject 声明 + dsh.bundle.patch
├── preview-dsh.html   # 本地静态预览页（无头浏览器也能跑）
├── preview-closed.png / preview-open.png
└── LICENSE
```

## 本地预览 / 开发

不用启动 dsh，直接用浏览器打开 `preview-dsh.html` 即可看到收起态；加 `#static` 看静止展开态，`#static-nohide` 看关闭开关后的状态。也可以无头 Edge 截图：

```bash
msedge --headless=new --disable-gpu --hide-scrollbars --window-size=1100,700 \
  --virtual-time-budget=3000 --screenshot=preview-open.png "file:///.../preview-dsh.html#static"
```

改 `client.js` 前先 `node --check client.js`。装到实机后需要重载页面或重启客户端。

## 实现要点与踩坑

- 模块格式是 `window.__ModuleLoader__.load({ id, factory(require){ return { inject, apply } } })`；不要用 `ctx.locale.register/bind/subscribe` 和 `ctx.effect`——它们曾在冷启动时抛 `already has locale "en"` / `root.close is not a function`，导致插件整体不生效。
- 冷启动时 `apply()` 可能不被调用或被求值两次，所以 DOM 和 3 秒轮询是在 **factory 顶层** 建的，`apply()` 只负责把 `ctx` 作为可选数据源交进来。
- 对话 DOM 契约：`[data-conversation-scroll]`、`[data-chat-flow-kind="user"|"steering"|"question-reply"][data-chat-node-key]`（`input-message` 仅作旧版兜底）、`[data-step-process-body]`（过程块内节点不算提问）。
- 展开面板用同一个元素列表在「刻度」和「文字行」两种布局间过渡；几何常量照搬 WorkBuddy `conversation-history-navigation`。

## 致谢 / 参考

- WorkBuddy 客户端 `conversation-history-navigation` 交互与参数（从本地 `app.asar` 解包核对）
- DeepSeek Harness 前端包 `@deepseek-ai/dsh-client-ui-chat`、`dsh-client-ui-slots`、设置行插槽 `settings.general.group.display.item`

## License

MIT
