# 在 Windows 上指挥大乐队

两种大乐队共用《After Hours》的编曲、手势、速度跟随和华彩。本机合成使用 [SpessaSynth](https://github.com/spessasus/spessasynth_lib) 和 S. Christian Collins 的 [GeneralUser GS](https://www.schristiancollins.com/generaluser.php)。它和 Logic 的音色会有差异。

## 第一次运行源码

在仓库根目录安装依赖并准备音色。已有完整演示包可以直接跳到下一节。

```sh
npm ci
npm run prepare:windows
npm run dev
```

用 Edge 或 Chrome 打开 http://127.0.0.1:4173/。选择「Windows 大乐队」，没有外接设备时可以拒绝 MIDI 权限。确认端口显示「本机合成 · GeneralUser GS」，点击「开始循环」，试试「对答」和「全奏」。启用手势时再允许摄像头权限。

准备命令从作者仓库的固定版本下载约 31 MiB 的 GeneralUser GS 2.0.3，校验 SHA-256，再从已安装的依赖复制音频处理器和许可。后续会复用本地文件。下载受限时，可从作者主页获取同一版本，或使用已有演示包里的文件。

```sh
npm run prepare:windows -- "路径/GeneralUser-GS.sf2"
```

如果已有的 `public/bank/GeneralUser-GS.sf2` 校验失败，脚本会停止。请先将原文件另存到其他目录再试。只使用内置音轨和 Logic 时，常规开发和构建无需准备音色。端到端测试会自动运行准备命令。

## 制作与使用离线演示包

在安装了 Go 1.24 或更高版本的 Windows 电脑上，安装 npm 依赖后运行 `npm run build:windows`。这个命令会先准备音色。将 `windows/dist/` 整个目录拷到演示电脑，保留 `程序资源/bank/` 下的音色和许可文件。演示电脑只需要浏览器，无需安装 Node.js 或 Go。

双击 `启动模拟指挥.exe`，启动器只在本机提供网页，会优先打开 Edge 或 Chrome。如果浏览器没有打开，复制窗口里的地址到浏览器。演奏期间保留启动窗口，结束后关闭网页并在启动窗口按回车。直接双击 HTML 文件可能无法启用音频处理器和摄像头。

## 使用外接音源（可选）

1. 安装 [CoolSoft VirtualMIDISynth](https://coolsoft.altervista.org/en/virtualmidisynth)，在配置器的 SoundFonts 列表中加载 `程序资源/bank/GeneralUser-GS.sf2`，应用设置。源码运行时用 `public/bank/` 下的同名文件。
2. 重新打开网页，允许 MIDI 权限。选择「Windows 大乐队」时优先连接 VirtualMIDISynth。也可以在输出端口列表中切回本机合成。切换端口会停止演奏，录制期间请先停止并下载。
3. 外接声音明显落后时，暂停后从 0 ms 开始，每次加 5 ms，最多补偿 60 ms。浏览器按端口记住设置，录音保留原始演奏时间。端口断开后重新选择，再开始播放。

## 声部和回放检查

| MIDI 通道 | 乐器 | GM 程序号（从 0 起） |
|---|---|---|
| 1–5 | 两支中音、两支次中音和一支上低音萨克斯 | 65、65、66、66、67 |
| 6–9 | 小号 | 56 |
| 10 | 爵士鼓组 | 32 |
| 11–14 | 长号与低音长号 | 57 |
| 15 | 三角钢琴 | 0 |
| 16 | 低音提琴 | 32 |

打开「全奏」，分别听管乐、钢琴和节奏组，再试 A/B 切换、转调和华彩。Windows 模式跳过 Logic 奏法键和贝斯插件的八度偏移。中途点「录制 MIDI」也会写入乐器和混音设置。使用同一音色库回放，检查低音、鼓组和结束时的收音。

音色授权与样本来源说明见 [GeneralUser GS 许可](../public/bank/LICENSE.txt)。
