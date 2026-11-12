import { useRef } from 'react';
import { Camera, CameraOff, Hand } from 'lucide-react';
import { STAGE_ZONES } from '../config/stage.js';
import { MAX_LEVEL } from '../config/bigBand.js';
import { SCENES } from '../score/form.js';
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
const selectScene = (state) => state.scene;
const selectPendingScene = (state) => state.pendingScene;

/** The whole vocabulary, in the order a conductor reaches for it. */
const LEGEND = [
  ['右手', '按拍型打拍', '速度跟拍点，拍幅定力度'],
  ['左手 张开', '抬高 / 放低', '全体更激昂 / 更安静'],
  ['左手 一二三指', '对着某一组', '该组奏第 1 / 2 / 3 乐段'],
  ['左手 握拳', '对着某一组', '该组下一拍收住'],
  ['左手 伸指', '最左侧曲式栏', '转入 A 段 / B 段'],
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
  const scene = useSessionState(selectScene);
  const pendingScene = useSessionState(selectPendingScene);
  const cueing = leftPose && leftPose !== 'open' && leftPose !== 'unknown';

  return (
    <div className="stage-plan" aria-label="乐队摆位">
      {STAGE_ZONES.map((zone) => {
        const aimed = leftZone === zone.id;
        const className = `zone zone-${zone.kind} ${aimed ? 'is-aimed' : ''} ${aimed && cueing ? 'is-cued' : ''}`;
        if (zone.kind === 'scene') {
          const info = SCENES.find(({ id }) => id === zone.scene);
          return (
            <button
              key={zone.id}
              type="button"
              className={`${className} ${scene === zone.scene ? 'is-current' : ''} ${pendingScene === zone.scene ? 'is-pending' : ''}`}
              style={zoneStyle(zone.rect)}
              onClick={() => session.setScene(zone.scene)}
              title={`转入 ${zone.scene} 段（${info.name}）`}
            >
              <strong>{zone.scene}</strong>
              <span>{info.name}</span>
            </button>
          );
        }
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
          </button>
        );
      })}
    </div>
  );
}

export function CameraPanel() {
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
          <span className="readout-label">HANDS</span>
          <strong>{handCount}/2</strong>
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
          className={`primary-button ${cameraState === 'ready' ? 'is-active' : ''}`}
          type="button"
          onClick={toggleCamera}
          disabled={cameraState === 'loading'}
        >
          {cameraState === 'ready' ? <CameraOff size={16} /> : <Camera size={16} />}
          {cameraState === 'loading' ? '正在连接…' : cameraState === 'ready' ? '关闭摄像头' : '启动摄像头'}
        </button>
        <div className="camera-note">
          {band
            ? '左手伸到哪一组上方，手势就给哪一组；没有摄像头时也可以直接点按各组。'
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
