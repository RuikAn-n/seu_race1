import { useEffect, useRef } from 'react';
import { PARAMS, PROJECT } from '../config/project.js';
import { referenceSwingPosition, SWING_BEAT_MS } from '../features/referenceSwing.js';
import { TIERS } from '../config/bigBand.js';
import { clamp } from '../lib/math.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { POSE_LABELS, intentText, zoneName } from './bandText.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectEngine = (state) => state.engine;
const selectGestureLabel = (state) => state.gestureLabel;
const selectTempo = (state) => state.tempo;
const selectVolume = (state) => state.volume;
const selectLeftHeight = (state) => state.leftHeight;
const selectPresetLabel = (state) => state.presetLabel;
const selectActiveRules = (state) => state.activeRules;
const selectPendingRules = (state) => state.pendingRules;
const selectLeftPose = (state) => state.leftPose;
const selectLeftZone = (state) => state.leftZone;
const selectLastTrigger = (state) => state.lastTrigger;
const selectConductedBeat = (state) => state.conductedBeat;
const selectPulseCount = (state) => state.pulseCount;
const selectBeat = (state) => state.beat;
const selectBar = (state) => state.bar;
const selectIsPlaying = (state) => state.isPlaying;
const selectBeatBpm = (state) => state.beatBpm;
const selectBeatSize = (state) => state.beatSize;
const selectEnergy = (state) => state.energy;
const selectTier = (state) => state.tier;
const selectPendingTier = (state) => state.pendingTier;
const selectPendingLevels = (state) => state.pendingLevels;
const selectCameraReady = (state) => state.cameraState === 'ready';

function ReferenceMetronome() {
  const ball = useRef(null);

  useEffect(() => {
    const element = ball.current;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame;
    const draw = (timestamp) => {
      const position = reducedMotion.matches
        ? Math.round(timestamp / SWING_BEAT_MS) % 2
        : referenceSwingPosition(timestamp);
      element.style.left = `${position * 100}%`;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="reference-metronome" role="group" aria-label="参考节拍器">
      <div className="reference-metronome-label">
        <span className="metric-label">参考节拍</span>
        <strong>{PROJECT.bpm} BPM</strong>
      </div>
      <div className="reference-metronome-track" aria-hidden="true">
        <span ref={ball} className="reference-metronome-ball" />
      </div>
      <div className="tempo-note">开启摄像头后，右手左右摆动即播放。接近参考节奏时使用 90 BPM；停住或出画超过 0.3 秒即暂停。</div>
    </div>
  );
}

/** The 4/4 figure as the conductor draws it; the node of the beat just given lights up. */
const FIGURE = [
  { beat: 1, x: 60, y: 86 },
  { beat: 2, x: 18, y: 66 },
  { beat: 3, x: 104, y: 66 },
  { beat: 4, x: 76, y: 42 },
];

function BeatFigure() {
  const conductedBeat = useSessionState(selectConductedBeat);
  const pulseCount = useSessionState(selectPulseCount);
  const beatBpm = useSessionState(selectBeatBpm);
  const beatSize = useSessionState(selectBeatSize);
  const beat = useSessionState(selectBeat);
  const bar = useSessionState(selectBar);
  const isPlaying = useSessionState(selectIsPlaying);
  const cameraReady = useSessionState(selectCameraReady);

  const reading = conductedBeat
    ? `认出第 ${conductedBeat} 拍`
    : beatBpm
      ? '已识别右手节拍'
      : '等待右手左右摆动';

  return (
    <div className="beat-block" data-conducted-beat={conductedBeat ?? ''}>
      {!cameraReady && <svg className="beat-figure" viewBox="0 0 122 100" role="img" aria-label={`四拍拍型，${reading}`}>
        <path className="figure-path" d="M60 6 L60 86 Q44 44 18 66 Q60 22 104 66 Q100 34 76 42 Q60 34 60 6" />
        {FIGURE.map((node) => (
          <g key={`${node.beat}-${conductedBeat === node.beat ? pulseCount : 0}`} className={`figure-node ${conductedBeat === node.beat ? 'is-lit' : ''}`}>
            <circle cx={node.x} cy={node.y} r="9" />
            <text x={node.x} y={node.y + 3.5}>{node.beat}</text>
          </g>
        ))}
      </svg>}
      <div className="beat-reading">
        <div className="metric-label">YOUR BEAT · 你的拍子</div>
        <strong key={pulseCount} className={pulseCount ? 'pulse-flash' : ''}>{beatBpm ? `${beatBpm} BPM` : '-- BPM'}</strong>
        <span>{reading}</span>
        {!cameraReady && <span>拍幅 {beatSize == null ? '--' : `${Math.round(beatSize * 100)}%`}</span>}
        <div className="metric-label band-count-label">THE BAND · 乐队</div>
        <div className="band-count" aria-label={`乐队在第 ${bar + 1} 小节第 ${beat + 1} 拍`}>
          <em>{bar + 1}</em>
          {Array.from({ length: PROJECT.beatsPerBar }, (_, index) => (
            <i key={index} className={isPlaying && index === beat ? 'is-on' : ''} />
          ))}
        </div>
      </div>
    </div>
  );
}

function TierLadder() {
  const session = useSession();
  const energy = useSessionState(selectEnergy);
  const tier = useSessionState(selectTier);
  const pendingTier = useSessionState(selectPendingTier);
  return (
    <div className="ladder" data-tier={tier}>
      <div className="ladder-rail" aria-hidden="true"><span style={{ bottom: `${clamp(energy, 0, 1) * 100}%` }} /></div>
      <div className="ladder-steps">
        {[...TIERS].reverse().map((step, reversed) => {
          const index = TIERS.length - 1 - reversed;
          return (
            <button
              key={step.id}
              type="button"
              className={`ladder-step ${index === tier ? 'is-current' : ''} ${index === pendingTier ? 'is-pending' : ''}`}
              aria-pressed={index === tier}
              onClick={() => session.setTierManual(index)}
            >
              <strong>{step.name}</strong>
              <span>{step.english}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BandDesk() {
  const leftPose = useSessionState(selectLeftPose);
  const leftZone = useSessionState(selectLeftZone);
  return (
    <>
      <BeatFigure />
      <div className="desk-block">
        <div className="metric-label">INTENSITY · 左手高度</div>
        <TierLadder />
      </div>
      <div className="pose-row" data-left-pose={leftPose} data-left-zone={leftZone ?? ''}>
        <span>左手 · 当前识别</span>
        <strong>{leftPose ? `${POSE_LABELS[leftPose] ?? '未识别'}${leftZone ? ` → ${zoneName(leftZone)}` : ''}` : '未检测到'}</strong>
      </div>
    </>
  );
}

function StemsDesk() {
  const beatBpm = useSessionState(selectBeatBpm);
  const leftHeight = useSessionState(selectLeftHeight);
  const leftPose = useSessionState(selectLeftPose);
  const activeRules = useSessionState(selectActiveRules).split(',');
  const pendingRules = useSessionState(selectPendingRules).split(',');
  const preset = PRESET_BY_ENGINE.stems;
  return (
    <>
      <div className="meter-stack">
        <div className="pose-row">
          <span>右手 · 摆动节拍</span>
          <strong>{beatBpm ? `${beatBpm} BPM` : '等待摆动'}</strong>
        </div>
        <MeterRow label="左手 · 高度音量" value={leftHeight} valueText={`${Math.round(leftHeight * 100)}%`} tone="teal" />
        <div className="pose-row" data-left-pose={leftPose}>
          <span>左手 · 当前识别</span>
          <strong>{leftPose ? POSE_LABELS[leftPose] ?? '未识别' : '未检测到'}</strong>
        </div>
      </div>
      <div className="gesture-rules" data-preset={preset.id}>
        {preset.rules.filter((rule) => rule.ui && rule.target !== 'tempo').map((rule, index) => {
          const isPending = pendingRules.includes(rule.id);
          return (
            <div
              key={rule.id}
              className={`rule-row ${activeRules.includes(rule.id) ? 'is-active' : ''} ${isPending ? 'is-pending' : ''}`}
              data-rule-id={rule.id}
            >
              <span className="rule-index">{String(index + 1).padStart(2, '0')}</span>
              <span>{rule.ui.text}</span>
              <span className={`rule-chip ${rule.ui.tone}-chip`}>{isPending ? (rule.quantize === 'beat' ? 'NEXT BEAT' : 'NEXT BAR') : rule.ui.chip}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function TelemetryPanel() {
  const session = useSession();
  const engine = useSessionState(selectEngine);
  const gestureLabel = useSessionState(selectGestureLabel);
  const tempo = useSessionState(selectTempo);
  const volume = useSessionState(selectVolume);
  const presetLabel = useSessionState(selectPresetLabel);
  const pendingRules = useSessionState(selectPendingRules).split(',');
  const lastTrigger = useSessionState(selectLastTrigger);
  const pendingTier = useSessionState(selectPendingTier);
  const pendingLevels = useSessionState(selectPendingLevels);
  const band = engine === 'midi';
  const context = { pendingTier, pendingLevels };

  return (
    <aside className="panel telemetry-panel" aria-label="指挥台">
      <div className="panel-header compact-header">
        <div>
          <div className="panel-kicker">THE PODIUM</div>
          <h2>指挥台</h2>
        </div>
        <span className="signal-badge"><span className="status-dot is-live" /> {gestureLabel}</span>
      </div>

      <div className="tempo-display">
        <div className="metric-label">TEMPO</div>
        <div className="tempo-number">{Math.round(PROJECT.bpm * tempo)}<span>BPM</span></div>
        <div className="tempo-note">乐曲速度 · {tempo.toFixed(2)}×</div>
      </div>

      <ReferenceMetronome />

      {band ? <BandDesk /> : <StemsDesk />}

      <label className="volume-slider-row">
        <span>{band ? '力度' : '总音量'} · {Math.round(volume * 100)}%</span>
        <input
          type="range"
          min={PARAMS.volume.min}
          max={PARAMS.volume.max}
          step="0.01"
          value={volume}
          onChange={(event) => session.setVolumeManual(Number(event.target.value))}
          aria-label="手动设定总音量"
        />
      </label>

      <div className="rule-status" title={presetLabel}>
        {pendingRules[0]
          ? <>即将执行：<strong>{intentText(pendingRules[0], engine, context)}</strong></>
          : lastTrigger
            ? <>最近执行：{intentText(lastTrigger.ruleId, engine)}</>
            : presetLabel}
      </div>
    </aside>
  );
}

function MeterRow({ label, value, valueText, tone }) {
  return (
    <div className="meter-row">
      <div className="meter-label"><span>{label}</span><strong>{valueText}</strong></div>
      <div className={`meter-track ${tone}`}><span style={{ width: `${clamp(value, 0, 1) * 100}%` }} /></div>
    </div>
  );
}
