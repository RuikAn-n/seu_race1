import { useEffect, useRef, useState } from 'react';
import { Lock, Sparkles } from 'lucide-react';
import { PROJECT } from '../config/project.js';
import { CADENZA_BARS, CADENZA_BEATS, GUIDE, TEMPO_MAP, bpmAt, cadenzaAbc } from '../score/cadenza.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectAllowed = (state) => state.cadenzaAllowed;
const selectPhase = (state) => state.cadenzaPhase;
const selectBarsToGo = (state) => state.cadenzaBarsToGo;
const selectBeat = (state) => state.cadenzaBeat;
const selectBandBeat = (state) => state.cadenzaBandBeat;
const selectTarget = (state) => state.cadenzaTargetBpm;
const selectLive = (state) => state.cadenzaLive;
const selectAuto = (state) => state.cadenzaAuto;
const selectResult = (state) => state.cadenzaResult;
const selectTempo = (state) => state.tempo;
const selectIsPlaying = (state) => state.isPlaying;
const selectVerdicts = (state) => state.cadenzaVerdicts;
const selectAssist = (state) => state.cadenzaAssist;
const selectRequested = (state) => state.cadenzaRequestedBpm;

const SEGMENTS = CADENZA_BEATS / GUIDE.segmentBeats;
const VERDICT_WORDS = { rush: '抢拍', drag: '拖拍', steady: '稳' };
const verdictDetail = ({ kind, drift }) => (kind === 'steady' ? '跟住了' : `${Math.abs(drift).toFixed(1)} 拍`);

/** One chip per two bars: rushed, dragged or steady, filled in at each checkpoint. */
function Checkpoints({ verdicts, current }) {
  return (
    <ol className="checkpoints" aria-label="每两小节的速度反馈">
      {Array.from({ length: SEGMENTS }, (_, index) => {
        const verdict = verdicts[index];
        return (
          <li key={index} className={`${verdict ? `is-${verdict.kind}` : ''} ${index === current && !verdict ? 'is-current' : ''}`}>
            <span>{index * 2 + 1}–{index * 2 + 2} 小节</span>
            <strong>{verdict ? VERDICT_WORDS[verdict.kind] : index === current ? '进行中' : '—'}</strong>
            {verdict && <small>{verdictDetail(verdict)}</small>}
          </li>
        );
      })}
    </ol>
  );
}

const ASSIST_TEXT = {
  calibrate: '自动校准中 · 已把乐队拉回钢琴身边，重新计速',
  limit: '护栏 · 乐队离钢琴太远，已被托住',
};

const ABC = cadenzaAbc();

/** The written cadenza on a grand staff (abcjs), with the bar the soloist is in lit. */
function CadenzaScore({ bar }) {
  const ref = useRef(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Loaded on demand: the score renderer is only needed once the cadenza is.
    import('abcjs').then(({ default: abcjs }) => {
      if (cancelled || !ref.current) return;
      abcjs.renderAbc(ref.current, ABC, {
        add_classes: true,
        responsive: 'resize',
        staffwidth: 960,
        paddingtop: 6,
        paddingbottom: 6,
        paddingleft: 10,
        paddingright: 10,
      });
      setReady(true);
    }).catch((error) => console.error('[CadenzaScore] could not render the score', error));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const root = ref.current;
    if (!root || !ready) return;
    root.querySelectorAll('.is-now').forEach((element) => element.classList.remove('is-now'));
    if (bar == null) return;
    root.querySelectorAll(`.abcjs-mm${bar}`).forEach((element) => element.classList.add('is-now'));
  }, [bar, ready]);

  return <div className="cadenza-score" ref={ref} role="img" aria-label="钢琴华彩乐谱：八小节，标注和弦" />;
}

/** Four beats of a bar, lit up to where `beat` is. */
function BeatRow({ label, beat, tone }) {
  const inBar = beat == null ? -1 : Math.floor(beat % PROJECT.beatsPerBar);
  const bar = beat == null ? null : Math.min(CADENZA_BARS, Math.floor(beat / PROJECT.beatsPerBar) + 1);
  return (
    <div className={`beat-row is-${tone}`}>
      <span className="beat-row-label">{label}</span>
      <span className="beat-row-bar">{bar == null ? '—' : `第 ${bar} 小节`}</span>
      <span className="beat-row-dots" aria-hidden="true">
        {Array.from({ length: PROJECT.beatsPerBar }, (_, index) => (
          <i key={index} className={`${index <= inBar ? 'is-on' : ''} ${index === inBar ? 'is-now' : ''}`} />
        ))}
      </span>
    </div>
  );
}

const CURVE_WIDTH = 320;
const CURVE_HEIGHT = 64;
const BPM_RANGE = [60, 112];
const curveX = (beat) => (beat / CADENZA_BEATS) * CURVE_WIDTH;
const curveY = (bpm) => CURVE_HEIGHT - ((bpm - BPM_RANGE[0]) / (BPM_RANGE[1] - BPM_RANGE[0])) * CURVE_HEIGHT;
const CURVE_PATH = TEMPO_MAP.map(([beat, bpm], index) => `${index ? 'L' : 'M'}${curveX(beat).toFixed(1)},${curveY(bpm).toFixed(1)}`).join(' ');

/** The soloist's tempo across the cadenza, where it is now, and where the band is. */
function TempoCurve({ beat, bandBpm, playing }) {
  const x = curveX(Math.min(beat, CADENZA_BEATS));
  return (
    <svg className="tempo-curve" viewBox={`-6 -6 ${CURVE_WIDTH + 12} ${CURVE_HEIGHT + 12}`} role="img" aria-label="华彩预定速度曲线">
      {Array.from({ length: CADENZA_BARS + 1 }, (_, bar) => (
        <line key={bar} className="tempo-curve-bar" x1={curveX(bar * 4)} x2={curveX(bar * 4)} y1={0} y2={CURVE_HEIGHT} />
      ))}
      <path className="tempo-curve-line" d={CURVE_PATH} />
      {playing && (
        <>
          <line className="tempo-curve-now" x1={x} x2={x} y1={0} y2={CURVE_HEIGHT} />
          <circle className="tempo-curve-solo" cx={x} cy={curveY(bpmAt(beat))} r={5} />
          <circle className="tempo-curve-band" cx={x} cy={curveY(Math.max(BPM_RANGE[0], Math.min(BPM_RANGE[1], bandBpm)))} r={4} />
        </>
      )}
    </svg>
  );
}

const driftText = (drift) => {
  const size = Math.abs(drift);
  if (size < 0.15) return '和钢琴在一起';
  const amount = size < 0.4 ? '一点' : size < 0.8 ? '半拍' : `${size.toFixed(1)} 拍`;
  return drift > 0 ? `乐队抢了${amount}` : `乐队拖了${amount}`;
};

function Result({ result }) {
  if (!result) return null;
  if (result.demo) {
    return (
      <div className="cadenza-result is-demo">
        <strong>华彩奏完</strong>
        <span>没有开摄像头，乐队自己跟着钢琴走，这一次不评分。开启摄像头后再试，就由你来带乐队。</span>
      </div>
    );
  }
  return (
    <div className={`cadenza-result is-${result.id}`} role="status">
      <div className="cadenza-result-title">
        <em>{result.title}</em>
        <strong>{result.name}</strong>
      </div>
      <div className="cadenza-result-score"><b>{result.score}</b><span>/ 100</span></div>
      <dl className="cadenza-result-facts">
        <div><dt>同步</dt><dd>{result.together}</dd></div>
        <div><dt>速度</dt><dd>{result.tempo}</dd></div>
        <div><dt>稳住的段落</dt><dd>{result.steady} / {SEGMENTS}</dd></div>
      </dl>
      <p>{result.line}</p>
    </div>
  );
}

/**
 * The cadenza desk: the switch that allows it, then, once it is coming, the
 * written part with its bar lines and chords, the soloist's tempo, and how
 * far the band is from the soloist.
 */
export function CadenzaPanel() {
  const session = useSession();
  const allowed = useSessionState(selectAllowed);
  const phase = useSessionState(selectPhase);
  const barsToGo = useSessionState(selectBarsToGo);
  const beat = useSessionState(selectBeat);
  const bandBeat = useSessionState(selectBandBeat);
  const target = useSessionState(selectTarget);
  const live = useSessionState(selectLive);
  const auto = useSessionState(selectAuto);
  const result = useSessionState(selectResult);
  const tempo = useSessionState(selectTempo);
  const isPlaying = useSessionState(selectIsPlaying);
  const verdicts = useSessionState(selectVerdicts);
  const assist = useSessionState(selectAssist);
  const requested = useSessionState(selectRequested);
  const latest = verdicts.at(-1);

  const playing = phase === 'playing';
  const bandBpm = Math.round(PROJECT.bpm * tempo);
  const open = phase !== 'off' || result != null;

  let status;
  if (playing) status = auto ? '华彩进行中 · 没有摄像头，乐队自动跟随钢琴，不评分' : '华彩进行中 · 钢琴不听手势，奏完为止；打拍子让乐队跟上它';
  else if (phase === 'armed') status = isPlaying && barsToGo != null
    ? `还有 ${barsToGo} 小节进入华彩 · 钢琴起速 ${TEMPO_MAP[0][1]} BPM，先把乐队的速度带过去`
    : '开始演奏后，在下一个曲段开头进入华彩';
  else status = '开启后，下一个曲段改为 8 小节钢琴华彩：乐队铺底，钢琴按自己的速度起伏，你要让乐队跟住它。';

  return (
    <div className={`cadenza-desk is-${phase}`} data-cadenza-phase={phase}>
      <div className="cadenza-head">
        <button
          type="button"
          role="switch"
          className="cadenza-switch"
          aria-checked={allowed}
          disabled={playing}
          onClick={() => session.setCadenzaAllowed(!allowed)}
        >
          <span className="cadenza-switch-track" aria-hidden="true"><span /></span>
          <span className="cadenza-switch-label">
            <strong>允许华彩</strong>
            <small>PIANO CADENZA</small>
          </span>
          {playing && <Lock size={14} aria-label="华彩进行中，不能关闭" />}
        </button>
        <p className="cadenza-status">{playing && <Sparkles size={14} />}{status}</p>
      </div>

      {open && (
        <div className="cadenza-body">
          <CadenzaScore bar={playing ? Math.min(CADENZA_BARS - 1, Math.floor(beat / PROJECT.beatsPerBar)) : null} />
          <div className="cadenza-follow">
            <div className="cadenza-tempos">
              <div>
                <span className="metric-label">钢琴速度</span>
                <strong className="is-solo">{playing ? target : TEMPO_MAP[0][1]}</strong>
                <small>BPM · 预定</small>
              </div>
              <div>
                <span className="metric-label">乐队速度</span>
                <strong className="is-band">{bandBpm}</strong>
                <small>{playing && !auto && assist !== 'free' && requested != null ? `BPM · 你打的 ${requested}` : 'BPM · 跟你的拍'}</small>
              </div>
            </div>
            <TempoCurve beat={beat} bandBpm={bandBpm} playing={playing} />
            <div className="cadenza-beats">
              <BeatRow label="钢琴" tone="solo" beat={playing ? beat : null} />
              <BeatRow label="乐队" tone="band" beat={playing ? Math.max(0, bandBeat) : null} />
              <div className="cadenza-drift">
                {playing ? driftText(bandBeat - beat) : '—'}
                {playing && !auto && live != null && <span>默契 {live}</span>}
              </div>
            </div>
          </div>
          {(playing || phase === 'done') && !auto && (
            <div className="cadenza-checks">
              {playing && latest && (
                // Re-mounted at each checkpoint, so the callout flashes once.
                <div key={latest.segment} className={`checkpoint-callout is-${latest.kind}`} role="status">
                  第 {latest.fromBar}–{latest.toBar} 小节：<strong>{latest.kind === 'steady' ? '跟住了钢琴' : `${VERDICT_WORDS[latest.kind]} ${Math.abs(latest.drift).toFixed(1)} 拍`}</strong>
                  {latest.kind !== 'steady' && <span>已自动校准，重新计速</span>}
                </div>
              )}
              <Checkpoints verdicts={verdicts} current={playing ? Math.floor(beat / GUIDE.segmentBeats) : -1} />
              {playing && assist !== 'free' && <div className={`assist-note is-${assist}`}>{ASSIST_TEXT[assist]}</div>}
            </div>
          )}
          <Result result={phase === 'done' ? result : null} />
        </div>
      )}
    </div>
  );
}
