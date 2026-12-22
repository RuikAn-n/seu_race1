import { BIG_BAND_SECTIONS, TIERS } from '../config/bigBand.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';
import { cadenzaById } from '../score/cadenzas.js';

export const SECTION_BY_ID = new Map(BIG_BAND_SECTIONS.map((section) => [section.id, section]));
export const selectSoloSection = (state) =>
  state.cadenzaPhase === 'playing' ? cadenzaById(state.cadenzaSoloist).sectionId : null;
export const selectSounding = (state) => state.sounding;
export const selectExchange = (state) => state.exchange;
export const PLAYING_ROLE = {
  lead: '领句', reply: '回应', call: '点奏', answer: '接句', score: '演奏',
  solo: '华彩独奏', accent: '重拍', fill: '过门', ending: '收束',
};
const SESSION_ACTIONS = {
  'guest-join': '第二位指挥接管管乐',
  'guest-level': '第二位指挥调整管乐',
  'guest-leave': '管乐交回主指挥',
  cadenza: '独奏入场',
  'cadenza-end': '全队回到原段',
  'key-D': '回到 D 调',
  'key-Eb': '升至 E♭ 调',
};

export const POSE_LABELS = {
  open: '手掌张开',
  fist: '握拳',
  point: '一指',
  two: '二指',
  three: '三指',
  unknown: '未识别',
};

export const zoneName = (zone) => {
  if (!zone) return '';
  return SECTION_BY_ID.get(zone)?.name ?? zone;
};

/** What a queued or finished intent means, in the conductor's words. */
export const intentText = (ruleId, engine, { pendingTier, pendingLevels = {} } = {}) => {
  if (SESSION_ACTIONS[ruleId]) return SESSION_ACTIONS[ruleId];
  const rule = PRESET_BY_ENGINE[engine].rules.find(({ id }) => id === ruleId);
  if (rule?.ui?.text) return rule.ui.text;
  if (ruleId === 'tier') return pendingTier != null ? `全体转入「${TIERS[pendingTier].name}」` : '全体换档';
  if (ruleId?.startsWith('manual-')) {
    const section = SECTION_BY_ID.get(ruleId.slice(7));
    const level = pendingLevels[section?.id];
    if (!section) return ruleId;
    if (level == null) return `${section.name}换段`;
    return level === 0 ? `${section.name}收住` : `${section.name}奏「${section.passages[level - 1].name}」`;
  }
  if (ruleId?.startsWith('scene-')) return `转入 ${ruleId.slice(6)} 段`;
  return ruleId;
};
