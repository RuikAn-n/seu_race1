import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CameraOff,
  Check,
  CircleAlert,
  Gauge,
  Hand,
  Info,
  Layers3,
  Music2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { DrawingUtils, FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import soundTouchProcessorUrl from '@soundtouchjs/audio-worklet/processor?url';

const BASE_BPM = 90;
const TRACK_DURATION = 21.263673;

const TRACKS = [
  {
    id: 'piano',
    index: '01',
    name: '工作室大钢琴',
    english: 'Studio Grand',
    src: '/audio/工作室大钢琴-MP3.mp3',
    gain: 0.78,
    color: '#f0b84d',
    role: 'HARMONY',
  },
  {
    id: 'soul',
    index: '02',
    name: '新灵魂乐',
    english: 'New Soul',
    src: '/audio/新灵魂乐-MP3.mp3',
    gain: 0.72,
    color: '#78d7c7',
    role: 'GROOVE',
  },
  {
    id: 'upright',
    index: '03',
    name: '根源直立',
    english: 'Root Upright',
    src: '/audio/根源直立-MP3.mp3',
    gain: 0.78,
    color: '#ff8e76',
    role: 'LOW END',
  },
];

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const lerp = (from, to, amount) => from + (to - from) * amount;
const wrapTime = (value, duration = TRACK_DURATION) => {
  const wrapped = value % duration;
  return wrapped < 0 ? wrapped + duration : wrapped;
};

const formatTime = (seconds) => {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = String(safeSeconds % 60).padStart(2, '0');
  return `${minutes}:${remainder}`;
};

const getHandSide = (category) => {
  const label = category?.categoryName?.toLowerCase() || '';
  return label.includes('left') ? 'left' : 'right';
};

function App() {
  const [selectedTrackIds, setSelectedTrackIds] = useState(() => TRACKS.map((track) => track.id));
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.72);
  const [tempoFactor, setTempoFactor] = useState(1);
  const [rightSpeed, setRightSpeed] = useState(0);
  const [leftHeight, setLeftHeight] = useState(0.52);
  const [playhead, setPlayhead] = useState(0);
  const [cameraState, setCameraState] = useState('idle');
  const [cameraMessage, setCameraMessage] = useState('摄像头未连接');
  const [modelState, setModelState] = useState('idle');
  const [handState, setHandState] = useState({ left: false, right: false, count: 0 });
  const [gestureLabel, setGestureLabel] = useState('等待摄像头');
  const [audioNotice, setAudioNotice] = useState('');

  const selectedTrackIdsRef = useRef(selectedTrackIds);
  const audioContextRef = useRef(null);
  const masterGainRef = useRef(null);
  const audioBuffersRef = useRef({});
  const bufferLoadingRef = useRef({});
  const sourcesRef = useRef({});
  const soundTouchRegistrationRef = useRef(null);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const handLandmarkerRef = useRef(null);
  const drawingUtilsRef = useRef(null);
  const animationFrameRef = useRef(0);
  const lastVideoTimeRef = useRef(-1);
  const previousRightWristRef = useRef(null);
  const motionRef = useRef(0);
  const tempoFactorRef = useRef(1);
  const volumeRef = useRef(0.72);
  const transportPositionRef = useRef(0);
  const transportClockRef = useRef(0);
  const transportRunningRef = useRef(false);
  const transportAnimationRef = useRef(0);
  const transportUiTickRef = useRef(0);
  const transportDurationRef = useRef(TRACK_DURATION);

  const selectedTracks = useMemo(
    () => TRACKS.filter((track) => selectedTrackIds.includes(track.id)),
    [selectedTrackIds],
  );

  const currentBpm = Math.round(BASE_BPM * tempoFactor);
  const currentTime = playhead * TRACK_DURATION;
  const selectedCount = selectedTracks.length;

  const updateTempo = useCallback((nextTempo) => {
    const clampedTempo = clamp(nextTempo, 0.72, 1.62);
    tempoFactorRef.current = clampedTempo;
    setTempoFactor((previous) => (Math.abs(previous - clampedTempo) > 0.006 ? clampedTempo : previous));
  }, []);

  const updateVolume = useCallback((nextVolume) => {
    const clampedVolume = clamp(nextVolume, 0.05, 1);
    volumeRef.current = clampedVolume;
    setVolume((previous) => (Math.abs(previous - clampedVolume) > 0.006 ? clampedVolume : previous));
  }, []);

  useEffect(() => {
    selectedTrackIdsRef.current = selectedTrackIds;
  }, [selectedTrackIds]);

  const ensureAudioGraph = useCallback(() => {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Web Audio API unavailable');

    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      const context = new AudioContextClass();
      const masterGain = context.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(context.destination);
      audioContextRef.current = context;
      masterGainRef.current = masterGain;
    }

    return audioContextRef.current;
  }, []);

  const ensureSoundTouch = useCallback(async () => {
    const context = ensureAudioGraph();
    if (!soundTouchRegistrationRef.current) {
      soundTouchRegistrationRef.current = SoundTouchNode.register(context, soundTouchProcessorUrl);
    }
    await soundTouchRegistrationRef.current;
    return context;
  }, [ensureAudioGraph]);

  const loadTrackBuffer = useCallback(async (track) => {
    const cachedBuffer = audioBuffersRef.current[track.id];
    if (cachedBuffer) return cachedBuffer;

    const pendingLoad = bufferLoadingRef.current[track.id];
    if (pendingLoad) return pendingLoad;

    const context = ensureAudioGraph();
    const request = fetch(track.src)
      .then((response) => {
        if (!response.ok) throw new Error(`Unable to load ${track.name}`);
        return response.arrayBuffer();
      })
      .then((audioData) => context.decodeAudioData(audioData))
      .then((buffer) => {
        audioBuffersRef.current[track.id] = buffer;
        transportDurationRef.current = buffer.duration;
        return buffer;
      })
      .finally(() => {
        delete bufferLoadingRef.current[track.id];
      });

    bufferLoadingRef.current[track.id] = request;
    return request;
  }, [ensureAudioGraph]);

  const applyAudioParameters = useCallback(() => {
    const context = audioContextRef.current;
    if (!context) return;

    const now = context.currentTime;
    Object.values(sourcesRef.current).forEach(({ track, source, soundTouch, gainNode }) => {
      source.playbackRate.setTargetAtTime(tempoFactorRef.current, now, 0.015);
      soundTouch.playbackRate.setTargetAtTime(tempoFactorRef.current, now, 0.015);
      gainNode.gain.setTargetAtTime(clamp(volumeRef.current * track.gain, 0, 1), now, 0.015);
    });
  }, []);

  useEffect(() => {
    applyAudioParameters();
  }, [applyAudioParameters, tempoFactor, volume]);

  const advanceTransport = useCallback((now = audioContextRef.current?.currentTime ?? performance.now() / 1000) => {
    if (!transportRunningRef.current) return transportPositionRef.current;
    if (!transportClockRef.current) transportClockRef.current = now;
    if (now <= transportClockRef.current) return transportPositionRef.current;

    const elapsedSeconds = now - transportClockRef.current;
    transportPositionRef.current = wrapTime(
      transportPositionRef.current + elapsedSeconds * tempoFactorRef.current,
      transportDurationRef.current,
    );
    transportClockRef.current = now;
    return transportPositionRef.current;
  }, []);

  const stopSource = useCallback((trackId, immediate = false) => {
    const entry = sourcesRef.current[trackId];
    if (!entry) return;

    const context = audioContextRef.current;
    if (!context) {
      try {
        entry.source.stop();
      } catch {
        // The source may already be stopped.
      }
      delete sourcesRef.current[trackId];
      return;
    }

    const now = context.currentTime;
    const fadeDuration = immediate ? 0.001 : 0.012;
    entry.gainNode.gain.cancelScheduledValues(now);
    entry.gainNode.gain.setValueAtTime(entry.gainNode.gain.value, now);
    entry.gainNode.gain.linearRampToValueAtTime(0, now + fadeDuration);
    try {
      entry.source.stop(now + fadeDuration + 0.002);
    } catch {
      // The source may already be stopped at a loop boundary.
    }
    delete sourcesRef.current[trackId];
  }, []);

  const startSource = useCallback((track, position, when) => {
    const context = audioContextRef.current;
    const masterGain = masterGainRef.current;
    const buffer = audioBuffersRef.current[track.id];
    if (!context || !masterGain || !buffer) return;

    if (sourcesRef.current[track.id]) stopSource(track.id, true);

    const startAt = Math.max(when, context.currentTime);
    const source = context.createBufferSource();
    const soundTouch = new SoundTouchNode({ context });
    const gainNode = context.createGain();
    const targetVolume = clamp(volumeRef.current * track.gain, 0, 1);

    source.buffer = buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = buffer.duration;
    source.playbackRate.setValueAtTime(tempoFactorRef.current, startAt);
    soundTouch.playbackRate.setValueAtTime(tempoFactorRef.current, startAt);
    soundTouch.pitch.setValueAtTime(1, startAt);
    gainNode.gain.setValueAtTime(0, startAt);
    gainNode.gain.linearRampToValueAtTime(targetVolume, startAt + 0.012);

    source.connect(soundTouch);
    soundTouch.connect(gainNode);
    gainNode.connect(masterGain);
    source.start(startAt, wrapTime(position, buffer.duration));

    sourcesRef.current[track.id] = { track, source, soundTouch, gainNode };
  }, [stopSource]);

  const runTransportFrame = useCallback((now) => {
    if (!transportRunningRef.current) {
      transportAnimationRef.current = 0;
      return;
    }

    const contextTime = audioContextRef.current?.currentTime ?? now / 1000;
    const position = advanceTransport(contextTime);
    if (now - transportUiTickRef.current > 80) {
      setPlayhead(clamp(position / transportDurationRef.current, 0, 1));
      transportUiTickRef.current = now;
    }

    transportAnimationRef.current = requestAnimationFrame(runTransportFrame);
  }, [advanceTransport]);

  const startTransportLoop = useCallback(() => {
    if (!transportAnimationRef.current) {
      transportAnimationRef.current = requestAnimationFrame(runTransportFrame);
    }
  }, [runTransportFrame]);

  const stopTransportLoop = useCallback(() => {
    if (transportAnimationRef.current) cancelAnimationFrame(transportAnimationRef.current);
    transportAnimationRef.current = 0;
  }, []);

  const stopAudio = useCallback((resetPosition = false) => {
    const position = resetPosition ? 0 : advanceTransport();
    transportRunningRef.current = false;
    transportPositionRef.current = position;
    transportClockRef.current = 0;
    stopTransportLoop();
    Object.keys(sourcesRef.current).forEach((trackId) => stopSource(trackId));
    setPlayhead(clamp(position / transportDurationRef.current, 0, 1));
    setIsPlaying(false);
  }, [advanceTransport, stopSource, stopTransportLoop]);

  const togglePlayback = useCallback(async () => {
    if (!selectedTrackIds.length) {
      setAudioNotice('至少选择一条音轨后才能播放');
      return;
    }

    if (isPlaying) {
      stopAudio();
      return;
    }

    setAudioNotice('正在解析 MP3 音轨…');
    try {
      const context = await ensureSoundTouch();
      await context.resume();
      const activeTracks = TRACKS.filter((track) => selectedTrackIds.includes(track.id));
      await Promise.all(activeTracks.map((track) => loadTrackBuffer(track)));

      const now = context.currentTime;
      const startAt = advanceTransport(now);
      const leadTime = 0.03;
      const when = now + leadTime;
      const scheduledPosition = wrapTime(
        startAt + leadTime * tempoFactorRef.current,
        transportDurationRef.current,
      );

      await Promise.all(activeTracks.map((track) => startSource(track, scheduledPosition, when)));
      transportPositionRef.current = startAt;
      transportClockRef.current = when;
      transportRunningRef.current = true;
      startTransportLoop();
      setAudioNotice('');
      setIsPlaying(true);
    } catch {
      transportRunningRef.current = false;
      stopTransportLoop();
      setAudioNotice('音轨加载失败，请检查本地 MP3 文件');
    }
  }, [advanceTransport, ensureSoundTouch, isPlaying, loadTrackBuffer, selectedTrackIds, startSource, startTransportLoop, stopAudio, stopTransportLoop]);

  const toggleTrack = useCallback(
    async (trackId) => {
      const track = TRACKS.find((item) => item.id === trackId);
      if (!track) return;

      const isSelected = selectedTrackIds.includes(trackId);
      const nextSelected = isSelected
        ? selectedTrackIds.filter((id) => id !== trackId)
        : [...selectedTrackIds, trackId];
      selectedTrackIdsRef.current = nextSelected;
      setSelectedTrackIds(nextSelected);
      setAudioNotice('');

      if (isSelected) {
        stopSource(trackId);
      }

      if (!isSelected && isPlaying) {
        setAudioNotice('正在载入音轨…');
        try {
          const context = await ensureSoundTouch();
          await context.resume();
          await loadTrackBuffer(track);
          if (!selectedTrackIdsRef.current.includes(trackId) || !transportRunningRef.current) return;

          const now = context.currentTime;
          const position = advanceTransport(now);
          const leadTime = 0.02;
          const when = now + leadTime;
          const scheduledPosition = wrapTime(
            position + leadTime * tempoFactorRef.current,
            transportDurationRef.current,
          );
          startSource(track, scheduledPosition, when);
          setAudioNotice('');
        } catch {
          setAudioNotice('音轨加载失败，请检查本地 MP3 文件');
        }
      }

      if (isSelected && nextSelected.length === 0 && isPlaying) stopAudio();
    },
    [advanceTransport, ensureSoundTouch, isPlaying, loadTrackBuffer, selectedTrackIds, startSource, stopAudio, stopSource],
  );

  const loadHandLandmarker = useCallback(async () => {
    if (handLandmarkerRef.current) return handLandmarkerRef.current;

    setModelState('loading');
    const vision = await FilesetResolver.forVisionTasks('/wasm');
    const handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: '/models/hand_landmarker.task',
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.58,
      minHandPresenceConfidence: 0.58,
      minTrackingConfidence: 0.55,
    });

    handLandmarkerRef.current = handLandmarker;
    setModelState('ready');
    return handLandmarker;
  }, []);

  const clearDetectionCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    context?.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  const stopDetection = useCallback(() => {
    if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    animationFrameRef.current = 0;
    lastVideoTimeRef.current = -1;
    previousRightWristRef.current = null;
    motionRef.current = 0;
    clearDetectionCanvas();
  }, [clearDetectionCanvas]);

  const detectFrame = useCallback(() => {
    const video = videoRef.current;
    const handLandmarker = handLandmarkerRef.current;
    const canvas = canvasRef.current;

    if (!video || !handLandmarker || !canvas) {
      animationFrameRef.current = requestAnimationFrame(detectFrame);
      return;
    }

    if (video.readyState >= 2 && video.currentTime !== lastVideoTimeRef.current) {
      const videoWidth = video.videoWidth || 640;
      const videoHeight = video.videoHeight || 360;
      if (canvas.width !== videoWidth || canvas.height !== videoHeight) {
        canvas.width = videoWidth;
        canvas.height = videoHeight;
        const canvasContext = canvas.getContext('2d');
        if (canvasContext) drawingUtilsRef.current = new DrawingUtils(canvasContext);
      }

      const timestamp = performance.now();
      const result = handLandmarker.detectForVideo(video, timestamp);
      const hands = (result.landmarks || []).map((landmarks, index) => ({
        landmarks,
        side: getHandSide(result.handedness?.[index]?.[0]),
      }));

      const context = canvas.getContext('2d');
      context?.clearRect(0, 0, canvas.width, canvas.height);
      hands.forEach(({ landmarks, side }) => {
        const color = side === 'right' ? '#f0b84d' : '#78d7c7';
        drawingUtilsRef.current?.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, {
          color,
          lineWidth: 3,
        });
        drawingUtilsRef.current?.drawLandmarks(landmarks, {
          color: '#f9f7ef',
          fillColor: color,
          lineWidth: 1,
          radius: 4,
        });
      });

      const rightHand = hands.find((hand) => hand.side === 'right');
      const leftHand = hands.find((hand) => hand.side === 'left');
      const nextHandState = {
        left: Boolean(leftHand),
        right: Boolean(rightHand),
        count: hands.length,
      };

      setHandState((previous) => {
        if (
          previous.left === nextHandState.left &&
          previous.right === nextHandState.right &&
          previous.count === nextHandState.count
        ) {
          return previous;
        }
        return nextHandState;
      });

      if (rightHand) {
        const wrist = rightHand.landmarks[0];
        const previousWrist = previousRightWristRef.current;
        if (previousWrist) {
          const elapsedSeconds = Math.max((timestamp - previousWrist.time) / 1000, 0.016);
          const movementPerSecond = Math.abs(wrist.y - previousWrist.y) / elapsedSeconds;
          motionRef.current = lerp(motionRef.current, movementPerSecond, 0.18);
        }
        previousRightWristRef.current = { time: timestamp, y: wrist.y };

        const normalizedMotion = clamp(motionRef.current / 0.72, 0, 1);
        const nextTempo = normalizedMotion > 0.055 ? 0.78 + normalizedMotion * 0.84 : 1;
        updateTempo(lerp(tempoFactorRef.current, nextTempo, 0.18));
        setRightSpeed((previous) =>
          Math.abs(previous - normalizedMotion) > 0.008 ? normalizedMotion : previous,
        );
      } else {
        previousRightWristRef.current = null;
        motionRef.current = lerp(motionRef.current, 0, 0.08);
        updateTempo(lerp(tempoFactorRef.current, 1, 0.08));
        setRightSpeed((previous) => (previous > 0.01 ? lerp(previous, 0, 0.08) : 0));
      }

      if (leftHand) {
        const wrist = leftHand.landmarks[0];
        const palmBase = leftHand.landmarks[9];
        const palmY = (wrist.y + palmBase.y) / 2;
        const nextHeight = clamp(1.08 - palmY, 0.08, 1);
        updateVolume(lerp(volumeRef.current, nextHeight, 0.16));
        setLeftHeight((previous) =>
          Math.abs(previous - nextHeight) > 0.008 ? lerp(previous, nextHeight, 0.16) : previous,
        );
      }

      setGestureLabel(
        rightHand && leftHand
          ? '双手 · 指挥中'
          : rightHand
            ? '右手 · 速度'
            : leftHand
              ? '左手 · 音量'
              : '等待手势',
      );
      lastVideoTimeRef.current = video.currentTime;
    }

    animationFrameRef.current = requestAnimationFrame(detectFrame);
  }, [updateTempo, updateVolume]);

  const startCamera = useCallback(async () => {
    if (cameraState === 'ready') return;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('error');
      setCameraMessage('当前浏览器不支持摄像头');
      return;
    }

    setCameraState('loading');
    setCameraMessage('正在连接摄像头');
    setAudioNotice('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = stream;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      await loadHandLandmarker();

      setCameraState('ready');
      setCameraMessage('实时识别中');
      setGestureLabel('等待手势');
      animationFrameRef.current = requestAnimationFrame(detectFrame);
    } catch (error) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setCameraState('error');
      setCameraMessage(error?.name === 'NotAllowedError' ? '摄像头权限被拒绝' : '摄像头启动失败');
      setGestureLabel('请检查摄像头');
    }
  }, [cameraState, detectFrame, loadHandLandmarker]);

  const stopCamera = useCallback(() => {
    stopDetection();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraState('idle');
    setCameraMessage('摄像头未连接');
    setHandState({ left: false, right: false, count: 0 });
    setGestureLabel('等待摄像头');
    setRightSpeed(0);
    updateTempo(1);
  }, [stopDetection, updateTempo]);

  useEffect(() => {
    return () => {
      stopDetection();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      Object.keys(sourcesRef.current).forEach((trackId) => stopSource(trackId, true));
      const context = audioContextRef.current;
      if (context && context.state !== 'closed') void context.close();
    };
  }, [stopDetection, stopSource]);

  const handleManualVolume = (event) => updateVolume(Number(event.target.value));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <Radio size={18} strokeWidth={1.8} />
          </div>
          <div>
            <div className="brand-name">模拟指挥</div>
            <div className="brand-caption">GESTURE DRIVEN ENSEMBLE</div>
          </div>
        </div>

        <div className="topbar-meta" aria-label="播放状态">
          <span className={`status-dot ${isPlaying ? 'is-live' : ''}`} />
          <span>{isPlaying ? 'LIVE LOOP' : 'READY'}</span>
          <span className="meta-divider" />
          <span>90 BPM · D 大调</span>
        </div>

        <button className="icon-button" type="button" aria-label="设置" title="设置">
          <Settings2 size={18} strokeWidth={1.8} />
        </button>
      </header>

      <main className="workspace">
        <section className="intro-row" aria-labelledby="project-title">
          <div>
            <div className="eyebrow"><span className="eyebrow-line" /> LIVE PRACTICE / 01</div>
            <h1 id="project-title">让手势成为一支<span>看得见的乐队。</span></h1>
          </div>
          <div className="intro-copy">
            <p>右手的运动速度驱动节拍，左手的高度控制音量。选择要进入现场的音轨，开启摄像头，开始指挥。</p>
            <div className="intro-facts">
              <span><span className="fact-dot amber" /> 3 TRACKS</span>
              <span><span className="fact-dot teal" /> 90 BPM</span>
              <span><span className="fact-dot coral" /> D MAJOR</span>
            </div>
          </div>
        </section>

        <section className="control-grid">
          <div className="panel camera-panel">
            <div className="panel-header">
              <div>
                <div className="panel-kicker"><Camera size={13} /> HAND TRACKING</div>
                <h2>指挥视窗</h2>
              </div>
              <div className={`connection-state ${cameraState}`}>
                {cameraState === 'ready' ? <Wifi size={13} /> : <WifiOff size={13} />}
                <span>{cameraMessage}</span>
              </div>
            </div>

            <div className="stage-viewport">
              <div className="stage-media" aria-label="手势摄像头画面">
                <video ref={videoRef} autoPlay muted playsInline />
                <canvas ref={canvasRef} />
              </div>
              {cameraState !== 'ready' && (
                <div className="stage-empty">
                  <div className="empty-icon"><Hand size={30} strokeWidth={1.2} /></div>
                  <strong>{cameraState === 'error' ? '无法读取摄像头' : '等待你的手势'}</strong>
                  <span>{cameraState === 'error' ? '仍可先选择音轨并试听循环' : '启动摄像头后，双手会出现在这里'}</span>
                </div>
              )}
              <div className="stage-readout readout-top-left">
                <span className="readout-label">INPUT</span>
                <strong>{modelState === 'ready' ? 'MEDIAPIPE HANDS' : 'CAMERA OFFLINE'}</strong>
              </div>
              <div className="stage-readout readout-top-right">
                <span className="readout-label">HANDS</span>
                <strong>{handState.count}/2</strong>
              </div>
              <div className="stage-readout readout-bottom-left">
                <span className="legend-key right-key" /> 右手 / SPEED
                <span className="legend-key left-key" /> 左手 / VOLUME
              </div>
            </div>

            <div className="camera-actions">
              <button
                className={`primary-button ${cameraState === 'ready' ? 'is-active' : ''}`}
                type="button"
                onClick={cameraState === 'ready' ? stopCamera : startCamera}
                disabled={cameraState === 'loading'}
              >
                {cameraState === 'ready' ? <CameraOff size={16} /> : <Camera size={16} />}
                {cameraState === 'loading' ? '正在连接…' : cameraState === 'ready' ? '关闭摄像头' : '启动摄像头'}
              </button>
              <div className="camera-note"><Sparkles size={14} /> 本地识别 · 低延迟</div>
            </div>
          </div>

          <aside className="panel telemetry-panel" aria-label="实时遥测">
            <div className="panel-header compact-header">
              <div>
                <div className="panel-kicker"><Activity size={13} /> LIVE TELEMETRY</div>
                <h2>指挥台</h2>
              </div>
              <span className="signal-badge"><span className="status-dot is-live" /> {gestureLabel}</span>
            </div>

            <div className="tempo-display">
              <div className="metric-label">CURRENT TEMPO</div>
              <div className="tempo-number">{currentBpm}<span>BPM</span></div>
              <div className="tempo-note">基准 {BASE_BPM} BPM · {tempoFactor.toFixed(2)}× 播放速度</div>
            </div>

            <div className="meter-stack">
              <MeterRow label="右手 · 运动速度" value={rightSpeed} valueText={`${Math.round(rightSpeed * 100)}%`} tone="amber" />
              <MeterRow label="左手 · 高度音量" value={leftHeight} valueText={`${Math.round(leftHeight * 100)}%`} tone="teal" />
              <MeterRow label="总音量 · 手动微调" value={volume} valueText={`${Math.round(volume * 100)}%`} tone="coral" />
            </div>

            <label className="volume-slider-row">
              <span><Volume2 size={14} /> 手动设定总音量</span>
              <input
                type="range"
                min="0.05"
                max="1"
                step="0.01"
                value={volume}
                onChange={handleManualVolume}
                aria-label="手动设定总音量"
              />
            </label>

            <div className="gesture-rules">
              <div className="rule-row"><span className="rule-index">01</span><span>右手上下摆动越快，播放越快</span><span className="rule-chip amber-chip">BPM</span></div>
              <div className="rule-row"><span className="rule-index">02</span><span>左手抬高，整体音量升高</span><span className="rule-chip teal-chip">VOL</span></div>
            </div>
          </aside>
        </section>

        <section
          className="panel mixer-panel"
          aria-labelledby="tracks-title"
          data-audio-engine="web-audio"
          data-pitch-engine="soundtouch-audioworklet"
          data-active-track-count={Object.keys(sourcesRef.current).length}
          data-playing={isPlaying}
          data-transport-position={currentTime.toFixed(3)}
        >
          <div className="mixer-header">
            <div>
              <div className="panel-kicker"><Layers3 size={13} /> ARRANGEMENT</div>
              <h2 id="tracks-title">选择进入现场的音轨</h2>
            </div>
            <div className="mixer-meta">
              <span>{selectedCount} / {TRACKS.length} ARMED</span>
              <span className="meta-divider" />
              <span>LOOP LENGTH {formatTime(TRACK_DURATION)}</span>
            </div>
          </div>

          <div className="track-grid">
            {TRACKS.map((track) => {
              const isSelected = selectedTrackIds.includes(track.id);
              return (
                <button
                  className={`track-card ${isSelected ? 'is-selected' : ''}`}
                  key={track.id}
                  type="button"
                  onClick={() => toggleTrack(track.id)}
                  aria-pressed={isSelected}
                  data-track-active={Boolean(sourcesRef.current[track.id])}
                  data-track-phase={isSelected && isPlaying ? currentTime.toFixed(3) : ''}
                  style={{ '--track-color': track.color }}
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
                    <span className="track-duration">21.2s · 90 BPM</span>
                  </div>
                  <span className="track-color-bar" />
                </button>
              );
            })}
          </div>

          <div className="transport-row">
            <div className="transport-main">
              <button className="transport-button" type="button" onClick={() => stopAudio(true)} aria-label="回到开头" title="回到开头">
                <RotateCcw size={17} />
              </button>
              <button className="play-button" type="button" onClick={togglePlayback} aria-label={isPlaying ? '暂停循环播放' : '开始循环播放'}>
                {isPlaying ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
                <span>{isPlaying ? '暂停循环' : '开始循环'}</span>
              </button>
              <button className="transport-button" type="button" onClick={() => stopAudio(false)} aria-label="停止播放" title="停止播放">
                <Square size={16} fill="currentColor" />
              </button>
            </div>
            <div className="timeline-wrap" aria-label="播放进度">
              <div className="timeline-labels"><span>{formatTime(currentTime)}</span><span>{formatTime(TRACK_DURATION)}</span></div>
              <div className="timeline"><span className="timeline-progress" style={{ width: `${playhead * 100}%` }} /><span className="timeline-thumb" style={{ left: `${playhead * 100}%` }} /></div>
            </div>
            <div className="transport-status"><Music2 size={15} /> {isPlaying ? 'ALL SELECTED TRACKS LOOPING' : 'READY TO PLAY'}</div>
          </div>

          {audioNotice && <div className="audio-notice"><CircleAlert size={14} /> {audioNotice}</div>}
        </section>

        <footer className="footer-row">
          <span><Info size={14} /> 播放基准：90 BPM · D 大调 · MP3</span>
          <span><SlidersHorizontal size={14} /> 手势输入会平滑处理，避免音量和速度跳变</span>
        </footer>
      </main>

    </div>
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

export default App;
