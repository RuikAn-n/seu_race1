import { useRef } from 'react';
import { Camera, CameraOff, Hand } from 'lucide-react';
import { STAGE_ZONES } from '../config/stage.js';
import { MAX_LEVEL } from '../config/bigBand.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { PLAYING_ROLE, SECTION_BY_ID, selectExchange, selectSoloSection, selectSounding, zoneName } from './bandText.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectCameraState = (state) => state.cameraState;
const selectCameraMessage = (state) => state.cameraMessage;
const selectModelState = (state) => state.modelState;
const selectHandCount = (state) => state.handState.count;
const selectBackend = (state) => state.trackerBackend;
const selectInferenceMs = (state) => state.inferenceMs;
const selectBeatBpm = (state) => state.beatBpm;
const selectEngine = (state) => state.engine;
const selectLevels = (state) => state.levels;
const selectPendingLevels = (state) => state.pendingLevels;
const selectPins = (state) => state.pins;
const selectLeftZone = (state) => state.leftZone;
const selectLeftPose = (state) => state.leftPose;
const selectArmingRule = (state) => state.armingRule;
const selectArmingProgress = (state) => state.armingProgress;
const selectRecording = (state) => state.recording;
const selectTooClose = (state) => state.tooClose;
const selectPeople = (state) => state.people;
const selectGuest = (state) => state.guest;
const selectPlaying = (state) => state.isPlaying;

const BAND_RULES = new Map(PRESET_BY_ENGINE.midi.rules.map((rule) => [rule.id, rule]));

/** The whole vocabulary, in the order a conductor reaches for it. */
const LEGEND = [
  ['右手', '打四拍', '速度跟拍点，强拍大幅落手可带出鼓重音'],
  ['左手 张开', '抬高 / 放低', '全体更激昂 / 更安静'],
  ['左手 一二三指', '停在某一组上', '点奏 1 / 2 / 3 下，随后进入对应乐段'],
  ['左手 握拳', '停在某一组上', '该组在下个摇摆八分音符收住'],
  ['双手 同一手形', '都停住不动', '张开：全体合奏 · 一指 / 二指：A / B 段 · 三指：转调 · 握拳：全体收束'],
  ['第二位指挥', '一指萨克斯 · 二指小号 · 三指长号', '抬高手加强，张掌带三组，握拳收管乐。华彩时轻声接句。'],
];

const zoneStyle = ([left, top, right, bottom]) => ({
  left: `${left * 100}%`,
  top: `${top * 100}%`,
  width: `${(right - left) * 100}%`,
  height: `${(bottom - top) * 100}%`,
});

/** The seating plan, laid over the camera picture: gestures land on the group they are made over. */
function StagePlan() {
  const session = useSession();
  const levels = useSessionState(selectLevels);
  const pendingLevels = useSessionState(selectPendingLevels);
  const pins = useSessionState(selectPins);
  const leftZone = useSessionState(selectLeftZone);
  const leftPose = useSessionState(selectLeftPose);
  const armingRule = useSessionState(selectArmingRule);
  const armingProgress = useSessionState(selectArmingProgress);
  const sounding = useSessionState(selectSounding);
  const guest = useSessionState(selectGuest);
  const soloist = useSessionState(selectSoloSection);
  const cueing = leftPose && leftPose !== 'open' && leftPose !== 'unknown';
  const arming = BAND_RULES.get(armingRule)?.ui;

  return (
    <div className="stage-plan" aria-label="乐队摆位">
      {STAGE_ZONES.map((zone) => {
        const solo = soloist === zone.id;
        const guided = guest?.sections.includes(zone.id);
        const aimed = leftZone === zone.id && !solo && !guided;
        const className = `zone zone-${zone.kind} ${aimed ? 'is-aimed' : ''} ${aimed && cueing ? 'is-cued' : ''}`;
        const section = SECTION_BY_ID.get(zone.id);
        const level = levels[zone.id];
        const pending = pendingLevels[zone.id];
        const hit = sounding[zone.id];
        const badge = solo ? '独奏' : guided ? guest.lead === zone.id ? '2 号领奏' : '2 号'
          : pins[zone.id] != null ? '指定' : '';
        return (
          <button
            key={zone.id}
            type="button"
            className={`${className} ${!solo && level === 0 ? 'is-resting' : ''} ${pending != null && pending !== level && !solo ? 'is-pending' : ''}`}
            style={{ ...zoneStyle(zone.rect), '--track-color': section.color }}
            data-zone={zone.id}
            data-level={level}
            data-attack={hit?.kind}
            disabled={solo || guided}
            onClick={() => session.setSectionLevel(zone.id, (level + 1) % (MAX_LEVEL + 1))}
            title={solo ? '华彩独奏中' : guided ? '第二位指挥带领' : `点按切换${section.name}的乐段`}
          >
            <span className="zone-name">{section.name}{badge && <i>{badge}</i>}</span>
            <span className="zone-passage">{solo ? '自由速度' : level ? section.passages[level - 1].name : '休止'}</span>
            {hit && <span key={hit.at} className="zone-attack" aria-hidden="true" style={{ '--touch': hit.velocity / 127 }} />}
            <span className="zone-pips" aria-hidden="true">
              {Array.from({ length: MAX_LEVEL }, (_, index) => (
                <b key={index} className={`${index < level ? 'is-on' : ''} ${pending != null && index < pending ? 'is-next' : ''}`} />
              ))}
            </span>
            {aimed && arming?.zone === zone.id && <span className="zone-arming" style={{ '--progress': armingProgress }} />}
          </button>
        );
      })}
      {arming && !(arming.zone && (arming.zone === soloist || guest?.sections.includes(arming.zone))) && (
        <div className={`arming-banner ${arming.zone ? '' : 'is-ensemble'}`} role="status">
          <span>{arming.text}</span>
          <i style={{ '--progress': armingProgress }} />
        </div>
      )}
    </div>
  );
}

/** The response is timed to MIDI attacks, independently of gesture recognition. */
function Exchange() {
  const hit = useSessionState(selectExchange);
  const guest = useSessionState(selectGuest);
  const solo = useSessionState(selectSoloSection);
  const playing = useSessionState(selectPlaying);
  const partner = guest?.focus === solo && solo ? '长号回应独奏' : zoneName(guest?.lead) || (solo === 'saxes' ? '铜管两组' : '管乐三组');
  const owner = guest ? `双人 · ${guest.level ? partner : '管乐收住'}` : '主指挥';
  const caller = hit?.source === 'guest' ? '第二位指挥' : hit?.source === 'conductor' ? '主指挥' : null;
  return (
    <div className="exchange" data-role={hit?.kind} data-section={hit?.sectionId} data-source={hit?.source}
      style={{ '--track-color': SECTION_BY_ID.get(hit?.sectionId)?.color }} aria-label="乐队回应">
      <span>{owner}</span>
      {hit ? (
        <strong>
          {hit.respondsTo ? `${zoneName(hit.respondsTo)} → ` : caller ? `${caller} · ` : ''}
          <b>{zoneName(hit.sectionId)}</b> {PLAYING_ROLE[hit.kind]}
        </strong>
      ) : <strong>{!playing ? '开始后点选一组，听它接句' : solo ? '为独奏留白' : '等待提示'}</strong>}
    </div>
  );
}

export function CameraPanel({ children }) {
  const session = useSession();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const cameraState = useSessionState(selectCameraState);
  const cameraMessage = useSessionState(selectCameraMessage);
  const modelState = useSessionState(selectModelState);
  const handCount = useSessionState(selectHandCount);
  const backend = useSessionState(selectBackend);
  const inferenceMs = useSessionState(selectInferenceMs);
  const beatBpm = useSessionState(selectBeatBpm);
  const band = useSessionState(selectEngine) === 'midi';
  const recording = useSessionState(selectRecording);
  const tooClose = useSessionState(selectTooClose);
  const people = useSessionState(selectPeople);
  const guest = useSessionState(selectGuest);

  /** Saves what the tracker saw as a JSON file, to tune recognition against real conducting. */
  const toggleRecording = () => {
    const frames = session.toggleRecording();
    if (!frames) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(frames)], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `conducting-${Date.now()}.json` });
    link.click();
    URL.revokeObjectURL(url);
  };

  const toggleCamera = () =>
    cameraState === 'ready'
      ? session.stopCamera()
      : session.startCamera(videoRef.current, canvasRef.current);

  return (
    <div className="panel camera-panel">
      <div className="panel-header">
        <div>
          <div className="panel-kicker">THE STAGE</div>
          <h2>{band ? '舞台 · 乐队摆位' : '指挥视窗'}</h2>
        </div>
        {band && cameraState === 'ready' && <span className="hand-tempo">手势 {beatBpm ?? '--'} BPM</span>}
        <div className={`connection-state ${cameraState}`}>{cameraMessage}</div>
      </div>

      <div className={`stage-viewport ${band ? 'has-plan' : ''}`}>
        <div className="stage-media" aria-label="手势摄像头画面">
          <video ref={videoRef} autoPlay muted playsInline />
          <canvas ref={canvasRef} />
        </div>
        {band && <StagePlan />}
        {cameraState !== 'ready' && !band && (
          <div className="stage-empty">
            <div className="empty-icon"><Hand size={30} strokeWidth={1.2} /></div>
            <strong>{cameraState === 'error' ? '无法读取摄像头' : '等待你的手势'}</strong>
            <span>{cameraState === 'error' ? '仍可先选择音轨并试听循环' : '启动摄像头后，双手会出现在这里'}</span>
          </div>
        )}
        <div className="stage-readout readout-top-left" data-tracker-backend={backend ?? ''}>
          <span className="readout-label">INPUT</span>
          <strong>{modelState === 'ready' ? 'MEDIAPIPE HANDS' : 'CAMERA OFFLINE'}</strong>
        </div>
        <div className="stage-readout readout-top-right">
          <span className="readout-label">HANDS {handCount}/4</span>
          <strong data-people={handCount ? people : 0}>{handCount ? people : 0} 人{band && guest ? guest.level ? ` · 管乐第 ${guest.level} 乐段` : ' · 管乐休止' : ''}</strong>
        </div>
        {!band && cameraState === 'ready' && (
          <div className="stage-readout readout-bottom-right">
            <span className="readout-label">
              {backend === 'worker' ? 'WORKER' : 'MAIN THREAD'}
              {inferenceMs != null ? ` · ${inferenceMs} MS` : ''}
            </span>
            <strong>BEAT {beatBpm ?? '--'} BPM</strong>
          </div>
        )}
      </div>

      {band && <Exchange />}
      <div className="camera-actions">
        <button
          className={`primary-button ${cameraState === 'ready' ? 'is-active' : ''}`}
          type="button"
          onClick={toggleCamera}
          disabled={cameraState === 'loading'}
        >
          {cameraState === 'ready' ? <CameraOff size={16} /> : <Camera size={16} />}
          {cameraState === 'loading' ? '正在连接…' : cameraState === 'ready' ? '关闭摄像头' : '启动摄像头'}
        </button>
        {cameraState === 'ready' && (
          <button className={`ghost-button ${recording ? 'is-active' : ''}`} type="button" onClick={toggleRecording} title="把识别到的手部轨迹存成文件，用来按你的真实动作调校识别">
            {recording ? '停止并保存' : '录制手势数据'}
          </button>
        )}
        <div className={`camera-note ${band && tooClose ? 'is-warning' : ''}`}>
          {band && tooClose
            ? '手离摄像头太近了：打拍时手会冲出画面、被拍糊。请后退到上半身都在画面里。'
            : band
            ? '左手定住 0.3 秒点奏，握拳约 0.2 秒收住。双手同形保持半秒。也可以直接点乐组。'
            : '金色是右手（速度），青色是左手（音量与提示）。'}
        </div>
      </div>
      {children}
    </div>
  );
}

export function GestureGuide() {
  return (
    <details className="gesture-guide">
      <summary>手势速查 · 单人和双人指挥</summary>
      <dl className="legend">
        {LEGEND.map(([hand, gesture, effect]) => (
          <div key={hand + gesture}><dt>{hand}</dt><dd><span>{gesture}</span>{effect}</dd></div>
        ))}
      </dl>
    </details>
  );
}
