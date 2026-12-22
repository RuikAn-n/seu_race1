import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Lock, Sparkles } from 'lucide-react';
import { PROJECT } from '../config/project.js';
import { CADENZA_BARS, CADENZA_BEATS, GUIDE } from '../score/cadenza.js';
import { CADENZAS, cadenzaById } from '../score/cadenzas.js';
import { keyById } from '../score/form.js';
import { useSession, useSessionState } from './SessionContext.js';

const selectRandom = (state) => state.randomCadenzas;
const selectPending = (state) => state.randomCadenzaPending;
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
const selectSoloist = (state) => state.cadenzaSoloist;
const selectKey = (state) => state.key;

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

const assistText = (kind, who) => ({
  calibrate: `自动校准中 · 已把乐队拉回${who}身边，重新计速`,
  limit: `护栏 · 乐队离${who}太远，已被托住`,
})[kind];

/** The written cadenza (abcjs), in the band's key, with the bar the soloist is in lit. */
function CadenzaScore({ cadenza, bar, semitones }) {
  const ref = useRef(null);
  const [revision, setRevision] = useState(0);
  const [barsPerLine, setBarsPerLine] = useState(4);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBarsPerLine(entry.contentRect.width < 500 ? 2 : 4));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Loaded on demand: the score renderer is only needed once the cadenza is.
    import('abcjs').then(({ default: abcjs }) => {
      if (cancelled || !ref.current) return;
      abcjs.renderAbc(ref.current, cadenza.abc(barsPerLine), {
        add_classes: true,
        visualTranspose: semitones,
        responsive: 'resize',
        staffwidth: barsPerLine === 2 ? 410 : 780,
        paddingtop: 6,
        paddingbottom: 6,
        paddingleft: 10,
        paddingright: 10,
      });
      setRevision((value) => value + 1);
    }).catch((error) => console.error('[CadenzaScore] could not render the score', error));
    return () => {
      cancelled = true;
    };
  }, [cadenza, semitones, barsPerLine]);

  // Keep one system in view. Use the engraver's bounds for both the piano
  // grand staff and the single sax staff, even after a key or width change.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !revision) return;
    const page = Math.floor((bar ?? 0) / barsPerLine);
    const svg = root.querySelector('svg');
    const systems = root.querySelectorAll('.abcjs-staff-wrapper');
    if (systems[page]) {
      systems.forEach((system, i) => system.setAttribute('visibility', i === page ? 'visible' : 'hidden'));
      const { x, y, width, height } = systems[page].getBBox();
      svg.setAttribute('viewBox', `${x - 9} ${y - 8} ${width + 18} ${height + 16}`);
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      root.dataset.page = page + 1;
    }
    root.querySelectorAll('.is-now').forEach((element) => element.classList.remove('is-now'));
    if (bar == null) return;
    root.querySelectorAll(`.abcjs-mm${bar}`).forEach((element) => element.classList.add('is-now'));
  }, [bar, revision, barsPerLine]);

  return <div className="cadenza-score" ref={ref} role="img" aria-label={`${cadenza.who}华彩乐谱：八小节，标注和弦`} data-cadenza={cadenza.id} data-transpose={semitones} />;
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
/** One scale for every cadenza, so their curves can be compared. */
const BPM_RANGE = [56, 112];
const curveX = (beat) => (beat / CADENZA_BEATS) * CURVE_WIDTH;
const curveY = (bpm) => CURVE_HEIGHT - ((bpm - BPM_RANGE[0]) / (BPM_RANGE[1] - BPM_RANGE[0])) * CURVE_HEIGHT;
const curvePath = ({ rubato }) => rubato.tempoMap.map(([beat, bpm], index) => `${index ? 'L' : 'M'}${curveX(beat).toFixed(1)},${curveY(bpm).toFixed(1)}`).join(' ');

/** The soloist's tempo across the cadenza, where it is now, and where the band is. */
function TempoCurve({ cadenza, beat, bandBpm, playing }) {
  const x = curveX(Math.min(beat, CADENZA_BEATS));
  return (
    <svg className="tempo-curve" viewBox={`-6 -6 ${CURVE_WIDTH + 12} ${CURVE_HEIGHT + 12}`} role="img" aria-label="华彩预定速度曲线">
      {Array.from({ length: CADENZA_BARS + 1 }, (_, bar) => (
        <line key={bar} className="tempo-curve-bar" x1={curveX(bar * 4)} x2={curveX(bar * 4)} y1={0} y2={CURVE_HEIGHT} />
      ))}
      <path className="tempo-curve-line" d={curvePath(cadenza)} />
      {playing && (
        <>
          <line className="tempo-curve-now" x1={x} x2={x} y1={0} y2={CURVE_HEIGHT} />
          <circle className="tempo-curve-solo" cx={x} cy={curveY(cadenza.rubato.bpmAt(beat))} r={5} />
          <circle className="tempo-curve-band" cx={x} cy={curveY(Math.max(BPM_RANGE[0], Math.min(BPM_RANGE[1], bandBpm)))} r={4} />
        </>
      )}
    </svg>
  );
}

const driftText = (drift, who) => {
  const size = Math.abs(drift);
  if (size < 0.15) return `和${who}在一起`;
  const amount = size < 0.4 ? '一点' : size < 0.8 ? '半拍' : `${size.toFixed(1)} 拍`;
  return drift > 0 ? `乐队抢了${amount}` : `乐队拖了${amount}`;
};

function Result({ result }) {
  if (!result) return null;
  if (result.demo) {
    return (
      <div className="cadenza-result is-demo">
        <strong>华彩奏完</strong>
        <span>没有开摄像头，乐队自己跟着{result.who}走，这一次不评分。开启摄像头后再试，就由你来带乐队。</span>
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

/** Who plays the cadenza: chosen before it starts, fixed while it plays. */
function SoloistPicker({ current, disabled, onPick }) {
  return (
    <div className="cadenza-soloist" role="radiogroup" aria-label="华彩独奏">
      {CADENZAS.map((cadenza) => (
        <button
          key={cadenza.id}
          type="button"
          role="radio"
          aria-checked={cadenza.id === current}
          className={cadenza.id === current ? 'is-current' : ''}
          disabled={disabled}
          onClick={() => onPick(cadenza.id)}
        >
          {cadenza.who}
        </button>
      ))}
    </div>
  );
}

/**
 * The cadenza desk: the switch that allows it and who plays it, then, once it
 * is coming, the written part with its bar lines and chords, the soloist's
 * tempo, and how far the band is from the soloist.
 */
export function CadenzaPanel() {
  const session = useSession();
  const panel = useRef(null);
  const random = useSessionState(selectRandom);
  const pending = useSessionState(selectPending);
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
  const cadenza = cadenzaById(useSessionState(selectSoloist));
  const key = keyById(useSessionState(selectKey));
  const { who } = cadenza;
  const startBpm = cadenza.rubato.tempoMap[0][1];
  const latest = verdicts.at(-1);

  const playing = phase === 'playing';
  const bandBpm = Math.round(PROJECT.bpm * tempo);
  const open = phase === 'armed' || playing;

  useLayoutEffect(() => {
    if (!open) return;
    const { top, bottom } = panel.current.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) panel.current.scrollIntoView({ block: 'start' });
  }, [open, phase]);

  let status;
  if (playing) status = auto ? `${who}华彩 · 乐队自动跟随，本次不评分` : `${who}华彩 · 跟随独奏打拍，点选伴奏组回应`;
  else if (phase === 'armed') status = isPlaying && barsToGo != null
    ? `${pending ? '随机 · ' : ''}还有 ${barsToGo} 小节进入华彩 · ${who}起速 ${startBpm} BPM`
    : `已预约 · 下个曲段由${who}独奏 8 小节`;
  else if (random) status = !isPlaying ? '首次合奏 4 或 8 小节后随机独奏，提前 2 小节亮谱' : '合奏中 · 随机华彩提前 2 小节亮谱';
  else status = '随机已关 · 选好独奏乐器后可手动预约下一曲段';

  return (
    <div ref={panel} className={`cadenza-desk is-${phase}`} data-cadenza-phase={phase}>
      <div className="cadenza-head">
        <label className="random-toggle">
          <input type="checkbox" checked={random} onChange={() => session.setRandomCadenzas(!random)} />
          随机华彩
        </label>
        <button
          type="button"
          role="switch"
          aria-label={`允许华彩 · ${playing ? '独奏中' : allowed ? '取消本次' : '手动预约'}`}
          className="cadenza-switch"
          aria-checked={allowed}
          disabled={playing}
          onClick={() => session.setCadenzaAllowed(!allowed)}
        >
          <span className="cadenza-switch-track" aria-hidden="true"><span /></span>
          <span className="cadenza-switch-label">
            <strong>{playing ? '独奏中' : allowed ? '取消本次' : '手动预约'}</strong>
          </span>
          {playing && <Lock size={14} aria-label="华彩进行中，不能关闭" />}
        </button>
        <SoloistPicker current={cadenza.id} disabled={playing} onPick={(id) => session.setCadenzaSoloist(id)} />
        <p className="cadenza-status" role="status">{playing && <Sparkles size={14} />}{status}</p>
      </div>

      {open && (
        <div className="cadenza-body">
          <CadenzaScore cadenza={cadenza} semitones={key.semitones} bar={playing ? Math.min(CADENZA_BARS - 1, Math.floor(beat / PROJECT.beatsPerBar)) : null} />
          <div className="cadenza-follow">
            <div className="cadenza-tempos">
              <div>
                <span className="metric-label">目标速度</span>
                <strong className="is-solo">{playing ? target : startBpm}</strong>
                <small>BPM</small>
              </div>
              <div>
                <span className="metric-label">乐队速度</span>
                <strong className="is-band">{bandBpm}</strong>
                <small>{playing && !auto && assist !== 'free' && requested != null ? `BPM · 你打的 ${requested}` : 'BPM'}</small>
              </div>
            </div>
            <TempoCurve cadenza={cadenza} beat={beat} bandBpm={bandBpm} playing={playing} />
            <div className="cadenza-beats">
              <BeatRow label={who} tone="solo" beat={playing ? beat : null} />
              <BeatRow label="乐队" tone="band" beat={playing ? Math.max(0, bandBeat) : null} />
              <div className="cadenza-drift">
                {playing ? driftText(bandBeat - beat, who) : '—'}
                {playing && !auto && live != null && <span>默契 {live}</span>}
              </div>
            </div>
          </div>
          {playing && !auto && (
            <div className="cadenza-checks">
              {latest && (
                // Re-mounted at each checkpoint, so the callout flashes once.
                <div key={latest.segment} className={`checkpoint-callout is-${latest.kind}`} role="status">
                  第 {latest.fromBar}–{latest.toBar} 小节 <strong>{latest.kind === 'steady' ? `跟住了${who}` : `${VERDICT_WORDS[latest.kind]} ${Math.abs(latest.drift).toFixed(1)} 拍`}</strong>
                  {latest.kind !== 'steady' && <span>已自动校准，重新计速</span>}
                </div>
              )}
              <Checkpoints verdicts={verdicts} current={Math.floor(beat / GUIDE.segmentBeats)} />
              {assist !== 'free' && <div className={`assist-note is-${assist}`}>{assistText(assist, who)}</div>}
            </div>
          )}
        </div>
      )}
      {phase === 'done' && (
        <div className="cadenza-body">
          <Result result={result} />
          {!auto && <Checkpoints verdicts={verdicts} current={-1} />}
        </div>
      )}
    </div>
  );
}
