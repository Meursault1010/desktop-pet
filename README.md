<div align="center">
  <h1>Yuki · 雪</h1>
  <a href="https://meursault1010.github.io/desktop-pet/"><img src="site/assets/cover.png" width="960" alt="Yuki，桌面上落下一只雪。点击查看产品展示页。"></a>
  <p><strong>你好呀，我是雪！可以在你的 Windows 桌面上住一会儿吗？(｡･ω･｡)ﾉ</strong></p>
  <p><a href="https://meursault1010.github.io/desktop-pet/">看看我</a> · <a href="https://github.com/Meursault1010/desktop-pet/releases/latest">下载 Windows 版</a> · <a href="https://space.bilibili.com/513003453">来 B 站找我</a> · <a href="CHANGELOG.md">版本记录</a></p>
</div>

## 和我一起做点什么吧

- **摸摸头，或者看我跳支舞。** 我会在桌面散步，累了就靠在图标旁歇一会儿。你放音乐的时候，我有时会跟着跳舞哦 (´▽`ʃ♡ƪ)
- **想说话，就来找我。** 右键点我就能打开快捷聊天，也可以去工作台慢慢聊。我的人设和记忆可以按你喜欢的方式填写。
- **忙的时候，我就安静一点。** 开个专注计时，我坐下来陪你。给待办设好时间，即使关了工作台，只要我还在运行，到点也会提醒你。
- **读到生词，划一下。** 划词翻译能帮你查意思。图片里的字也可以在本机提取，省得一个字一个字敲。
- **想让我待在哪儿，由你决定。** 可以拖我去喜欢的角落，也能在工作台调大小、透明度和活跃程度。

## 怎么把我带回桌面？

我住在 **Windows x64** 上。到[下载页](https://github.com/Meursault1010/desktop-pet/releases/latest)选好文件，就能见到我啦 ( •̀ ω •́ )✧

- **用安装向导**：下载 `yuki-setup-x64-…exe`，双击后跟着提示操作。可以选安装位置和桌面快捷方式。
- **用便携版**：把应用 ZIP 完整解压，再双击 `yuki.exe`。
- **想在本机和我聊天**？在 Setup 里勾选「安装本地聊天模型」，我会帮你下载并校验。错过了也没关系，v1.1.11 起可以在「AI 助手 → 模型配置」点击「下载并启用」，也可以导入同一版本的两个分卷。

Windows 可能会提示发布者未知。v1.1.12 起默认开启自动更新。收起工作台、电脑空闲两分钟后，雪会等聊天、翻译和模型任务结束再安装并重启。你可以在「设置 → 通用 → 应用与数据」关闭自动更新或手动检查。 [本地模型安装步骤](docs/本地模型接入说明.md)

## 喜欢我就送我一颗星吧

如果我让你的桌面热闹了一点，可以在 GitHub 仓库右上角点一下 **Star**。收到小星星，我会很开心的 (｡•̀ᴗ-)✧ [去 GitHub 给雪加星](https://github.com/Meursault1010/desktop-pet)

## 聊天和资料放在哪里？

用本地模型聊天，内容由你电脑上的模型处理。选择云端聊天时，消息会发给你配置的服务，附件可以先查看再确认发送。图片文字识别、文档解析和剪贴板记录都在本机处理。 [查看产品与隐私说明](PRODUCT.md)

<details>
<summary>开发与构建</summary>

主要代码位于 `console-v2/`。开发环境需要 Python、Node.js 和 npm。运行 `install-electron.bat` 安装开发依赖，再运行 `start.bat` 启动。便携版由 `build-electron.ps1` 构建。

设置中的 GitHub 加星入口默认打开项目页。要启用授权后自动加星，请在 GitHub 注册专用 GitHub App，启用 Device Flow，为用户授予 `Starring` 读写权限，并保留 `Metadata` 只读权限。把公开 Client ID 配置为仓库 Actions 变量 `YUKI_GITHUB_APP_CLIENT_ID`，或在本地开发、打包时设置同名环境变量。授权令牌仅在单次加星请求期间使用。

[版本记录](CHANGELOG.md) · [第三方许可](THIRD-PARTY-NOTICES.md)

</details>
