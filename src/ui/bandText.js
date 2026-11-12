import { BIG_BAND_SECTIONS, TIERS } from '../config/bigBand.js';
import { PRESET_BY_ENGINE } from '../rules/presets.js';

export const SECTION_BY_ID = new Map(BIG_BAND_SECTIONS.map((section) => [section.id, section]));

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
  if (zone.startsWith('form:')) return `曲式 · ${zone.slice(5)} 段`;
  return SECTION_BY_ID.get(zone)?.name ?? zone;
};

/** What a queued or finished intent means, in the conductor's words. */
export const intentText = (ruleId, engine, { pendingTier, pendingLevels = {} } = {}) => {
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
