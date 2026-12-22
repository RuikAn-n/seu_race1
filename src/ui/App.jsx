import { useEffect, useState } from 'react';
import { PROJECT } from '../config/project.js';
import { CadenzaPanel } from './CadenzaPanel.jsx';
import { ConductorSession } from '../session/ConductorSession.js';
import { CameraPanel, GestureGuide } from './CameraPanel.jsx';
import { EngineSwitch, LeadSheet, MixerPanel, Transport } from './MixerPanel.jsx';
import { SessionContext, useSessionState } from './SessionContext.js';
import { TelemetryPanel } from './TelemetryPanel.jsx';

const selectIsPlaying = (state) => state.isPlaying;
const selectEngine = (state) => state.engine;
const selectTempo = (state) => state.tempo;

export default function App() {
  const [session] = useState(() => new ConductorSession());

  useEffect(() => {
    if (import.meta.env.DEV) {
      window.__conductorDebug = {
        session,
        snapshot: () => session.debugSnapshot(),
        startRecording: () => session.tracker.startRecording(),
        stopRecording: () => session.tracker.stopRecording(),
      };
    }
    return () => {
      session.dispose();
      if (import.meta.env.DEV) delete window.__conductorDebug;
    };
  }, [session]);

  return (
    <SessionContext.Provider value={session}>
      <Shell />
    </SessionContext.Provider>
  );
}

function Shell() {
  const engine = useSessionState(selectEngine);
  const band = engine === 'midi';
  return (
    <div className="app-shell" data-engine={engine}>
      <Marquee />
      <main className="workspace">
        {!band && (
          <section className="bill" aria-labelledby="project-title">
            <div className="bill-title">
              <div className="bill-kicker">TONIGHT · 今晚演出</div>
              <h1 id="project-title">你来<em>指挥</em>，<br />乐队跟你<em>摇摆</em>。</h1>
            </div>
            <div className="bill-copy">
              <p>右手打拍，左手抬高控制音量，握拳撤出钢琴，食指召回钢琴。切换上方的 Logic 大乐队，试试随机华彩。</p>
              <ul className="bill-facts">
                <li><strong>{PROJECT.bpm}</strong> BPM 中速摇摆</li>
                <li><strong>3</strong> 条音轨</li>
                <li><strong>{PROJECT.loopBars}</strong> 小节循环</li>
              </ul>
            </div>
          </section>
        )}
        <section className="control-grid">
          <CameraPanel>{band && <Transport />}</CameraPanel>
          {band ? <ConductorDesk /> : <TelemetryPanel />}
        </section>

        <MixerPanel />
        {band && <GestureGuide />}

        <footer className="footer-row">
          <span>手势识别全部在本机完成，画面不会离开这台电脑。</span>
          <span>{band ? '单组跟摇摆八分音符接句，曲段在四小节乐句处切换。' : `${PROJECT.bpm} BPM · ${PROJECT.keyLabel} · ${PROJECT.loopBars} 小节无缝循环`}</span>
        </footer>
      </main>
    </div>
  );
}

const selectPhase = (state) => state.cadenzaPhase;

function ConductorDesk() {
  const phase = useSessionState(selectPhase);
  const showScore = phase === 'armed' || phase === 'playing';
  return (
    <div className="conductor-desk" data-score={showScore}>
      <CadenzaPanel />
      <LeadSheet />
      <TelemetryPanel />
    </div>
  );
}

function Marquee() {
  const band = useSessionState(selectEngine) === 'midi';
  const isPlaying = useSessionState(selectIsPlaying);
  const tempo = useSessionState(selectTempo);
  return (
    <header className="topbar">
      <div className="brand-lockup">
        <div className="brand-mark" aria-hidden="true">♪</div>
        <div>
          <div className="brand-name">{band ? 'After Hours' : '模拟指挥'}</div>
          <div className="brand-caption">THE GESTURE BIG BAND</div>
        </div>
      </div>

      <EngineSwitch />
      <div className="topbar-meta" aria-label="播放状态">
        <span className={`status-dot ${isPlaying ? 'is-live' : ''}`} />
        <span>{isPlaying ? 'ON AIR · 演奏中' : 'STANDING BY · 待命'}</span>
        <span className="meta-divider" />
        <span>{Math.round(PROJECT.bpm * tempo)} BPM</span>
      </div>
    </header>
  );
}
