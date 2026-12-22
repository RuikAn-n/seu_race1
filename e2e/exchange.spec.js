import { expect, test } from '@playwright/test';
import { setup } from './gestures.js';

// No device is opened. Drive the actual hand classifier, scheduler and MIDI
// pump on a shared virtual clock, independently of the browser's frame rate.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.evaluate(() => {
    const { session } = window.__conductorDebug;
    const midi = session.engines.midi;
    let ms = 1000;
    const timers = { set: () => 1, clear: () => {} };
    midi.clock = () => ms / 1000;
    midi.timers = session.scheduler.timers = timers;
    session.startPlayheadLoop = () => {};
    session.store.setState({ cameraState: 'ready' });
    const hits = [];
    const cues = [];
    const enqueue = session.scheduler.enqueueAt.bind(session.scheduler);
    session.scheduler.enqueueAt = (intent, target) => {
      cues.push({ at: midi.now, id: intent.ruleId, action: intent.actions[0] });
      return enqueue(intent, target);
    };
    const attack = midi.onAttack;
    midi.onAttack = (hit) => {
      hits.push(hit);
      attack(hit);
    };
    // 15 ms MIDI service, hands at 33 Hz and visual updates at 22 Hz.
    const advance = (seconds, hands = [], each) => {
      const end = ms + seconds * 1000;
      while (ms < end) {
        ms += 15;
        if (ms % 30 === 10) session.handleHandFrame(window.__frame(ms, typeof hands === 'function' ? hands(midi.now) : hands));
        midi.pump();
        if (ms % 45 === 10) session.reactions.update(midi.now);
        each?.();
      }
      return session.state.exchange;
    };
    window.bandTest = { session, midi, hits, cues, advance };
  });
});

test('an actual held hand summons a three-hit call, an answer and synchronized lights', async ({ page }) => {
  const seen = await page.evaluate(async () => {
    const { session, advance, hits, cues, midi } = window.bandTest;
    await session.startPlayback();
    advance(0.45);
    const left = [[0.62, 0.17, 'three', 'left']];
    advance(0.18, left);
    const arming = session.state.armingProgress;
    for (let i = 0; i < 40 && session.state.exchange?.kind !== 'call'; i++) advance(0.03, left);
    const cue = cues.find(({ id }) => id === 'cue-trumpets-3');
    const hit = hits.find((h) => h.kind === 'call');
    return { arming, cue, hit, now: midi.now, lit: session.state.sounding.trumpets };
  });
  expect(seen.arming).toBeGreaterThan(0);
  expect(seen.hit.sectionId).toBe('trumpets');
  expect(seen.hit.at - seen.cue.at).toBeLessThan(0.405);
  expect(seen.now - seen.hit.at).toBeGreaterThanOrEqual(0);
  expect(seen.now - seen.hit.at).toBeLessThan(0.075);
  expect(seen.lit.at).toBe(seen.hit.at);
  await expect(page.locator('.exchange')).toContainText('小号组 点奏');
  await expect(page.locator('[data-zone="trumpets"]')).toHaveAttribute('data-attack', 'call');
  await expect(page.locator('[data-track-id="trumpets"]')).toHaveAttribute('data-attack', 'call');
  const calls = await page.evaluate(() => {
    const { session, advance, hits } = window.bandTest;
    for (let i = 0; i < 55 && session.state.exchange?.kind !== 'answer'; i++) advance(0.03);
    return hits.filter((hit) => hit.kind === 'call' && hit.sectionId === 'trumpets').map((hit) => hit.at);
  });
  expect(calls.filter((t, i) => !i || t - calls[i - 1] > 0.08)).toHaveLength(3);
  await expect(page.locator('.exchange')).toContainText('小号组 → 萨克斯组 接句');
  await page.evaluate(() => window.bandTest.session.stopPlayback(true));
  await expect(page.locator('[data-attack]')).toHaveCount(0);
});

for (const soloist of ['piano', 'sax']) {
  test(`two conductors trade cues under the ${soloist} and return on the same downbeat`, async ({ page }) => {
    const result = await page.evaluate(async (id) => {
      const { session: s, midi, hits, advance, cues } = window.bandTest;
      const main = [[0.23, 0.5, 'point', 'left'], [0.48, 0.53, 'fist', 'right']];
      const duo = (pose, y = 0.39) => [...main, [0.85, y, pose]];
      s.setCadenzaSoloist(id);
      s.setCadenzaAllowed(true);
      s.setSectionLevel('trombones', 1);
      if (id === 'sax') s.setKey('Eb');
      await s.startPlayback();
      advance(1, main);
      advance(1.4, duo('two'));
      const joined = s.state.guest;
      advance(1.1, duo('point', 0.18));
      const focused = s.state.guest;
      advance(0.12, main);
      const retained = !!s.state.guest;
      advance(1.4, duo('three'));
      const firstPoses = hits.filter((h) => h.source === 'guest' && h.kind === 'call').map((h) => h.sectionId);
      // Start another long figure just before the solo. Its reply must not leak in.
      advance(10.85, duo('three'));
      advance(1.25, duo('two', 0.15));
      for (let i = 0; i < 50 && !s.cadenzas.run; i++) advance(0.03, duo('two', 0.15));
      const run = s.cadenzas.run;
      const { startTime, endTime, cadenza, startAbs } = run;
      const soloChannel = cadenza.channel;
      const locked = cadenza.sectionId;
      const expected = cadenza.perform(startTime).filter((n) => !n.keyswitch)
        .map((n) => [n.note + (id === 'sax' ? 1 : 0), n.on]);
      let worst = 0;
      const sample = () => {
        if (midi.now < startTime || midi.now > endTime) return;
        const bandBeat = (s.transport.absolute - startAbs) * 1.5;
        const soloBeat = cadenza.rubato.beatAt(midi.now - startTime);
        worst = Math.max(worst, Math.abs(bandBeat - soloBeat));
      };
      const under = (seconds, pose, y) => advance(seconds, duo(pose, y), sample);
      s.setParam('tempo', 1.58);
      s.setSectionLevel(locked, 0);
      under(1.4, 'point');
      under(1.2, 'three', 0.22);
      s.setParam('volume', 0.35);
      under(1.5, 'fist');
      const quietStart = midi.now;
      under(1.25, 'fist');
      const quietEnd = midi.now;
      s.setParam('tempo', 0.72);
      under(1.5, 'two', 0.15);
      s.setParam('volume', 0.86);
      under(1.25, 'point', 0.18);
      s.setParam('tempo', 1.47);
      under(endTime - midi.now + 0.45, 'three', 0.29);
      const handback = { phase: s.state.cadenzaPhase, scene: s.band.scene, tempo: s.params.tempo,
        guest: s.state.guest, verdicts: s.state.cadenzaVerdicts.length };
      advance(3.1, main);
      const after = { guest: s.state.guest, levels: s.state.levels, tempo: s.params.tempo };
      s.stopPlayback(true);
      const sent = window.__midiSent.map(({ bytes, timestamp }) => ({
        kind: bytes[0] >> 4, channel: (bytes[0] & 15) + 1, pitch: bytes[1], value: bytes[2], at: timestamp / 1000,
      })).sort((a, b) => a.at - b.at);
      const notes = sent.filter((n) => n.kind === 9 && n.pitch >= 34);
      const solo = notes.filter((n) => n.channel === soloChannel && n.at >= startTime - 0.0001 && n.at < endTime - 0.004);
      const during = hits.filter((h) => h.at >= startTime && h.at < endTime - 0.004);
      const muted = notes.filter((n) => n.channel !== soloChannel && n.channel < 15 && n.channel !== 10
        && n.at > quietStart && n.at < quietEnd);
      const downbeat = notes.find((n) => n.channel === 16 && n.at >= endTime - 0.05);
      const held = new Set();
      const repeated = [];
      for (const n of sent) {
        if (n.pitch < 34 || ![8, 9].includes(n.kind)) continue;
        const name = n.channel + '-' + n.pitch;
        if (n.kind === 8) held.delete(name);
        else {
          if (held.has(name)) repeated.push([name, n.at]);
          held.add(name);
        }
      }
      const latencies = cues.filter(({ id, action, at }) => id.startsWith('guest-') && action.level && at < startTime - 1)
        .map(({ at }) => hits.find((h) => h.source === 'guest' && h.kind === 'call' && h.at >= at)?.at - at);
      return {
        joined, focused, retained, firstPoses: [...new Set(firstPoses)], handback, after, latencies,
        muted, repeated, held: [...held], worst, rejoinError: run.rejoin - endTime,
        downbeat: downbeat && [downbeat.pitch, downbeat.at - endTime], soloCount: solo.length, expectedCount: expected.length,
        wrong: solo.filter((n, i) => expected[i]?.[0] !== n.pitch || Math.abs(n.at - expected[i][1]) > 0.001),
        other: during.filter((h) => h.sectionId === locked && h.kind !== 'solo'),
        stale: during.filter((h) => ['accent', 'fill', 'call'].includes(h.kind)),
        answers: [...new Set(during.filter((h) => h.source === 'guest' && h.kind === 'answer').map((h) => h.sectionId))],
        breath: sent.filter((n) => n.kind === 11 && n.channel === 1 && n.pitch === 2 && n.at > startTime && n.at < endTime).length,
      };
    }, soloist);
    expect(result.joined.focus).toBe('trumpets');
    expect(result.focused.focus).toBe('saxes');
    expect(result.retained).toBe(true);
    expect(result.firstPoses).toEqual(['trumpets', 'saxes', 'trombones']);
    expect(result.latencies.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...result.latencies)).toBeLessThan(0.405);
    expect(result.soloCount).toBe(result.expectedCount);
    expect(result.wrong).toEqual([]);
    expect(result.other).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.muted).toEqual([]);
    expect(result.repeated).toEqual([]);
    expect(result.held).toEqual([]);
    expect(result.answers.sort()).toEqual(soloist === 'piano' ? ['saxes', 'trombones', 'trumpets'] : ['trombones', 'trumpets']);
    if (soloist === 'sax') expect(result.breath).toBeGreaterThan(150);
    expect(result.worst).toBeLessThan(0.2);
    expect(Math.abs(result.rejoinError)).toBeLessThan(0.012);
    expect(result.downbeat[0]).toBe(soloist === 'sax' ? 51 : 50);
    expect(Math.abs(result.downbeat[1])).toBeLessThan(0.025);
    expect(result.handback).toMatchObject({ phase: 'done', scene: 'A', verdicts: 4, guest: { focus: 'trombones' } });
    // The score returns immediately. The tempo gets the whole bar to recover.
    expect(result.handback.tempo * 90).toBeLessThan(80);
    expect(result.after.tempo).toBeCloseTo(114 / 90);
    expect(result.after.guest).toBeNull();
    expect(result.after.levels.trombones).toBe(1);
  });
}

test('a guest can retarget a riff while the main hand is beating, with no cue from a flicker', async ({ page }) => {
  await page.getByRole('checkbox', { name: '随机华彩' }).uncheck();
  await page.evaluate(async () => {
    const { session, advance } = window.bandTest;
    // The main right hand beats in four, the second pair leads the horns.
    const figure = [[0.44, 0.73, 0.34], [0.36, 0.69, 0.11], [0.55, 0.69, 0.12], [0.47, 0.65, 0.10]];
    window.hands = (pose, high = 0.3) => (time) => {
      const beats = (time - 1) * 2;
      const f = beats % 1;
      const left = figure[(Math.floor(beats) + 3) % 4];
      const right = figure[Math.floor(beats) % 4];
      const mix = f * f * (3 - 2 * f);
      const x = left[0] + mix * (right[0] - left[0]);
      const y = left[1] + mix * (right[1] - left[1]) - right[2] * Math.sin(Math.PI * f) ** 1.2;
      return [[0.18, 0.54, 'open', 'left'], [x, y, 'open', 'right'],
        ...(pose ? [[0.8, high, pose], [0.94, 0.6, 'open']] : [])];
    };
    await session.startPlayback();
    advance(2.6, window.hands(null));
    advance(1.5, window.hands('point'));
    advance(0.12, window.hands('fist'));
  });
  await expect(page.locator('.guest-desk')).toContainText('确认中');
  await expect(page.locator('.guest-desk')).toContainText('收住管乐');
  await expect(page.locator('[data-zone="saxes"]')).toBeDisabled();
  await expect(page.locator('[data-zone="drums"]')).toBeEnabled();
  const band = await page.evaluate(() => {
    const { session, advance, cues, hits } = window.bandTest;
    advance(0.6, window.hands('point'));
    advance(0.15, window.hands('three'));
    advance(0.12, window.hands(null));
    advance(1.6, window.hands('two', 0.17));
    for (let i = 0; i < 3; i++) {
      advance(1, window.hands('three'));
      advance(1, window.hands('two', 0.18));
    }
    const pulse = session.state.pulseCount;
    const guest = session.state.guest;
    const bpm = session.state.beatBpm;
    const actions = cues.filter(({ id }) => id.startsWith('guest-')).map(({ action }) => action);
    const accents = hits.filter((h) => h.source === 'baton' && h.kind === 'accent');
    return { pulse, guest, bpm, actions, accents, scene: session.state.scene };
  });
  expect(band.actions.some((a) => a.type === 'guestLeave' || a.level === 0)).toBe(false);
  expect(band.actions.map((a) => a.focus)).toEqual(['saxes', 'trumpets', 'trombones', 'trumpets', 'trombones', 'trumpets', 'trombones', 'trumpets']);
  expect(band.pulse).toBeGreaterThan(16);
  expect(band.bpm).toBeGreaterThanOrEqual(116);
  expect(band.bpm).toBeLessThanOrEqual(124);
  expect(band.accents.length).toBeGreaterThanOrEqual(3);
  expect(band.guest.focus).toBe('trumpets');
  expect(band.scene).toBe('A');
  await expect(page.locator('.guest-desk')).toHaveAttribute('data-guest-target', 'trumpets');
  await expect(page.locator('.guest-desk')).toHaveAttribute('data-arming', 'false');
  await expect(page.locator('[data-zone="trumpets"]')).toContainText('2 号领奏');
});

for (const id of ['sax', 'piano']) {
  test(`a pickup cue to the returning ${id} lands on beat one of the bridge`, async ({ page }) => {
    const result = await page.evaluate(async (soloist) => {
      const { session: s, midi, advance, hits, cues } = window.bandTest;
      const main = [[0.23, 0.5, 'point', 'left'], [0.48, 0.53, 'fist', 'right']];
      const guest = (pose) => [...main, [0.85, 0.23, pose]];
      const soloSax = soloist === 'sax';
      const hands = soloSax ? guest('two') : main;
      s.setScene('B');
      s.setCadenzaSoloist(soloist);
      s.setCadenzaAllowed(true);
      await s.startPlayback();
      advance(18, hands);
      const { startTime, endTime, cadenza } = s.cadenzas.run;
      const section = cadenza.sectionId;
      s.setSectionLevel(section, 0);
      advance(endTime - midi.now - (soloSax ? 0.5 : 0.17), hands);
      if (!soloSax) s.setSectionLevel('piano', 3);
      advance(1.8, soloSax ? guest('point') : main);
      const calls = hits.filter((hit) => hit.kind === 'call' && hit.sectionId === section && hit.at > startTime);
      const cue = cues.find(({ at, action }) => at > endTime - 0.5 && (action.focus === 'saxes' || action.track === 'piano'));
      const breath = window.__midiSent.filter(({ bytes, timestamp }) => bytes[0] === 0xb0 && bytes[1] === 2
        && timestamp / 1000 >= endTime - 0.001 && timestamp / 1000 <= endTime + 0.26);
      return { entry: calls[0]?.at - endTime, early: cue?.at - endTime, scene: s.band.scene,
        level: s.state.levels[section], breath: new Set(breath.map(({ bytes }) => bytes[2])).size };
    }, id);
    expect(result.early).toBeLessThan(-0.1);
    expect(Math.abs(result.entry)).toBeLessThan(0.012);
    expect(result.scene).toEqual('B');
    expect(result.level).toBe(3);
    if (id === 'sax') expect(result.breath).toBeGreaterThan(2);
  });
}

test('aborting the count-in and starting again never silences a fresh downbeat', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { session, midi, advance } = window.bandTest;
    await session.startPlayback({ when: midi.now + 0.5 });
    advance(0.22);
    session.stopPlayback(true);
    const sentInAdvance = window.__midiSent.filter(({ bytes }) => bytes[0] >> 4 === 9).length;
    await session.startPlayback({ fromTop: true });
    advance(0.6);
    const panic = Math.max(...window.__midiSent.filter(({ bytes }) => bytes[1] === 123).map((e) => e.timestamp));
    const first = Math.min(...window.__midiSent.filter(({ bytes }) => bytes[0] >> 4 === 9).map((e) => e.timestamp));
    return { sentInAdvance, panic, first, channel16: window.__midiSent.filter(({ bytes }) => bytes[0] === 0x9f).map((e) => e.bytes[1]) };
  });
  expect(result.sentInAdvance).toBe(0);
  expect(result.first).toBeGreaterThan(result.panic);
  expect(result.channel16.slice(0, 2)).toEqual([24, 50]);
});

test('the second conductor can lead the downbeat of a new phrase and key', async ({ page }) => {
  await page.getByRole('checkbox', { name: '随机华彩' }).uncheck();
  const result = await page.evaluate(async () => {
    const { session: s, advance, hits } = window.bandTest;
    s.setScene('B');
    await s.startPlayback();
    const start = s.transport.clock;
    const at = start + 16 * 60 / 114;
    advance(at - s.renderer.now - 0.18);
    // Deliberately book the guest first. The cue must use the harmony
    // of the destination, even across two different boundary calculations.
    s.scheduleGuest({ level: 3, focus: 'trumpets' });
    s.setScene('A');
    s.setKey('Eb');
    advance(1.6);
    const near = hits.filter((hit) => hit.at > at - 0.05 && hit.source === 'guest');
    const bass = window.__midiSent.find(({ bytes, timestamp }) => bytes[0] === 0x9f && bytes[1] > 24
      && timestamp >= 1000 * (at - 0.005));
    return { scene: s.band.scene, key: s.band.key, cue: near[0], bass: bass?.bytes[1],
      delta: near[0]?.at - at, reply: near.find((h) => h.kind === 'answer')?.sectionId };
  });
  // Bar five of the head starts on F#2, raised to G2 (+12 for Ample Bass U).
  expect(result).toMatchObject({ scene: 'A', key: 'Eb', bass: 55, cue: { sectionId: 'trumpets', kind: 'call' },
    reply: 'saxes' });
  expect(Math.abs(result.delta)).toBeLessThan(0.002);
});

test('two fists close the chorus together, leaving an armed solo for the next take', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { session: s, midi, hits, advance } = window.bandTest;
    s.setTierManual(3);
    s.setSectionLevel('trombones', 0);
    s.setKey('Eb');
    s.setCadenzaAllowed(true);
    await s.startPlayback();
    const start = s.transport.clock;
    advance(14.82);
    advance(2.4, [[0.23, 0.41, 'fist', 'left'], [0.53, 0.51, 'fist', 'right']]);
    const end = start + 32 * 60 / 114;
    const last = hits.filter((hit) => hit.at > end - 1.45 * 60 / 114);
    const sent = window.__midiSent.filter(({ bytes, timestamp }) => bytes[0] >> 4 === 9
      && bytes[1] > 33 && timestamp / 1000 >= end - 0.6);
    const late = sent.filter(({ timestamp }) => timestamp / 1000 >= end - 0.05);
    // The virtual MIDI clock can pass the cutoff before the UI timer fires.
    const cutoff = midi.cutoffAt;
    s.stopPlayback(true);
    return { cutoff, phase: s.state.cadenzaPhase, late: late.length,
      kinds: [...new Set(last.map(({ kind }) => kind))], sections: [...new Set(last.map(({ sectionId }) => sectionId))].sort(),
      bass: sent.filter(({ bytes }) => bytes[0] === 0x9f).map(({ bytes }) => bytes[1]),
      reset: midi.cutoffAt === Infinity };
  });
  expect(result.cutoff).toBeCloseTo(32 * 60 / 90);
  expect(result.phase).toBe('armed');
  expect(result.sections).toEqual(['bass', 'drums', 'piano', 'saxes', 'trumpets']);
  expect(result.kinds).toEqual(['ending']);
  expect(result.bass).toEqual([51]);
  expect(result.late).toBe(0);
  expect(result.reset).toBe(true);
});

for (const [soloist, bars, draw, bpm] of [['piano', 4, 0.1, 84], ['sax', 8, 0.9, 76]]) {
  test(`one conductor gets a random ${soloist} after ${bars} bars, with a visible score and synchronized backing`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByRole('checkbox', { name: '随机华彩' })).toBeChecked();
    await page.evaluate(async ({ bars, draw }) => {
      const { session, advance } = window.bandTest;
      session.cadenzas.random = () => draw;
      await session.startPlayback();
      window.bandTest.downbeat = session.transport.clock;
      advance((bars - 2) * 4 * 60 / 114 - 0.2);
    }, { bars, draw });
    await expect(page.locator('.cadenza-score')).toHaveCount(0);
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      window.bandTest.advance(0.55);
    });
    await expect(page.locator('.cadenza-status')).toContainText('还有 2 小节');
    const score = page.locator(`.cadenza-score[data-cadenza="${soloist}"]`);
    await expect(score).toHaveAttribute('data-page', '1');
    await expect(page.locator('.cadenza-tempos .is-solo')).toHaveText(String(bpm));
    const onScreen = async () => {
      for (const selector of ['.cadenza-score svg', '.cadenza-tempos', '.tempo-curve', '.stage-viewport', '.play-button']) {
        await expect(page.locator(selector)).toBeInViewport({ ratio: 0.99 });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    };
    await onScreen();
    const start = await page.evaluate(() => {
      const { session: s, advance } = window.bandTest;
      const downbeat = window.bandTest.downbeat;
      advance(4.9);
      const { startTime, startAbs } = s.cadenzas.run;
      return { start: startTime - downbeat, beat: startAbs * 1.5, position: s.engines.midi.scorePosition(startAbs), guest: s.state.guest };
    });
    expect(start.beat).toBeCloseTo(bars * 4, 6);
    // The last four beats gradually slow from 114 to the written solo tempo.
    const delay = start.start - bars * 4 * 60 / 114;
    expect(delay).toBeGreaterThan(0.3);
    expect(delay).toBeLessThan(0.5);
    expect(start.position).toBe(0);
    expect(start.guest).toBeFalsy();
    await expect(score.locator('.abcjs-mm0.is-now').first()).toBeVisible();
    await page.evaluate(() => {
      const { session, advance } = window.bandTest;
      for (let i = 0; i < 100 && session.state.cadenzaBeat < 17; i++) advance(0.2);
    });
    await expect(score).toHaveAttribute('data-page', '2');
    await expect(score.locator('.abcjs-mm4.is-now').first()).toBeVisible();
    await onScreen();
    await expect(page.locator('.track-grid')).toBeInViewport({ ratio: 0.99 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(score).toHaveAttribute('data-page', '3');
    await expect(score.locator('.abcjs-mm4.is-now').first()).toBeVisible();
    await onScreen();
    await page.setViewportSize({ width: 375, height: 667 });
    await onScreen();
    await page.evaluate(() => {
      const { session, advance } = window.bandTest;
      for (let i = 0; i < 70 && session.state.cadenzaBeat < 29; i++) advance(0.2);
    });
    await expect(score).toHaveAttribute('data-page', '4');
    await expect(score.locator('.abcjs-mm7.is-now').first()).toBeVisible();
    const result = await page.evaluate(() => {
      const { session: s, advance, midi } = window.bandTest;
      const { endTime, startTime, cadenza, startAbs } = s.cadenzas.run;
      advance(endTime - midi.now + 0.4);
      const notes = window.__midiSent.filter(({ bytes: [status, pitch] }) => status >> 4 === 9 && pitch >= 34);
      const bass = (at) => notes.filter(({ bytes, timestamp }) => bytes[0] === 159 && Math.abs(timestamp / 1000 - at) < 0.04).map(({ bytes }) => bytes[1]);
      const solo = notes.filter(({ bytes, timestamp }) => bytes[0] === 143 + cadenza.channel
        && timestamp / 1000 >= startTime - 0.0001 && timestamp / 1000 < endTime - 0.004);
      return {
        phase: s.state.cadenzaPhase, score: s.state.cadenzaResult?.score,
        first: bass(startTime), returnNotes: bass(endTime),
        rest: (s.cadenzas.drawAt - startAbs) * 1.5 / 4 - 8,
        notes: solo.map(({ bytes }) => bytes[1]),
        expected: cadenza.perform(startTime).filter((n) => !n.keyswitch).map((n) => n.note),
      };
    });
    expect(result.phase).toBe('done');
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.notes).toEqual(result.expected);
    expect(result.first).toEqual([50]);
    expect(result.returnNotes).toEqual([bars === 4 ? 54 : 50]);
    expect(result.rest).toBeCloseTo(bars === 4 ? 8 : 12);
    await expect(score).toHaveCount(0);
  });
}

test('random previews can be skipped, disabled or replaced with a manual booking', async ({ page }) => {
  await page.evaluate(async () => {
    const { session, advance } = window.bandTest;
    session.cadenzas.random = () => 0.1;
    await session.startPlayback();
    advance(4.5);
  });
  await page.getByRole('switch', { name: /允许华彩/ }).click();
  await page.evaluate(() => window.bandTest.advance(4.6));
  await expect(page.locator('[data-cadenza-phase="off"]')).toBeVisible();
  await page.evaluate(() => window.bandTest.advance(4.3));
  await expect(page.locator('[data-cadenza-phase="armed"]')).toBeVisible();
  const random = page.getByRole('checkbox', { name: '随机华彩' });
  await random.uncheck();
  await page.evaluate(() => window.bandTest.advance(23));
  await expect(page.locator('[data-cadenza-phase="off"]')).toBeVisible();
  await random.check();
  await page.getByRole('radio', { name: '萨克斯' }).click();
  await page.getByRole('switch', { name: /允许华彩/ }).click();
  await random.uncheck();
  await expect(page.locator('[data-cadenza-phase="armed"]')).toBeVisible();
  await page.evaluate(() => window.bandTest.advance(16));
  await expect(page.locator('[data-cadenza-phase="playing"] [data-cadenza="sax"]')).toBeVisible();
});

test('random solos follow a change of tempo, keep the second conductor and reset on stop', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { session: s, midi, advance } = window.bandTest;
    const main = [[0.23, 0.5, 'point', 'left'], [0.48, 0.53, 'fist', 'right']];
    const duo = [...main, [0.86, 0.24, 'point']];
    const draws = [0.1, 0.9, 0.1, 0.1];
    s.cadenzas.random = () => draws.shift() ?? 0.1;
    await s.startPlayback();
    advance(3, main);
    s.setParam('tempo', 1, { force: true });
    advance(3.3, duo);
    const preview = s.state.cadenzaBarsToGo;
    advance(2.3, duo);
    const waiting = s.state.cadenzaPhase;
    advance(1.8, duo);
    const { startAbs, endTime, cadenza } = s.cadenzas.run;
    const lead = s.state.guest.lead;
    advance(endTime - midi.now + 0.3, duo);
    const rejoined = s.state.guest.lead;
    advance(16.3, main);
    const next = [s.state.cadenzaPhase, s.state.cadenzaSoloist];
    s.stopPlayback(true);
    const stopped = [s.state.cadenzaPhase, s.cadenzas.drawAt, s.cadenzas.at];
    await s.startPlayback();
    advance(11, main);
    return { preview, waiting, beat: startAbs * 1.5, id: cadenza.id, lead, rejoined, next, stopped, restarted: s.state.cadenzaPhase };
  });
  expect(result).toEqual({
    preview: 2, waiting: 'armed', beat: 16, id: 'sax', lead: 'trombones', rejoined: 'saxes',
    next: ['armed', 'piano'], stopped: ['off', null, null], restarted: 'playing',
  });
});

test('the last bar eases into either solo and the first bar back restores the prior pulse', async ({ page }) => {
  const runs = await page.evaluate(async () => {
    const { session: s, advance, midi } = window.bandTest;
    const results = [];
    for (const [soloist, bpm, camera] of [['piano', 114, true], ['sax', 114, true], ['sax', 145, false], ['piano', 65, false]]) {
      s.stopPlayback(true);
      s.store.setState({ cameraState: camera ? 'ready' : 'off' });
      s.setParam('tempo', bpm / 90);
      s.setCadenzaSoloist(soloist);
      s.setCadenzaAllowed(true);
      await s.startPlayback();
      const beat = () => s.transport.absolute * 1.5;
      const speed = () => s.params.tempo * 90;
      const samples = [];
      let last = bpm;
      let jump = 0;
      let run;
      for (let tick = 0; tick < 4500 && beat() < 68.2; tick++) {
        advance(0.015);
        run ??= s.cadenzas.run;
        if ((beat() >= 28 && beat() < 33) || beat() >= 63) {
          jump = Math.max(jump, Math.abs(speed() - last));
        }
        samples[Math.floor(beat())] ??= speed();
        last = speed();
      }
      results.push({ bpm, jump, entry: samples.slice(28, 33), exit: samples.slice(64, 69),
        target: run.cadenza.rubato.bpmAt(0), error: run.rejoin - run.endTime, done: midi.now > run.endTime });
    }
    return results;
  });
  for (const { bpm, jump, entry, exit, target, error, done } of runs) {
    expect(done).toBe(true);
    expect(Math.abs(error)).toBeLessThan(0.012);
    expect(jump).toBeLessThan(1);
    expect(entry[0]).toBeCloseTo(bpm);
    expect(Math.abs(entry[2] - (bpm + target) / 2)).toBeLessThan(1.5);
    expect(Math.abs(entry[4] - target)).toBeLessThan(0.5);
    expect(Math.abs(exit[2] - (bpm + exit[0]) / 2)).toBeLessThan(1.5);
    expect(exit[4]).toBeCloseTo(bpm, 1);
  }
});

test('changing the soloist or cancelling mid-ritardando preserves the original tempo', async ({ page }) => {
  const speeds = await page.evaluate(async () => {
    const { session: s, advance } = window.bandTest;
    s.cadenzas.random = () => 0.1;
    await s.startPlayback();
    advance(7.6);
    const initial = s.params.tempo;
    s.setCadenzaSoloist('sax');
    advance(0.6);
    const retargeted = s.params.tempo;
    s.setRandomCadenzas(false);
    const cancelled = s.params.tempo;
    advance(3.5);
    return [initial, retargeted, cancelled, s.params.tempo].map((v) => v * 90);
  });
  expect(speeds[0]).toBeLessThan(104);
  expect(speeds[1]).toBeLessThan(speeds[0]);
  expect(speeds[2]).toBe(speeds[1]);
  expect(speeds[3]).toBeCloseTo(114);
});
