import { useEffect, useRef } from 'react';
import { Camera, CameraOff, Hand } from 'lucide-react';
import { STAGE_ZONES } from '../config/stage.js';
import { MAX_LEVEL } from '../config/bigBand.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { SECTION_BY_ID } from './bandText.js';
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
const selectGestureRecordingAvailable = (state) => state.gestureRecordingAvailable;
const selectGestureRecordingLimited = (state) => state.gestureRecordingLimited;
const selectTooClose = (state) => state.tooClose;
const selectPeople = (state) => state.people;
const selectGuest = (state) => state.guest;

const BAND_RULES = new Map(PRESET_BY_ENGINE.midi.rules.map((rule) => [rule.id, rule]));

/** The whole vocabulary, in the order a conductor reaches for it. */
const LEGEND = [
  ['右手', '按拍型打拍', '速度跟拍点，拍幅定力度'],
  ['左手 张开', '抬高 / 放低', '全体更激昂 / 更安静'],
  ['左手 一二三指', '停在某一组上', '该组奏第 1 / 2 / 3 乐段'],
  ['左手 握拳', '停在某一组上', '该组下一拍收住'],
  ['双手 同一手形', '都停住不动', '张开：全体合奏 · 一指 / 二指：A / B 段 · 三指：转调 · 握拳：全体收束'],
  ['第二个人', '站到指挥旁边举手', '带领管乐三组：手低 / 中 / 高 = 第 1 / 2 / 3 乐段 · 握拳：管乐休止'],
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
  const cueing = leftPose && leftPose !== 'open' && leftPose !== 'unknown';
  const arming = BAND_RULES.get(armingRule)?.ui;

  return (
    <div className="stage-plan" aria-label="乐队摆位">
      {STAGE_ZONES.map((zone) => {
        const aimed = leftZone === zone.id;
        const className = `zone zone-${zone.kind} ${aimed ? 'is-aimed' : ''} ${aimed && cueing ? 'is-cued' : ''}`;
        const section = SECTION_BY_ID.get(zone.id);
        const level = levels[zone.id];
        const pending = pendingLevels[zone.id];
        return (
          <button
            key={zone.id}
            type="button"
            className={`${className} ${level === 0 ? 'is-resting' : ''} ${pending != null && pending !== level ? 'is-pending' : ''}`}
            style={{ ...zoneStyle(zone.rect), '--track-color': section.color }}
            data-zone={zone.id}
            data-level={level}
            onClick={() => session.setSectionLevel(zone.id, (level + 1) % (MAX_LEVEL + 1))}
            title={`点按切换${section.name}的乐段`}
          >
            <span className="zone-name">{section.name}{pins[zone.id] != null && <i>指定</i>}</span>
            <span className="zone-passage">{level ? section.passages[level - 1].name : '休止'}</span>
            <span className="zone-pips" aria-hidden="true">
              {Array.from({ length: MAX_LEVEL }, (_, index) => (
                <b key={index} className={`${index < level ? 'is-on' : ''} ${pending != null && index < pending ? 'is-next' : ''}`} />
              ))}
            </span>
            {arming?.zone === zone.id && <span className="zone-arming" style={{ '--progress': armingProgress }} />}
          </button>
        );
      })}
      {arming && (
        <div className={`arming-banner ${arming.zone ? '' : 'is-ensemble'}`} role="status">
          <span>{arming.text}</span>
          <i style={{ '--progress': armingProgress }} />
        </div>
      )}
    </div>
  );
}

const releaseGestureDownload = (download) => {
  if (download.current) URL.revokeObjectURL(download.current.url);
  download.current = null;
};

export function CameraPanel() {
  const session = useSession();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const gestureDownload = useRef(null);
  const cameraState = useSessionState(selectCameraState);
  const cameraMessage = useSessionState(selectCameraMessage);
  const modelState = useSessionState(selectModelState);
  const handCount = useSessionState(selectHandCount);
  const backend = useSessionState(selectBackend);
  const inferenceMs = useSessionState(selectInferenceMs);
  const beatBpm = useSessionState(selectBeatBpm);
  const band = useSessionState(selectEngine) === 'midi';
  const recording = useSessionState(selectRecording);
  const gestureRecordingAvailable = useSessionState(selectGestureRecordingAvailable);
  const gestureRecordingLimited = useSessionState(selectGestureRecordingLimited);
  const tooClose = useSessionState(selectTooClose);
  const people = useSessionState(selectPeople);
  const guest = useSessionState(selectGuest);

  useEffect(() => () => releaseGestureDownload(gestureDownload), []);

  /** Saves what the tracker saw as a JSON file, to tune recognition against real conducting. */
  const toggleRecording = () => {
    const frames = session.toggleRecording();
    if (!frames) return;
    if (gestureDownload.current?.frames !== frames) {
      releaseGestureDownload(gestureDownload);
      gestureDownload.current = {
        frames,
        url: URL.createObjectURL(new Blob([JSON.stringify(frames)], { type: 'application/json' })),
        filename: `conducting-${Date.now()}.json`,
      };
    }
    const { url, filename } = gestureDownload.current;
    const link = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
  };

  const discardRecording = () => {
    releaseGestureDownload(gestureDownload);
    session.discardGestureRecording();
  };

  const cameraOpen = cameraState === 'ready' || cameraState === 'loading';
  const toggleCamera = () =>
    cameraOpen
      ? session.stopCamera()
      : session.startCamera(videoRef.current, canvasRef.current);

  return (
    <div className="panel camera-panel">
      <div className="panel-header">
        <div>
          <div className="panel-kicker">THE STAGE</div>
          <h2>{band ? '舞台 · 乐队摆位' : '指挥视窗'}</h2>
        </div>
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
          <strong data-people={handCount ? people : 0}>{handCount ? people : 0} 人{band && guest ? ` · 管乐第 ${guest.level} 乐段` : ''}</strong>
        </div>
        {cameraState === 'ready' && (
          <div className="stage-readout readout-bottom-right">
            <span className="readout-label">
              {backend === 'worker' ? 'WORKER' : 'MAIN THREAD'}
              {inferenceMs != null ? ` · ${inferenceMs} MS` : ''}
            </span>
            <strong>BEAT {beatBpm ?? '--'} BPM</strong>
          </div>
        )}
      </div>

      <div className="camera-actions">
        <button
          className={`primary-button ${cameraOpen ? 'is-active' : ''}`}
          type="button"
          onClick={toggleCamera}
        >
          {cameraOpen ? <CameraOff size={16} /> : <Camera size={16} />}
          {cameraState === 'loading' ? '取消摄像头启动' : cameraOpen ? '关闭摄像头' : '启动摄像头'}
        </button>
        {(cameraState === 'ready' || gestureRecordingAvailable) && (
          <button className={`ghost-button ${recording ? 'is-active' : ''}`} type="button" onClick={toggleRecording} title="把识别到的手部轨迹存成文件，用来按你的真实动作调校识别">
            {recording ? '停止并保存' : gestureRecordingAvailable ? '保存手势数据' : '录制手势数据'}
          </button>
        )}
        {gestureRecordingAvailable && (
          <button className="ghost-button" type="button" onClick={discardRecording}>
            丢弃这段手势数据
          </button>
        )}
        <div className={`camera-note ${band && tooClose ? 'is-warning' : ''}`}>
          {gestureRecordingLimited ? <span role="status">已达到手势录制上限</span> : band && tooClose
            ? '手离摄像头太近了：打拍时手会冲出画面、被拍糊。请后退到上半身都在画面里。'
            : band
            ? '手势要停住约半秒才生效，进度条走满即发出；移动中的手不会触发。没有摄像头时可以直接点按各组。'
            : '金色是右手（速度），青色是左手（音量与提示）。'}
        </div>
      </div>

      {band && (
        <dl className="legend">
          {LEGEND.map(([hand, gesture, effect]) => (
            <div key={hand + gesture}><dt>{hand}</dt><dd><span>{gesture}</span>{effect}</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}
