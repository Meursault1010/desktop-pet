<div align="center">
  <h1>Yuki · 雪</h1>
  <a href="https://meursault1010.github.io/desktop-pet/"><img src="site/assets/cover.png" width="960" alt="Yuki，桌面上落下一只雪。点击查看产品展示页。"></a>
  <p>住在 Windows 桌面上的雪，会散步、聊天，也会陪你专注。</p>
  <p><strong><a href="https://meursault1010.github.io/desktop-pet/">产品展示</a></strong> · <a href="https://github.com/Meursault1010/desktop-pet/releases/latest">下载 Windows 版</a> · <a href="CHANGELOG.md">版本记录</a></p>
</div>

## 下载

点击 [GitHub Releases](https://github.com/Meursault1010/desktop-pet/releases/latest) 下载 Windows x64 最新版。

- **轻量版**下载发布页的 Windows 应用 ZIP，解压后运行 `yuki.exe`。请完整保留解压后的文件夹。已有本地模型服务时，可在「AI 助手 → 模型配置 → 本地模型」连接。
- **本地模型版**额外下载同一发布页的 `part01` 和 `part02`，把两个分卷放在同一个文件夹。把应用 ZIP 完整解压后，双击 `yuki.exe`。支持图形化导入的版本会在程序所在目录、上一层目录和系统下载目录查找分卷，自动合并并校验。首次使用时会自动启用已导入的模型，已有的自定义模型连接会保留。
- 分卷在其他位置时，打开「设置 → 通用 → 内置模型与性能」，开启「启用内置模型」，选择两个分卷所在的文件夹。旧版请使用相应发布页中的安装说明。

## 更新

从 v1.1.2 起，Yuki 会自动检查正式版。打开「设置 → 通用 → 应用与数据」可手动检查。发现新版后，点击「下载更新」，再点击「重启并安装」。应用内安装保留本机设置、聊天、待办和兼容的已安装模型。

v1.1.1 用户需要先从发布页手动安装一次支持更新的版本。只使用轻量版时，下载应用 ZIP 即可。

更新程序会保留最近一次的完整旧版，目录位于安装目录旁的 `.yuki-previous-…`。之后再次更新并成功启动时，会清理更早的由更新程序记录的备份中与最近旧版完全相同的文件。改动过或额外保存的文件仍留在原备份目录，可以自行检查。

## yuki 可以做什么

- **桌面陪伴：**呼吸、眨眼、走动、互动和播放动作；支持拖动、吸附、托盘和右键快捷菜单。
- **工作台：**查看雪的状态，调整外观与行为，使用 AI 助手、工具和设置。
- **AI 助手：**使用可选的内置模型、兼容的本地模型服务，或自行配置云端 API。
- **人设与记忆：**工作台提供可编辑的 Yuki 角色预设，可在「设置 → 人设与记忆」保存自己的内容。
- **日常工具：**专注计时、待办提醒、划词翻译、OCR、文档读取和剪贴板暂存。
- **音乐互动：**检测电脑正在播放的声音并让雪跳舞；不控制播放器，也不显示桌面歌词。

## 隐私与使用说明

- AI 助手不会联网搜索。使用云端 API 时，发送的对话内容会交给你配置的服务；发送附件前可以检查并确认。
- OCR 和文档解析在本机完成。剪贴板记录保存在本机，不会自动发给 AI。
- 当前提供 Windows x64 便携版。软件未签名，Windows 可能显示发布者提示。
- yuki 使用 PNG 动作素材与程序微动，不是 Live2D 模型。

更多说明：[产品介绍](PRODUCT.md) · [本地模型安装与设置](docs/本地模型接入说明.md) · [版本记录](CHANGELOG.md) · [第三方许可](THIRD-PARTY-NOTICES.md)

## 开发

主要代码位于 `console-v2/`。开发环境需要 Python、Node.js 和 npm。运行 `install-electron.bat` 安装开发依赖，再运行 `start.bat` 启动。便携版由 `build-electron.ps1` 构建。

设置中的 GitHub 加星入口默认打开项目页。要启用授权后自动加星，请在 GitHub 注册专用 GitHub App，启用 Device Flow，为用户授予 `Starring` 读写权限，并保留 `Metadata` 只读权限。把公开 Client ID 配置为仓库 Actions 变量 `YUKI_GITHUB_APP_CLIENT_ID`，或在本地开发、打包时设置同名环境变量。授权令牌仅在单次加星请求期间使用。
