import { useEffect, useState } from 'react';
import { PROJECT } from '../config/project.js';
import { isBandEngine } from '../lib/engines.js';
import { ConductorSession } from '../session/ConductorSession.js';
import { CameraPanel } from './CameraPanel.jsx';
import { MixerPanel } from './MixerPanel.jsx';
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
  const band = isBandEngine(engine);
  return (
    <div className="app-shell" data-engine={engine}>
      <Marquee />
      <main className="workspace">
        <section className="bill" aria-labelledby="project-title">
          <div className="bill-title">
            <div className="bill-kicker">TONIGHT · 今晚演出</div>
            <h1 id="project-title">你来<em>指挥</em>，<br />乐队跟你<em>摇摆</em>。</h1>
          </div>
          <div className="bill-copy">
            {band ? (
              <p>右手按拍型打拍子，乐队跟着你的拍点走；左手抬高，乐队从低吟一路推到全奏；对着舞台上的某一组伸出手指或握拳，就是单独给他们的提示。</p>
            ) : (
              <p>右手打拍决定速度，左手的高度控制音量，左手握拳撤出钢琴，食指指向召回钢琴。想指挥整支大乐队，请在下方把音源切到 Logic 大乐队。</p>
            )}
            <ul className="bill-facts">
              <li><strong>{PROJECT.bpm}</strong> BPM 中速摇摆</li>
              <li><strong>{band ? 16 : 3}</strong> {band ? '位乐手' : '条音轨'}</li>
              <li><strong>{band ? '2 × 8' : PROJECT.loopBars}</strong> 小节{band ? '曲段' : '循环'}</li>
            </ul>
          </div>
        </section>

        <section className="control-grid">
          <CameraPanel />
          <TelemetryPanel />
        </section>

        <MixerPanel />

        <footer className="footer-row">
          <span>手势识别全部在本机完成，画面不会离开这台电脑。</span>
          <span>{band ? '乐段在小节线切换，曲段在四小节乐句处切换。' : `${PROJECT.bpm} BPM · ${PROJECT.keyLabel} · ${PROJECT.loopBars} 小节无缝循环`}</span>
        </footer>
      </main>
    </div>
  );
}

function Marquee() {
  const isPlaying = useSessionState(selectIsPlaying);
  const tempo = useSessionState(selectTempo);
  return (
    <header className="topbar">
      <div className="brand-lockup">
        <div className="brand-mark" aria-hidden="true">♪</div>
        <div>
          <div className="brand-name">模拟指挥</div>
          <div className="brand-caption">THE GESTURE BIG BAND</div>
        </div>
      </div>

      <div className="topbar-meta" aria-label="播放状态">
        <span className={`status-dot ${isPlaying ? 'is-live' : ''}`} />
        <span>{isPlaying ? 'ON AIR · 演奏中' : 'STANDING BY · 待命'}</span>
        <span className="meta-divider" />
        <span>{Math.round(PROJECT.bpm * tempo)} BPM</span>
      </div>

      <div className="topbar-note">MEDIUM SWING</div>
    </header>
  );
}
