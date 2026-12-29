import { Check, Circle, CircleAlert, Hand, Pause, Play, RotateCcw, Square } from 'lucide-react';
import { LOCAL_PORT_ID, MAX_OUTPUT_LATENCY_MS } from '../config/generalMidi.js';
import { CONDUCTING, PROJECT } from '../config/project.js';
import { cadenzaForScene } from '../score/cadenzas.js';
import { PLAYING_ROLE, selectSoloSection, selectSounding } from './bandText.js';
import { KEYS, SCENES, keyById } from '../score/form.js';
import { transposeSymbol, transposeText } from '../score/harmony.js';
import { formatTime } from '../lib/math.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectTracks = (state) => state.tracks;
const selectEngine = (state) => state.engine;
const selectMidiSupported = (state) => state.midiSupported;
const selectMidiConnecting = (state) => state.midiConnecting;
const selectMidiPorts = (state) => state.midiPorts;
const selectMidiPortId = (state) => state.midiPortId;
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
const selectGuest = (state) => state.guest;
const selectKey = (state) => state.key;
const selectPendingKey = (state) => state.pendingKey;
const selectCadenzaPlaying = (state) => state.cadenzaPhase === 'playing';
const selectBar = (state) => state.bar;
const selectBeat = (state) => state.beat;
const selectStandby = (state) => state.standby;
const selectCountIn = (state) => state.countIn;
const selectTakeRecording = (state) => state.takeRecording;
const selectTakeSeconds = (state) => state.takeSeconds;

/** The changes of the chorus being played, with the bar the band is in. */
export function LeadSheet() {
  const session = useSession();
  const scene = useSessionState(selectScene);
  const pendingScene = useSessionState(selectPendingScene);
  const bar = useSessionState(selectBar);
  const beat = useSessionState(selectBeat);
  const isPlaying = useSessionState(selectIsPlaying);
  const key = keyById(useSessionState(selectKey));
  const pendingKey = useSessionState(selectPendingKey);
  const cadenzaPlaying = useSessionState(selectCadenzaPlaying);
  const cadenza = cadenzaForScene(scene);
  const current = cadenza ? cadenza.scene : SCENES.find(({ id }) => id === scene);
  const spell = { flats: key.flats };

  return (
    <div className="lead-sheet" data-scene={scene} data-key={key.id}>
      <div className="scene-tabs" role="group" aria-label="曲段">
        {SCENES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`scene-tab ${item.id === scene ? 'is-current' : ''} ${item.id === pendingScene ? 'is-pending' : ''}`}
            aria-pressed={item.id === scene}
            disabled={cadenzaPlaying}
            onClick={() => session.setScene(item.id)}
          >
            <strong>{item.id}</strong>
            <span>{item.name}<small>{item.id === pendingScene ? '下一乐句进入' : transposeText(item.key, key.semitones, spell)}</small></span>
          </button>
        ))}
        <div className="key-picker" role="group" aria-label="调性">
          {KEYS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`key-option ${item.id === key.id ? 'is-current' : ''} ${item.id === pendingKey ? 'is-pending' : ''}`}
              aria-pressed={item.id === key.id}
              disabled={cadenzaPlaying}
              title={cadenzaPlaying ? '华彩进行中，奏完才能转调' : '下一乐句转调'}
              onClick={() => session.setKey(item.id)}
            >
              <strong>{item.name}</strong>
              <small>{item.id === pendingKey ? '下一乐句转调' : item.label}</small>
            </button>
          ))}
        </div>
        {cadenza && (
          <div className="scene-tab is-current is-cadenza" aria-current="true">
            <strong>{cadenza.scene.id}</strong>
            <span>{cadenza.scene.name}<small>{cadenza.scene.key} · 乐队接句</small></span>
          </div>
        )}
      </div>
      <ol className="changes">
        {current.bars.map((chords, index) => {
          const symbols = chords.split(' ');
          const here = isPlaying && index === bar;
          return (
            <li key={index} className={`${here ? 'is-here' : ''} ${index % PROJECT.phraseBars === 0 ? 'starts-phrase' : ''}`}>
              <span className="bar-number">{index + 1}</span>
              {symbols.map((symbol, half) => (
                <span key={half} className={`chord ${here && Math.floor(beat / (PROJECT.beatsPerBar / symbols.length)) === half ? 'is-sounding' : ''}`}>{transposeSymbol(symbol, key.semitones, spell)}</span>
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
  const soloing = useSessionState(selectSoloSection) === section.id;
  const guest = useSessionState(selectGuest);
  const guided = Boolean(guest?.sections.includes(section.id)) && !soloing;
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
              disabled={guided || soloing}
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
        {soloing
          ? <span className="is-soloing">华彩独奏中 · 不受手势控制</span>
          : guided
          ? <span className="is-guest">第二位指挥{guest.lead === section.id ? ' · 领奏' : '带领'}</span>
          : pinned
          ? <button type="button" className="release" onClick={() => session.releaseSection(section.id)}>指挥指定 · 交还乐队</button>
          : <span>跟随全队强度</span>}
        {level === 0 && !soloing && <em>{pending ? '即将进入' : '休止'}</em>}
      </div>
    </>
  );
}

export function EngineSwitch() {
  const session = useSession();
  const engine = useSessionState(selectEngine);
  const midiSupported = useSessionState(selectMidiSupported);
  const midiConnecting = useSessionState(selectMidiConnecting);
  const midiPorts = useSessionState(selectMidiPorts);
  const midiPortId = useSessionState(selectMidiPortId);
  const win = useSessionState(s => s.windowsBand);
  const latency = useSessionState(s => s.latencyMs);
  const busy = useSessionState(selectTakeRecording);
  const playing = useSessionState(selectIsPlaying);

  return (
    <div className="engine-row" data-engine={engine}>
      <button type="button" className={'engine-option' + (win ? ' is-selected' : '')}
        aria-pressed={win} disabled={midiConnecting || busy}
        onClick={() => session.setEngine('midi', true)}>
        Windows 大乐队
      </button>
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
        className={`engine-option ${engine === 'midi' && !win ? 'is-selected' : ''}`}
        aria-pressed={engine === 'midi' && !win}
        disabled={!midiSupported || midiConnecting}
        title={midiSupported ? '通过 MIDI 驱动 Logic Pro 爵士大乐队' : '此浏览器不支持 Web MIDI，请使用 Chrome 或 Edge'}
        onClick={() => session.setEngine('midi')}
      >
        Logic 大乐队 (MIDI)
      </button>
      {midiConnecting && <span className="engine-hint" role="status">正在连接…</span>}
      {engine === 'midi' && (
        <select
          className="engine-port"
          aria-label="MIDI 输出端口"
          disabled={busy || midiConnecting}
          value={midiPortId ?? ''}
          onChange={(event) => session.selectMidiPort(event.target.value)}
        >
          {!midiPortId && <option value="">选择输出端口</option>}
          {midiPorts.map((port) => <option key={port.id} value={port.id}>{port.name}</option>)}
        </select>
      )}
      {win && midiPortId && midiPortId !== LOCAL_PORT_ID &&
        <label className="engine-hint" title="停播后调节。声音偏慢时可增大补偿">补偿 <input aria-label="延迟补偿" type="number" min="0" max={MAX_OUTPUT_LATENCY_MS} step="5"
          disabled={busy || playing} value={latency} onChange={e => session.setLatency(e.target.value)} /> ms</label>}
    </div>
  );
}

const stamp = () => {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
};

/** Records the performance and hands it over as a file: WAV from the loops, MIDI from the big band. */
function RecordButton({ band }) {
  const session = useSession();
  const recording = useSessionState(selectTakeRecording);
  const seconds = useSessionState(selectTakeSeconds);

  const toggle = async () => {
    if (!recording) {
      await session.startTake();
      return;
    }
    const take = await session.stopTake();
    if (!take) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(take.blob);
    link.download = `模拟指挥-${stamp()}.${take.extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };

  return (
    <button
      className={`record-button ${recording ? 'is-recording' : ''}`}
      type="button"
      onClick={toggle}
      aria-pressed={recording}
      title={band ? '把这次指挥录成 MIDI 文件：保留通道和演奏时间，Windows 模式包含乐器设置' : '把这次指挥录成 WAV 音频：和你听到的完全一样'}
    >
      <Circle size={13} fill="currentColor" />
      <span>{recording ? `停止并下载 ${formatTime(seconds)}` : band ? '录制 MIDI' : '录制 WAV'}</span>
    </button>
  );
}

export function Transport() {
  const session = useSession();
  const band = useSessionState(selectEngine) === 'midi';
  const standby = useSessionState(selectStandby);
  const countIn = useSessionState(selectCountIn);
  const isPlaying = useSessionState(selectIsPlaying);
  const playhead = useSessionState(selectPlayhead);
  const audioNotice = useSessionState(selectAudioNotice);
  const loopSeconds = useSessionState(selectLoopSeconds);
  const bar = useSessionState(selectBar);
  const beat = useSessionState(selectBeat);

  const currentTime = playhead * loopSeconds;

  return (
    <>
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
          <RecordButton band={band} />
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
          <div className="timeline-labels">
            <span>{band ? `第 ${bar + 1} 小节 · 第 ${beat + 1} 拍` : formatTime(currentTime)}</span>
            <span>{band ? `${PROJECT.loopBars} 小节` : formatTime(loopSeconds)}</span>
          </div>
          <div className="timeline"><span className="timeline-progress" style={{ width: `${playhead * 100}%` }} /><span className="timeline-thumb" style={{ left: `${playhead * 100}%` }} /></div>
        </div>
        <div className="transport-status">{standby ? '看你的预备拍…' : isPlaying ? (band ? '乐队演奏中' : 'ALL SELECTED TRACKS LOOPING') : 'READY TO PLAY'}</div>
      </div>

      {audioNotice && <div className="audio-notice"><CircleAlert size={14} /> {audioNotice}</div>}
    </>
  );
}

export function MixerPanel() {
  const session = useSession();
  const band = useSessionState(selectEngine) === 'midi';
  const levels = useSessionState(selectLevels);
  const tracks = useSessionState(selectTracks);
  const selectedTrackIds = useSessionState(selectSelected);
  const activeTrackIds = useSessionState(selectActive);
  const isPlaying = useSessionState(selectIsPlaying);
  const playhead = useSessionState(selectPlayhead);
  const loopSeconds = useSessionState(selectLoopSeconds);
  const sounding = useSessionState(selectSounding);
  const guest = useSessionState(selectGuest);
  const soloist = useSessionState(selectSoloSection);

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
          <h2 id="tracks-title">{band ? 'After Hours · 爵士大乐队' : '选择进入现场的音轨'}</h2>
        </div>
        <div className="mixer-meta">
          <span>{band ? `${tracks.filter((track) => levels[track.id] > 0 || track.id === soloist).length} / ${tracks.length} 组待命或演奏` : `${selectedTrackIds.length} / ${tracks.length} ARMED`}</span>
          <span className="meta-divider" />
          <span>{band ? `每段 ${PROJECT.loopBars} 小节` : `LOOP LENGTH ${formatTime(loopSeconds)}`}</span>
        </div>
      </div>

      <div className={`track-grid ${band ? 'is-band' : ''}`}>
        {tracks.map((track) => {
          const isSelected = band ? levels[track.id] > 0 || soloist === track.id : selectedTrackIds.includes(track.id);
          const hit = band && sounding[track.id];
          return (
            <div className={`stand ${isSelected ? 'is-playing' : ''}`} key={track.id} style={{ '--track-color': track.color }} data-level={band ? levels[track.id] : undefined}>
            <button
              className={`track-card ${isSelected ? 'is-selected' : ''}`}
              disabled={band && (soloist === track.id || guest?.sections.includes(track.id))}
              data-attack={hit?.kind}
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
                <span className="track-role">{hit ? PLAYING_ROLE[hit.kind] : track.role}</span>
                <span className="track-duration">{band ? `${track.parts.length} 人` : `${loopSeconds.toFixed(1)}s · ${PROJECT.bpm} BPM`}</span>
              </div>
              <span className="track-color-bar" />
            </button>
            {band && <Passages section={track} />}
            </div>
          );
        })}
      </div>

      {!band && <Transport />}
    </section>
  );
}
