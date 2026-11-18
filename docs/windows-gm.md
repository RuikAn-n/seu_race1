# 在 Windows 上用 VirtualMIDISynth 指挥大乐队

没有 Mac 和 Logic 时，可以让大乐队通过 Windows 上的软件合成器 **VirtualMIDISynth** 发声。它用 SF2 音色库（SoundFont）发声，音色比 Windows 自带的 GS 音源好得多，鼓是真实录制的，有叮叮镲和踩镲。

网页发出的 MIDI 和发给 Logic 的完全一样；打开「GM 音源」后，程序会自动为 16 个声部设置乐器（萨克斯、小号、长号、钢琴、低音提琴、鼓），并去掉 Logic 专用的演奏法切换键。手势、乐谱、所有指挥动作都不变。

## 一次性配置

### 1. 安装 VirtualMIDISynth

从 CoolSoft 官网（coolsoft.altervista.org）下载 VirtualMIDISynth 并安装，它是免费软件。装好后系统里会多出一个 MIDI 输出端口「VirtualMIDISynth #1」。

### 2. 准备音色库

需要一个 General MIDI 的 `.sf2` 音色库，例如：

- **GeneralUser GS**（约 30 MB）：音色均衡，体积小，通常带有爵士鼓组和刷子鼓组；
- **FluidR3_GM**（约 140 MB）：和「浏览器内置音源」用的是同一套采样，但这里有真实的鼓。

打开 VirtualMIDISynth 的配置程序，在 **Soundfonts** 页添加 `.sf2` 文件并勾选启用。

### 3. 调低延迟

在 VirtualMIDISynth 配置程序的 **Options** 页，把额外输出缓冲（Additional output buffer）调小。默认值较大（约 1/4 秒），指挥时会明显感觉乐队慢半拍。先试 0–50 ms，出现爆音或断续再逐步调大。

### 4. 浏览器

用 **Chrome 或 Edge**（Firefox、Safari 不支持网页 MIDI）。

## 使用

1. `npm run dev`，打开 http://127.0.0.1:4173/。
2. 在「音源」一栏点「Logic 大乐队 (MIDI)」，浏览器询问时允许使用 MIDI 设备。
3. 端口选「VirtualMIDISynth #1」。**「GM 音源」会自动勾上**；如果用的是名字认不出来的 GM 音源，手动勾上即可。
4. 点播放或「跟我起拍」，开始指挥。

### 校准延迟补偿

软件合成器收到音符后要过一小段时间才发声。勾上「GM 音源」后会出现「延迟补偿」输入框：乐队会提前这么多毫秒发出音符，抵消这段延迟。

右手稳定地打拍，听乐队的重拍是否和手的拍点对齐：

- 乐队总比手**慢**：把延迟补偿调大，每次加 20 ms；
- 乐队总比手**快**：调小。

这个值会记在这台电脑的浏览器里，下次打开不用重新设置。

## 可以调整的地方

都在 `src/config/generalMidi.js`：

- `GM_DRUM_KIT`：鼓组。默认 0（标准鼓组，所有 GM 音色库都有）。音色库带有爵士鼓组时，改成 32（Jazz）或 40（Brush）会更像爵士乐队；改完如果鼓没声音了，说明音色库没有这个鼓组，改回 0。
- `GM_PROGRAM_BY_PART`：每个声部用的 GM 乐器。
- `GM_PAN_BY_SECTION`、`GM_REVERB`：各组的左右位置和混响量。

## 排查

| 现象 | 处理 |
|---|---|
| 端口列表里没有 VirtualMIDISynth | 确认已安装，并重启浏览器；只有 Chrome 和 Edge 支持网页 MIDI |
| 所有声部都是钢琴声 | 「GM 音源」没有勾上 |
| 管乐里偶尔冒出很低的怪音 | 同上：没勾「GM 音源」时，Logic 专用的演奏法切换键会被当成音符播放 |
| 乐队明显慢半拍 | 先调小 VirtualMIDISynth 的额外输出缓冲，再调网页里的「延迟补偿」 |
| 声音断续、爆音 | 额外输出缓冲调得太小，适当调大，再相应调大「延迟补偿」 |
| 鼓没有声音 | `GM_DRUM_KIT` 选了音色库里没有的鼓组，改回 0 |
