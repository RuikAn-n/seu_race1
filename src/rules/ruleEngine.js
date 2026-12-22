import { STAGE_ZONES } from '../config/stage.js';
import { clamp, lerp } from '../lib/math.js';

/**
 * Data-driven gesture rule engine.
 *
 * Rules are plain objects (JSON-serialisable) evaluated against feature
 * frames produced by features/handFeatures.js. Two kinds exist:
 *
 * ── continuous ─────────────────────────────────────────────────────────────
 * Continuously drives a conductor parameter from a feature.
 *   {
 *     id: 'right-hand-tempo',
 *     type: 'continuous',
 *     target: 'tempo',                 // conductor parameter
 *     priority: 0,                     // highest matching rule per target wins
 *     when: { hand: 'right' },         // condition, see below
 *     input: 'rightMotion',            // feature name
 *     map: { inRange: [0, 1], outRange: [0.78, 1.62], deadzone: 0.055, rest: 1 },
 *     smoothing: 0.18,                 // lerp factor per frame (1 = none)
 *     otherwise: { value: 1, smoothing: 0.08 },  // when no rule matches; omit to hold
 *   }
 *
 * ── trigger ────────────────────────────────────────────────────────────────
 * Fires discrete actions once when a condition is met (edge-triggered: it
 * re-arms only after the condition becomes false again).
 *   {
 *     id: 'cue-piano',
 *     type: 'trigger',
 *     when: { all: [{ hand: 'left', pose: 'point' }, { hand: 'right', pose: 'open' }] },
 *     holdMs: 250,                     // condition must hold this long
 *     graceMs: 200,                    // dropouts this short do not restart the hold
 *     cooldownMs: 1500,                // minimum time between firings
 *     group: 'cues',                   // only the highest-priority rule of a group fires per frame
 *     priority: 10,
 *     quantize: 'bar',                 // 'now' | 'swing' | 'beat' | 'bar' | 'phrase' — applied by the scheduler
 *     actions: [{ type: 'enableTrack', track: 'piano' }],
 *       // big band: { type: 'setLevel', track, level }, { type: 'setScene', scene },
 *       //           { type: 'releaseAll' }, { type: 'stopPlayback' },
 *       //           { type: 'nextKey' }, { type: 'setKey', key }
 *   }
 *
 * ── conditions ─────────────────────────────────────────────────────────────
 *   { hand: 'left' }                      hand present
 *   { hand: 'left', present: false }      hand absent
 *   { hand: 'right', pose: 'fist' }       hand present with pose (open|fist|point|two|three);
 *                                         `pose` may be a list, any of which matches
 *   { hand: 'left', zone: 'saxes' }       hand over a stage zone (config/stage.js);
 *                                         combines with `pose`
 *   { feature: 'rightMotion', gt: 0.5 }   comparisons: gt, gte, lt, lte
 *   { event: 'ictus' }                    one-frame event
 *   { all: [...] } / { any: [...] } / { not: {...} }
 */

export const ACTION_TYPES = ['enableTrack', 'disableTrack', 'toggleTrack', 'setParam', 'setLevel', 'setScene', 'releaseAll', 'stopPlayback', 'nextKey', 'setKey'];
export const QUANTIZE_UNITS = ['now', 'swing', 'beat', 'bar', 'phrase'];
const HANDS = ['left', 'right'];
const COMPARATORS = ['gt', 'gte', 'lt', 'lte'];

// ── validation ────────────────────────────────────────────────────────────

const fail = (rule, message) => {
  throw new Error(`Rule "${rule?.id ?? '?'}": ${message}`);
};

const validateCondition = (rule, condition, context) => {
  if (!condition || typeof condition !== 'object') fail(rule, 'condition must be an object');
  if (condition.all || condition.any) {
    const list = condition.all ?? condition.any;
    if (!Array.isArray(list) || !list.length) fail(rule, '"all"/"any" must be a non-empty array');
    list.forEach((item) => validateCondition(rule, item, context));
    return;
  }
  if (condition.not) {
    validateCondition(rule, condition.not, context);
    return;
  }
  if (condition.hand) {
    if (!HANDS.includes(condition.hand)) fail(rule, `unknown hand "${condition.hand}"`);
    [condition.pose ?? []].flat().forEach((pose) => {
      if (!context.poses.includes(pose)) fail(rule, `unknown pose "${pose}"`);
    });
    if (condition.zone && context.zones && !context.zones.includes(condition.zone)) {
      fail(rule, `unknown zone "${condition.zone}"`);
    }
    return;
  }
  if (condition.feature) {
    if (!context.features.includes(condition.feature)) fail(rule, `unknown feature "${condition.feature}"`);
    if (!COMPARATORS.some((key) => typeof condition[key] === 'number')) {
      fail(rule, `feature condition needs one of ${COMPARATORS.join('/')}`);
    }
    return;
  }
  if (condition.event) {
    if (!context.events.includes(condition.event)) fail(rule, `unknown event "${condition.event}"`);
    return;
  }
  fail(rule, `unrecognised condition ${JSON.stringify(condition)}`);
};

export const DEFAULT_VOCABULARY = {
  features: ['rightMotion', 'leftHeight', 'leftHeightSmoothed', 'beatBpm', 'pulseBpm', 'beatInBar', 'beatSize', 'leftSpeed', 'rightSpeed'],
  events: ['ictus', 'pulse'],
  poses: ['open', 'fist', 'point', 'two', 'three'],
  zones: STAGE_ZONES.map((zone) => zone.id),
};

export const validateRules = (rules, { params, tracks = [], vocabulary = DEFAULT_VOCABULARY } = {}) => {
  if (!Array.isArray(rules)) throw new Error('Rules must be an array');
  const ids = new Set();

  rules.forEach((rule) => {
    if (!rule?.id) fail(rule, 'missing id');
    if (ids.has(rule.id)) fail(rule, 'duplicate id');
    ids.add(rule.id);
    validateCondition(rule, rule.when, vocabulary);

    if (rule.type === 'continuous') {
      if (params && !(rule.target in params)) fail(rule, `unknown target "${rule.target}"`);
      if (!vocabulary.features.includes(rule.input)) fail(rule, `unknown input "${rule.input}"`);
      if (rule.smoothing != null && !(rule.smoothing > 0 && rule.smoothing <= 1)) {
        fail(rule, 'smoothing must be in (0, 1]');
      }
      return;
    }

    if (rule.type === 'trigger') {
      if (!Array.isArray(rule.actions) || !rule.actions.length) fail(rule, 'needs at least one action');
      if (rule.quantize && !QUANTIZE_UNITS.includes(rule.quantize)) {
        fail(rule, `quantize must be one of ${QUANTIZE_UNITS.join('/')}`);
      }
      rule.actions.forEach((action) => {
        if (!ACTION_TYPES.includes(action.type)) fail(rule, `unknown action "${action.type}"`);
        if (action.type === 'setLevel' && !(Number.isInteger(action.level) && action.level >= 0)) {
          fail(rule, 'setLevel needs a whole level of 0 or more');
        }
        if (action.type === 'setScene' && !action.scene) fail(rule, 'setScene needs a scene');
        if (action.type === 'setKey' && !action.key) fail(rule, 'setKey needs a key');
        if ((action.type.endsWith('Track') || action.type === 'setLevel') && tracks.length && !tracks.includes(action.track)) {
          fail(rule, `unknown track "${action.track}"`);
        }
        if (action.type === 'setParam' && params && !(action.target in params)) {
          fail(rule, `unknown param "${action.target}"`);
        }
      });
      return;
    }

    fail(rule, `unknown type "${rule.type}"`);
  });

  return rules;
};

// ── evaluation ────────────────────────────────────────────────────────────

export const evaluateCondition = (condition, frame) => {
  if (condition.all) return condition.all.every((item) => evaluateCondition(item, frame));
  if (condition.any) return condition.any.some((item) => evaluateCondition(item, frame));
  if (condition.not) return !evaluateCondition(condition.not, frame);

  if (condition.hand) {
    const hand = frame.hands[condition.hand];
    const wantPresent = condition.present ?? true;
    if (!wantPresent) return !hand.present;
    if (!hand.present) return false;
    if (condition.zone && hand.zone !== condition.zone) return false;
    return condition.pose ? [condition.pose].flat().includes(hand.pose) : true;
  }

  if (condition.feature) {
    const value = frame.features[condition.feature];
    if (typeof value !== 'number') return false;
    if (condition.gt != null && !(value > condition.gt)) return false;
    if (condition.gte != null && !(value >= condition.gte)) return false;
    if (condition.lt != null && !(value < condition.lt)) return false;
    if (condition.lte != null && !(value <= condition.lte)) return false;
    return true;
  }

  if (condition.event) return Boolean(frame.events[condition.event]);
  return false;
};

export const applyMap = (value, map) => {
  if (!map) return value;
  const { inRange = [0, 1], outRange = inRange, deadzone, rest } = map;
  if (deadzone != null && value <= deadzone) return rest ?? outRange[0];
  const span = inRange[1] - inRange[0];
  const amount = span === 0 ? 0 : clamp((value - inRange[0]) / span, 0, 1);
  return lerp(outRange[0], outRange[1], amount);
};

const byPriority = (a, b) => (b.priority ?? 0) - (a.priority ?? 0);

/**
 * @param {object[]} rules validated rules
 * @returns {{ evaluate(frame, params): { params, intents, active, arming }, reset() }}
 *   `arming` is the trigger closest to firing, { ruleId, progress 0..1 }, or null:
 *   what the conductor is in the middle of asking for.
 */
export const createRuleEngine = (rules) => {
  const continuousByTarget = new Map();
  const triggers = [];

  [...rules].sort(byPriority).forEach((rule) => {
    if (rule.type === 'continuous') {
      if (!continuousByTarget.has(rule.target)) continuousByTarget.set(rule.target, []);
      continuousByTarget.get(rule.target).push(rule);
    } else {
      triggers.push(rule);
    }
  });

  // Per-trigger runtime state.
  const triggerState = new Map();
  const reset = () => {
    triggerState.clear();
    triggers.forEach((rule) =>
      triggerState.set(rule.id, { since: null, lastTrue: -Infinity, latched: false, lastFired: -Infinity }),
    );
  };
  reset();

  /**
   * @param frame feature frame
   * @param {Record<string, number>} params current conductor parameter values
   * @returns {{ params: Record<string, number>, intents: object[], active: string[] }}
   *   `params` contains only targets a rule wrote this frame.
   */
  const evaluate = (frame, params) => {
    const nextParams = {};
    const active = [];
    const time = frame.timestamp;

    continuousByTarget.forEach((targetRules, target) => {
      const current = params[target];
      const matched = targetRules.find((rule) => evaluateCondition(rule.when, frame));
      if (matched) {
        const raw = frame.features[matched.input];
        if (typeof raw !== 'number') return;
        nextParams[target] = lerp(current, applyMap(raw, matched.map), matched.smoothing ?? 1);
        active.push(matched.id);
        return;
      }
      const fallback = targetRules.find((rule) => rule.otherwise);
      if (fallback) {
        nextParams[target] = lerp(current, fallback.otherwise.value, fallback.otherwise.smoothing ?? 1);
      }
    });

    const firedGroups = new Set();
    const intents = [];
    let arming = null;

    triggers.forEach((rule) => {
      const state = triggerState.get(rule.id);
      const holds = evaluateCondition(rule.when, frame);

      if (!holds) {
        // Hand tracking flickers: a frame or two of another pose, or no hand
        // at all, must not cost the conductor the gesture they are holding.
        if (state.since != null && time - state.lastTrue <= (rule.graceMs ?? 0)) return;
        state.since = null;
        state.latched = false;
        return;
      }
      state.lastTrue = time;
      if (state.since == null) state.since = time;
      if (state.latched) return;
      if (time - state.since < (rule.holdMs ?? 0)) {
        const progress = (time - state.since) / rule.holdMs;
        if (!arming || progress > arming.progress) arming = { ruleId: rule.id, progress };
        return;
      }
      if (time - state.lastFired < (rule.cooldownMs ?? 0)) return;

      // Fire or be suppressed by a higher-priority rule of the same group; in
      // both cases the gesture is consumed until it is released.
      state.latched = true;
      if (rule.group && firedGroups.has(rule.group)) return;
      if (rule.group) firedGroups.add(rule.group);

      state.lastFired = time;
      active.push(rule.id);
      intents.push({ ruleId: rule.id, actions: rule.actions, quantize: rule.quantize ?? 'now', time });
    });

    return { params: nextParams, intents, active, arming };
  };

  return { evaluate, reset };
};
