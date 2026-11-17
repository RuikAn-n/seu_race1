# 乐队音色素材

`FluidR3_GM/` 里是「浏览器内置音源」用的采样：萨克斯、小号、长号、钢琴和低音提琴。

- 来源：FluidR3_GM 音色库（Frank Wen），由 Benjamin Gleitzman 渲染为 MIDI.js 格式：https://github.com/gleitz/midi-js-soundfonts
- 许可：Creative Commons Attribution 3.0（CC BY 3.0），https://creativecommons.org/licenses/by/3.0/
- 修改：只保留乐队各声部音域内的音，由 `npm run fetch:soundfonts`（`scripts/fetch-soundfonts.js`）生成。

鼓不使用采样，是用 Web Audio 实时合成的（`src/renderers/sampler/drumKit.js`）。
