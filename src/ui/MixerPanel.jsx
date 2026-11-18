import { Check, CircleAlert, Hand, Pause, Play, RotateCcw, Square } from 'lucide-react';
import { CONDUCTING, PROJECT } from '../config/project.js';
import { SCENES } from '../score/form.js';
import { formatTime } from '../lib/math.js';
import { MAX_OUTPUT_LATENCY_MS } from '../config/generalMidi.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectTracks = (state) => state.tracks;
const selectEngine = (state) => state.engine;
const selectMidiSupported = (state) => state.midiSupported;
const selectMidiConnecting = (state) => state.midiConnecting;
const selectMidiPorts = (state) => state.midiPorts;
const selectMidiPortId = (state) => state.midiPortId;
const selectGmMode = (state) => state.gmMode;
const selectOutputLatency = (state) => state.outputLatencyMs;
const selectSelected = (state) => state.selectedTrackIds;
const selectActive = (state) => state.activeTrackIds;
const selectIsPlaying = (state) => state.isPlaying;
const selectPlayhead = (state) => state.playhead;
const selectAudioNotice = (state) => state.audioNotice;
const selectLoopSeconds = (state) => state.loopSeconds;
const selectLevels = (state) => state.levels;
const selectPendingLevels = (state) => state.pendingLevels;
const selectPins = (state) => state.pins;
const selectScene = (state) => state.scene;
const selectPendingScene = (state) => state.pendingScene;
const selectBar = (state) => state.bar;
const selectBeat = (state) => state.beat;
const selectStandby = (state) => state.standby;
const selectCountIn = (state) => state.countIn;

/** The changes of the chorus being played, with the bar the band is in. */
function LeadSheet() {
  const session = useSession();
  const scene = useSessionState(selectScene);
  const pendingScene = useSessionState(selectPendingScene);
  const bar = useSessionState(selectBar);
  const beat = useSessionState(selectBeat);
  const isPlaying = useSessionState(selectIsPlaying);
  const current = SCENES.find(({ id }) => id === scene);

  return (
    <div className="lead-sheet" data-scene={scene}>
      <div className="scene-tabs" role="group" aria-label="曲段">
        {SCENES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`scene-tab ${item.id === scene ? 'is-current' : ''} ${item.id === pendingScene ? 'is-pending' : ''}`}
            aria-pressed={item.id === scene}
            onClick={() => session.setScene(item.id)}
          >
            <strong>{item.id}</strong>
            <span>{item.name}<small>{item.id === pendingScene ? '下一乐句进入' : item.key}</small></span>
          </button>
        ))}
      </div>
      <ol className="changes">
        {current.bars.map((chords, index) => {
          const symbols = chords.split(' ');
          const here = isPlaying && index === bar;
          return (
            <li key={index} className={`${here ? 'is-here' : ''} ${index % PROJECT.phraseBars === 0 ? 'starts-phrase' : ''}`}>
              <span className="bar-number">{index + 1}</span>
              {symbols.map((symbol, half) => (
                <span key={half} className={`chord ${here && Math.floor(beat / (PROJECT.beatsPerBar / symbols.length)) === half ? 'is-sounding' : ''}`}>{symbol}</span>
              ))}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Passages({ section }) {
  const session = useSession();
  const level = useSessionState(selectLevels)[section.id];
  const pending = useSessionState(selectPendingLevels)[section.id];
  const pinned = useSessionState(selectPins)[section.id] != null;
  return (
    <>
      <ol className="passages">
        {section.passages.map((passage, index) => (
          <li key={passage.english}>
            <button
              type="button"
              className={`passage ${level === index + 1 ? 'is-current' : ''} ${pending === index + 1 && pending !== level ? 'is-pending' : ''}`}
              aria-pressed={level === index + 1}
              aria-label={`${section.name}第 ${index + 1} 乐段：${passage.name}`}
              onClick={() => session.setSectionLevel(section.id, index + 1)}
            >
              <span className="passage-number">{index + 1}</span>
              <span className="passage-name">{passage.name}</span>
              <span className="passage-english">{passage.english}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="stand-foot">
        {pinned
          ? <button type="button" className="release" onClick={() => session.releaseSection(section.id)}>指挥指定 · 交还乐队</button>
          : <span>跟随全队强度</span>}
        {level === 0 && <em>{pending ? '即将进入' : '休止'}</em>}
      </div>
    </>
  );
}

function EngineSwitch() {
  const session = useSession();
  const engine = useSessionState(selectEngine);
  const midiSupported = useSessionState(selectMidiSupported);
  const midiConnecting = useSessionState(selectMidiConnecting);
  const midiPorts = useSessionState(selectMidiPorts);
  const midiPortId = useSessionState(selectMidiPortId);
  const gmMode = useSessionState(selectGmMode);
  const outputLatencyMs = useSessionState(selectOutputLatency);

  return (
    <div className="engine-row" data-engine={engine}>
      <span className="engine-label">音源</span>
      <button
        type="button"
        className={`engine-option ${engine === 'stems' ? 'is-selected' : ''}`}
        aria-pressed={engine === 'stems'}
        onClick={() => session.setEngine('stems')}
      >
        内置音轨
      </button>
      <button
        type="button"
        className={`engine-option ${engine === 'midi' ? 'is-selected' : ''}`}
        aria-pressed={engine === 'midi'}
        disabled={!midiSupported || midiConnecting}
        title={midiSupported ? '通过 MIDI 驱动 Logic Pro 爵士大乐队' : '此浏览器不支持 Web MIDI，请使用 Chrome 或 Edge'}
        onClick={() => session.setEngine('midi')}
      >
        {midiConnecting ? '正在连接…' : 'Logic 大乐队 (MIDI)'}
      </button>
      {engine === 'midi' && (
        <select
          className="engine-port"
          aria-label="MIDI 输出端口"
          value={midiPortId ?? ''}
          onChange={(event) => session.selectMidiPort(event.target.value)}
        >
          {midiPorts.map((port) => <option key={port.id} value={port.id}>{port.name}</option>)}
        </select>
      )}
      {engine === 'midi' && (
        <label className="engine-gm" title="VirtualMIDISynth、Windows 自带 GS 音源等通用 MIDI 音源需要打开：自动为每个声部设置乐器，并去掉 Logic 专用的演奏法切换键">
          <input type="checkbox" checked={gmMode} onChange={(event) => session.setGeneralMidi(event.target.checked)} />
          GM 音源
        </label>
      )}
      {engine === 'midi' && gmMode && (
        <label className="engine-latency" title="音源发声需要的时间。乐队会提前这么多发出音符；听到的声音比手势慢就调大">
          延迟补偿
          <input
            type="number"
            min="0"
            max={MAX_OUTPUT_LATENCY_MS}
            step="10"
            value={outputLatencyMs}
            aria-label="延迟补偿（毫秒）"
            onChange={(event) => session.setOutputLatency(event.target.value)}
          />
          ms
        </label>
      )}
      {!midiSupported && <span className="engine-hint">当前浏览器不支持 Web MIDI，内置音轨可正常使用</span>}
    </div>
  );
}

export function MixerPanel() {
  const session = useSession();
  const band = useSessionState(selectEngine) === 'midi';
  const levels = useSessionState(selectLevels);
  const standby = useSessionState(selectStandby);
  const countIn = useSessionState(selectCountIn);
  const tracks = useSessionState(selectTracks);
  const selectedTrackIds = useSessionState(selectSelected);
  const activeTrackIds = useSessionState(selectActive);
  const isPlaying = useSessionState(selectIsPlaying);
  const playhead = useSessionState(selectPlayhead);
  const audioNotice = useSessionState(selectAudioNotice);
  const loopSeconds = useSessionState(selectLoopSeconds);

  const currentTime = playhead * loopSeconds;

  return (
    <section
      className="panel mixer-panel"
      aria-labelledby="tracks-title"
      data-audio-engine="web-audio"
      data-pitch-engine="soundtouch-audioworklet"
      data-active-track-count={activeTrackIds.length}
      data-playing={isPlaying}
      data-transport-position={currentTime.toFixed(3)}
    >
      <div className="mixer-header">
        <div>
          <div className="panel-kicker">THE BANDSTAND</div>
          <h2 id="tracks-title">{band ? '乐队席 · 每组三个乐段，随你搭配' : '选择进入现场的音轨'}</h2>
        </div>
        <div className="mixer-meta">
          <span>{band ? `${tracks.filter((track) => levels[track.id] > 0).length} / ${tracks.length} 组在演奏` : `${selectedTrackIds.length} / ${tracks.length} ARMED`}</span>
          <span className="meta-divider" />
          <span>{band ? `每段 ${PROJECT.loopBars} 小节` : `LOOP LENGTH ${formatTime(loopSeconds)}`}</span>
        </div>
      </div>

      <EngineSwitch />

      {band && <LeadSheet />}

      <div className={`track-grid ${band ? 'is-band' : ''}`}>
        {tracks.map((track) => {
          const isSelected = band ? levels[track.id] > 0 : selectedTrackIds.includes(track.id);
          return (
            <div className={`stand ${isSelected ? 'is-playing' : ''}`} key={track.id} style={{ '--track-color': track.color }} data-level={band ? levels[track.id] : undefined}>
            <button
              className={`track-card ${isSelected ? 'is-selected' : ''}`}
              title={band ? (isSelected ? '点按：这一组收住' : '点按：这一组进入') : undefined}
              type="button"
              onClick={() => session.toggleTrack(track.id)}
              aria-pressed={isSelected}
              data-track-id={track.id}
              data-track-active={activeTrackIds.includes(track.id)}
              data-track-phase={isSelected && isPlaying ? currentTime.toFixed(3) : ''}
            >
              <div className="track-card-top">
                <span className="track-index">{track.index}</span>
                <span className={`track-check ${isSelected ? 'is-checked' : ''}`} aria-hidden="true">
                  {isSelected && <Check size={13} strokeWidth={2.6} />}
                </span>
              </div>
              <div className="track-name">{track.name}</div>
              <div className="track-english">{track.english}</div>
              <div className="track-card-bottom">
                <span className="track-role">{track.role}</span>
                <span className="track-duration">{band ? `${track.parts.length} 人` : `${loopSeconds.toFixed(1)}s · ${PROJECT.bpm} BPM`}</span>
              </div>
              <span className="track-color-bar" />
            </button>
            {band && <Passages section={track} />}
            </div>
          );
        })}
      </div>

      <div className="transport-row">
        <div className="transport-main">
          <button className="transport-button" type="button" onClick={() => session.stopPlayback(true)} aria-label="回到开头" title="回到开头">
            <RotateCcw size={17} />
          </button>
          <button className="play-button" type="button" onClick={() => session.togglePlayback()} aria-label={isPlaying ? '暂停循环播放' : '开始循环播放'}>
            {isPlaying ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
            <span>{isPlaying ? '暂停循环' : '开始循环'}</span>
          </button>
          <button className="transport-button" type="button" onClick={() => session.stopPlayback(false)} aria-label="停止播放" title="停止播放">
            <Square size={16} fill="currentColor" />
          </button>
          {band && (
            <button
              className={`count-in-button ${standby ? 'is-armed' : ''}`}
              type="button"
              onClick={() => session.armCountIn()}
              aria-pressed={standby}
              title="右手打一小节预备拍，乐队在下一个强拍按你的速度进入"
            >
              <Hand size={16} />
              <span>{standby ? `预备拍 ${Math.min(countIn, CONDUCTING.countInBeats)} / ${CONDUCTING.countInBeats}` : '跟我起拍'}</span>
            </button>
          )}
        </div>
        <div className="timeline-wrap" aria-label="播放进度">
          <div className="timeline-labels"><span>{formatTime(currentTime)}</span><span>{formatTime(loopSeconds)}</span></div>
          <div className="timeline"><span className="timeline-progress" style={{ width: `${playhead * 100}%` }} /><span className="timeline-thumb" style={{ left: `${playhead * 100}%` }} /></div>
        </div>
        <div className="transport-status">{standby ? '看你的预备拍…' : isPlaying ? (band ? '乐队演奏中' : 'ALL SELECTED TRACKS LOOPING') : 'READY TO PLAY'}</div>
      </div>

      {audioNotice && <div className="audio-notice"><CircleAlert size={14} /> {audioNotice}</div>}
    </section>
  );
}
