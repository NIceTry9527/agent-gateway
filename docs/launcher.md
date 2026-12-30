# App-style launcher / 应用形式启动器

Double-click **`Agent Gateway.cmd`** in the gateway folder. It starts the
gateway if it is not already running (port from `config.json`, default
57322), waits until it answers, reads the tokenized panel URL from
`panel-url.txt`, and opens the panel in a standalone Microsoft Edge app
window (no address bar). If Edge is not installed, the default browser
is used instead. The console runs minimized and the launcher exits by
itself; **closing the app window does not stop the gateway** — it keeps
running detached. Double-click again any time to reopen the panel; an
already-running gateway is reused, never started twice.

For a desktop icon, double-click **`Create Desktop Shortcut.cmd`** once
(it runs `create-shortcut.ps1`, which creates `Agent Gateway.lnk` on the
Desktop pointing at `Agent Gateway.cmd` with the gateway folder as the
working directory, using the bundled multi-size **`icon.ico`** next to
`Agent Gateway.cmd` as the shortcut icon). If your shortcut was created
before v0.8.1 and has no icon, run it once more — the script removes the
old shortcut first so Windows refreshes the cached icon.

Command line equivalent:

```bat
node src\launch.mjs              :: config.json in the gateway folder
node src\launch.mjs D:\cfg\config.json
node src\launch.mjs --no-open    :: only ensure the gateway is running
```

To stop the gateway, end its `node` process (Task Manager); there is no
stop button yet, by design the panel window is just a window.

**No tray icon, honestly:** Node has no built-in system-tray API, and a
tray icon would require a native helper binary or an extra dependency.
This project stays zero-dependency and lightweight rather than becoming
a big app, so the launcher + standalone app window is the substitute.

---

双击网关目录里的 **`Agent Gateway.cmd`**：网关没在跑就自动启动
（端口读 `config.json`，默认 57322），等它就绪后读 `panel-url.txt`
里的带令牌地址，用 Edge 独立应用窗口打开面板（无地址栏）；没有
Edge 时回退默认浏览器。控制台最小化运行、启动器自行退出；**关窗口
不停止网关**，网关继续后台运行。随时再双击即可重开面板，已在运行
的网关会被复用、不会重复启动。

想要桌面图标，先双击一次 **`Create Desktop Shortcut.cmd`**
（运行 `create-shortcut.ps1`，在桌面创建指向 `Agent Gateway.cmd`、
工作目录为网关目录的 `Agent Gateway.lnk`，图标用同目录的多尺寸
**`icon.ico`**）。v0.8.1 之前建的快捷方式没图标的，再双击一次即可，
脚本会先删旧快捷方式刷新 Windows 图标缓存。

停止网关：在任务管理器结束对应的 `node` 进程；面板窗口只是窗口，
目前没有停止按钮。

**没有托盘图标，如实说明：** Node 没有内置托盘 API，做托盘需要
原生辅助程序或引入依赖；本项目坚持零依赖、轻量，不做大应用，
所以用「启动器 + 独立应用窗口」替代。
