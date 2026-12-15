// 概念版金币任务编排（Worker 接管 kgcoin.py）
//
// 目标：每天每账号刷到设定档位（默认 1w 保守档，对齐 kgcoin.py --target 1w），
// 金币进概念版钱包（可提现），不再走音乐侧金币任务。
//
// 免费版 Workers 限制：每次调用最多 50 个子请求、单次 cron 墙钟 15 分钟。
// 所以拆成两条 cron：
//   00:30（CRON_YOUTH_MAIN）  签到 / 听歌上报 / 福利中心 / 拉任务清单 / 开刷
//   每 10 分钟（CRON_YOUTH_TICK）  续跑翻倍链与剩余任务 + 宝箱 1105 冷却领取
// 进度全部写 KV（youth_coin_state），跨天自动重置；达标即停。
import { beijingDate } from './checkin.js';
import { makeBudget } from './coin.js';
import {
  youthSignState,
  parseYouthSignState,
  youthCheckRisk,
  youthSignon,
  youthListenReport,
  youthInviteTaskReport,
  youthAccountStat,
  youthReceiveNewUserVip,
  youthRankAward,
  youthSystemInfos,
  parseYouthSystemInfos,
  youthTaskInfo,
  parseYouthTaskInfo,
  youthTaskSubmit,
  parseYouthSubmit,
  respOk,
  respErr,
} from './kugou/youth-coin.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sleep = (min, max) => delay(min + Math.random() * Math.max(0, max - min));

/* ─────────────── 档位（对齐 kgcoin.py TARGET_PRESETS）─────────────── */

export const YOUTH_PRESETS = [
  { target: 10000, label: '1w 保守', caps: { 9: 5, 45: 2, 2022: 1, 1105: 8, 1107: 3 }, doubleMax: 4 },
  { target: 100000, label: '10w 中等', caps: { 9: 25, 45: 8, 2022: 2, 1105: 20, 1107: 5 }, doubleMax: 8 },
  { target: 250000, label: '25w 激进', caps: { 9: 60, 45: 15, 2022: 4, 1105: 35, 1107: 10 }, doubleMax: 12 },
];

const DEFAULT_TARGET = 10000;

export function parseYouthTarget(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = String(raw).trim().toLowerCase().replace(/[, _]/g, '');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)w$/);
  if (m) return Math.round(parseFloat(m[1]) * 10000);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return null;
}

/** 任意目标 → 不小于目标的最小档（偏向保守） */
export function resolveYouthCfg(raw) {
  const parsed = parseYouthTarget(raw);
  const target = parsed && parsed > 0 ? parsed : DEFAULT_TARGET;
  let preset = YOUTH_PRESETS[YOUTH_PRESETS.length - 1];
  for (const p of YOUTH_PRESETS) {
    if (target <= p.target) {
      preset = p;
      break;
    }
  }
  return {
    target,
    label: preset.label,
    caps: { ...preset.caps },
    doubleMax: preset.doubleMax,
    baseGap: [2000, 3500],
    doubleGap: [1500, 2500],
  };
}

// 跳过任务：2124 需广告 SDK 试玩回传，领不到；1 是占位；1105 单独走宝箱流程
const SKIP_TASKS = [2124];
// 这些任务的 show_coins 在任务表里是 0 或不准确，按 kgcoin.py 固定值提交
const SHOW_OVERRIDE = { 9: 200, 2022: 100, 45: 200 };
// 听歌上报（2006 判定通道）用常驻热门歌曲 mixsongid
const LISTEN_SONGS = [937093, 3146767];
// 翻倍档奖励类型：2 = 每档 +500（最优）
const DOUBLE_AWARD_TYPE = 2;

/* ─────────────── 当日进度 ─────────────── */

export function ensureYouthDay(state, date = beijingDate()) {
  if (!state || state.date !== date) return { date, users: {} };
  if (!state.users) state.users = {};
  return state;
}

function userState(state, userid) {
  const key = String(userid);
  if (!state.users[key]) {
    state.users[key] = {
      coins: 0,
      signon: 0,
      listen: 0,
      welfare: 0,
      tasks: null,
      pending: null,
      chest: { count: 0, next: 0, done: 0, dead: 0, fails: 0 },
      logs: [],
      updatedAt: 0,
    };
  }
  const st = state.users[key];
  if (!st.chest) st.chest = { count: 0, next: 0, done: 0, dead: 0, fails: 0 };
  if (!Array.isArray(st.logs)) st.logs = [];
  if (!Array.isArray(st.tasks) && st.tasks !== null) st.tasks = null;
  return st;
}

function maskIdentifier(value) {
  const s = String(value ?? '');
  if (s.length === 0) return '';
  if (s.length <= 2) return '*'.repeat(s.length);
  if (s.length <= 6) return `${s[0]}***${s[s.length - 1]}`;
  return `${s.slice(0, 3)}***${s.slice(-2)}`;
}

function maskDisplayName(name) {
  const s = String(name ?? '');
  if (s.length === 0) return '';
  if (s.length === 1) return `${s[0]}********`;
  if (s.length === 2) return `${s[0]}********${s[1]}`;
  return `${s.slice(0, 3)}***${s.slice(-2)}`;
}

function nickOf(user) {
  return user.nickname ? maskDisplayName(user.nickname) : maskIdentifier(user.userid);
}

/** 从共享预算里切一块给单个账号 */
function budgetSlice(parent, size) {
  const cap = Math.max(0, Math.floor(size));
  let used = 0;
  return {
    max: cap,
    get used() {
      return used;
    },
    get left() {
      return Math.max(0, cap - used);
    },
    take(n = 1) {
      if (used + n > cap) return false;
      if (!parent.take(n)) return false;
      used += n;
      return true;
    },
  };
}

function pushLog(st, log, nick, msg) {
  log(`[概念版金币] ${nick} ${msg}`);
  st.logs.push(msg);
  if (st.logs.length > 20) st.logs.splice(0, st.logs.length - 20);
}

function errText(ps) {
  if (!ps) return '无响应';
  return `${ps.error || '无奖励'}${ps.errcode ? `（errcode ${ps.errcode}）` : ''}`;
}

/* ─────────────── 每日准备：签到 / 听歌上报 / 福利中心 / 任务清单 ─────────────── */

async function prepSignon(user, st, nick, budget, log) {
  if (st.signon) return;
  if (budget.left < 3) return;
  budget.take();
  const ss = parseYouthSignState(await youthSignState(user));
  if (!ss.ok) {
    pushLog(st, log, nick, `签到状态查询失败：${ss.error}`);
    return;
  }
  if (!ss.today) {
    st.signon = 1;
    return;
  }
  if (ss.state !== 0) {
    st.signon = 1;
    pushLog(st, log, nick, '今日已签到');
    return;
  }
  budget.take();
  try {
    await youthCheckRisk(user, 100001);
  } catch {
    /* 风控检查失败不阻塞签到 */
  }
  await sleep(600, 1200);
  budget.take();
  const r = await youthSignon(user, ss.code);
  if (respOk(r)) {
    st.signon = 1;
    pushLog(st, log, nick, '签到成功');
  } else {
    st.signonFails = Number(st.signonFails || 0) + 1;
    pushLog(st, log, nick, `签到失败：${respErr(r)}`);
    if (st.signonFails >= 2) st.signon = 2; // 连续失败不再重试，避免每轮空耗（2 = 失败收工）
  }
}

async function prepListen(user, st, nick, budget, log) {
  if (st.listen) return;
  if (budget.left < 2) return;
  let ok = 0;
  for (const sid of LISTEN_SONGS) {
    if (budget.left < 1) break;
    budget.take();
    const r = await youthListenReport(user, sid);
    if (respOk(r)) ok++;
    await sleep(400, 900);
  }
  st.listen = 1;
  if (ok) pushLog(st, log, nick, `听歌上报 ${ok} 次`);
}

async function prepWelfare(user, st, nick, budget, log) {
  if (st.welfare) return;
  if (budget.left < 2) return;
  const notes = [];
  let complete = true;

  // 1) 分享任务上报（无 body，首抽给 VIP 时长）
  budget.take();
  {
    const r = await youthInviteTaskReport(user);
    if (respOk(r)) notes.push('分享任务上报');
  }
  await sleep(400, 900);

  // 2) 新人免费 VIP（按期领，已领自动跳过）
  if (budget.left < 1) {
    complete = false;
  } else {
    budget.take();
    const r = await youthAccountStat(user);
    if (respOk(r)) {
      const list = Array.isArray(r?.data?.signin_list) ? r.data.signin_list : [];
      for (const s of list) {
        if (Number(s?.receive_status || 0) !== 0 || !s?.period_id) continue;
        if (budget.left < 1) {
          complete = false;
          break;
        }
        budget.take();
        const rr = await youthReceiveNewUserVip(user, s.period_id);
        if (respOk(rr)) notes.push(`新人VIP(period=${s.period_id})`);
        await sleep(400, 800);
      }
    }
  }

  // 3) 排行榜奖励（上榜才有资格，20003 忽略）
  if (budget.left >= 1) {
    budget.take();
    const r = await youthRankAward(user);
    if (respOk(r)) notes.push('排行榜奖励');
  } else {
    complete = false;
  }

  if (complete) st.welfare = 1;
  pushLog(st, log, nick, notes.length ? `福利中心：${notes.join('、')}` : '福利中心：暂无可领');
}

async function prepInfos(user, st, nick, budget, log, cfg) {
  if (Array.isArray(st.tasks)) return;
  if (budget.left < 1) return;
  budget.take();
  const r = await youthSystemInfos(user);
  const parsed = parseYouthSystemInfos(r, {
    caps: cfg.caps,
    skip: SKIP_TASKS,
    showOverride: SHOW_OVERRIDE,
  });
  if (!parsed.ok) {
    pushLog(st, log, nick, `任务清单查询失败：${parsed.error}`);
    return;
  }
  st.tasks = parsed.tasks;
  st.infosTs = parsed.ts || 0;
  const brief = parsed.tasks
    .map((t) => `${t.tid}×${t.maxRounds}`)
    .join(' ')
    .slice(0, 120);
  pushLog(st, log, nick, `任务清单 ${parsed.tasks.length} 项：${brief || '无'}`);
}

/* ─────────────── 任务收割（含翻倍链，可跨调用续跑）─────────────── */

async function harvestAccount(user, st, nick, budget, log, cfg) {
  if (!Array.isArray(st.tasks)) return;
  let firstReq = true;

  while (budget.left >= 1) {
    // 1) 翻倍链续跑（上一轮预算用尽时挂起的）
    if (st.pending) {
      const p = st.pending;
      if (!firstReq) await sleep(...cfg.doubleGap);
      if (budget.left < 1) break;
      budget.take();
      firstReq = false;
      const r = await youthTaskSubmit(user, p.tid, p.show, {
        double_code: p.dc,
        double_award_type: DOUBLE_AWARD_TYPE,
        use_uni_award: 1,
      });
      const ps = parseYouthSubmit(r);
      if (!ps.ok || ps.coins <= 0) {
        if (!ps.ok) pushLog(st, log, nick, `[${p.tid}] 翻倍停止：${errText(ps)}`);
        st.pending = null;
      } else {
        st.coins += ps.coins;
        p.round = Number(p.round || 0) + 1;
        p.dc = ps.doubleCode;
        if (p.round === 1) {
          pushLog(st, log, nick, `[${p.tid}] 翻倍 +${ps.coins}（今日 ${st.coins}/${cfg.target}）`);
        }
        if (!ps.doubleCode || p.round >= cfg.doubleMax) st.pending = null;
      }
      continue;
    }

    // 2) 达标即停（翻倍链已收尾）
    if (st.coins >= cfg.target) break;

    // 3) 下一个可做任务
    const task = st.tasks.find((t) => !t.dead && t.done < t.maxRounds);
    if (!task) break;

    if (!firstReq) await sleep(...cfg.baseGap);
    if (budget.left < 1) break;
    budget.take();
    firstReq = false;

    const r = await youthTaskSubmit(user, task.tid, task.show);
    const ps = parseYouthSubmit(r);
    if (!ps.ok || ps.coins <= 0) {
      task.dead = 1;
      pushLog(
        st,
        log,
        nick,
        `[${task.tid}]${task.name || ''} 停止：${errText(ps)}`
      );
      continue;
    }
    task.done += 1;
    st.coins += ps.coins;
    pushLog(
      st,
      log,
      nick,
      `[${task.tid}]${task.name || ''} #${task.done}/${task.maxRounds} +${ps.coins}（今日 ${st.coins}/${cfg.target}）`
    );
    if (ps.doubleCode && cfg.doubleMax > 0) {
      st.pending = { tid: task.tid, show: task.show, dc: ps.doubleCode, round: 0 };
    }
  }
}

/* ─────────────── 宝箱 1105（每 10 分钟 cron 冷却领取）─────────────── */

async function chestAccount(user, st, nick, budget, log, cfg) {
  if (st.coins >= cfg.target) return;
  const ch = st.chest;
  if (ch.dead || ch.done) return;
  const capLimit = Number(cfg.caps[1105] ?? 8);
  if (ch.count >= capLimit) {
    ch.done = 1;
    return;
  }
  // 冷却未到：直接用本地记录跳过，省一次请求
  if (ch.next && Date.now() < ch.next) return;
  if (budget.left < 2) return;

  budget.take();
  const info = parseYouthTaskInfo(await youthTaskInfo(user, 1105));
  if (!info.ok) {
    ch.fails = Number(ch.fails || 0) + 1;
    pushLog(st, log, nick, `宝箱查询失败：${info.error}`);
    // 「任务状态已更新」= 今天 1105 已被领完（例如音乐侧先领了），直接收工
    if (ch.fails >= 2 || /状态已更新/.test(String(info.error || ''))) ch.dead = 1;
    else ch.next = Date.now() + 10 * 60 * 1000;
    return;
  }
  if (info.cap && info.done >= info.cap) {
    ch.done = 1;
    return;
  }
  const nowSrv = info.serverTime || Math.floor(Date.now() / 1000);
  const wait = info.next ? info.next - nowSrv : 0;
  if (wait > 0) {
    ch.next = Date.now() + wait * 1000;
    return;
  }
  ch.next = 0;

  budget.take();
  const show = Number(info.coins || 200);
  const r = await youthTaskSubmit(user, 1105, show);
  const ps = parseYouthSubmit(r);
  if (!ps.ok || ps.coins <= 0) {
    ch.fails = Number(ch.fails || 0) + 1;
    pushLog(st, log, nick, `[1105]宝箱领取失败：${errText(ps)}`);
    if (ch.fails >= 3) ch.dead = 1;
    else ch.next = Date.now() + 5 * 60 * 1000;
    return;
  }
  ch.count += 1;
  st.coins += ps.coins;
  pushLog(
    st,
    log,
    nick,
    `[1105]宝箱 #${ch.count}/${capLimit} +${ps.coins}（今日 ${st.coins}/${cfg.target}）`
  );

  // 宝箱也吃翻倍链：尽量当轮打完，预算不够就把 double_code 挂起给下一轮续跑
  let dc = ps.doubleCode;
  let round = 0;
  while (dc && round < cfg.doubleMax) {
    if (budget.left < 1) break;
    await sleep(...cfg.doubleGap);
    budget.take();
    const r2 = await youthTaskSubmit(user, 1105, show, {
      double_code: dc,
      double_award_type: DOUBLE_AWARD_TYPE,
      use_uni_award: 1,
    });
    const ps2 = parseYouthSubmit(r2);
    if (!ps2.ok || ps2.coins <= 0) {
      dc = '';
      break;
    }
    st.coins += ps2.coins;
    round += 1;
    dc = ps2.doubleCode;
    if (round === 1) {
      pushLog(st, log, nick, `[1105]翻倍 +${ps2.coins}（今日 ${st.coins}/${cfg.target}）`);
    }
  }
  if (dc && round < cfg.doubleMax) {
    st.pending = { tid: 1105, show, dc, round, chest: 1 };
  }
}

/* ─────────────── 对外：跑一轮 ─────────────── */

/**
 * @param {Array} users 概念版账号列表
 * @param {(msg:string)=>void} log
 * @param {{state:object, date?:string, mode?:'main'|'tick', budget?:object, target?:string}} opts
 */
export async function runYouthTasks(users, log = () => {}, opts = {}) {
  const cfg = resolveYouthCfg(opts.target);
  const date = opts.date || beijingDate();
  const state = ensureYouthDay(opts.state, date);
  const mode = opts.mode === 'tick' ? 'tick' : 'main';
  const sharedBudget = opts.budget || makeBudget(mode === 'tick' ? 28 : 40);
  const summary = { date, mode, target: cfg.target, label: cfg.label, coins: 0, chest: 0, accounts: [] };

  for (const [idx, user] of users.entries()) {
    const nick = nickOf(user);
    const st = userState(state, user.userid);
    const remainingUsers = users.length - idx;
    const budget = budgetSlice(sharedBudget, Math.max(1, Math.floor(sharedBudget.left / remainingUsers)));
    const before = st.coins;

    try {
      // 每日准备（幂等：做过的步骤不会再发请求）
      await prepSignon(user, st, nick, budget, log);
      await prepListen(user, st, nick, budget, log);
      await prepWelfare(user, st, nick, budget, log);
      if (st.coins < cfg.target) await prepInfos(user, st, nick, budget, log, cfg);
      // 任务收割（含翻倍链）
      if (st.coins < cfg.target || st.pending) {
        await harvestAccount(user, st, nick, budget, log, cfg);
      }
      // 宝箱 1105
      if (st.coins < cfg.target) {
        await chestAccount(user, st, nick, budget, log, cfg);
      }
    } catch (e) {
      pushLog(st, log, nick, `本轮异常：${e?.message || e}`);
    }

    if (budget.used > 0) st.updatedAt = Date.now();
    summary.coins += Math.max(0, st.coins - before);
    summary.chest += Number(st.chest?.count || 0);
    summary.accounts.push({
      nickname: nick,
      userid: String(user.userid),
      coins: Number(st.coins || 0),
      gained: Math.max(0, st.coins - before),
      target: cfg.target,
      chest: Number(st.chest?.count || 0),
      reached: st.coins >= cfg.target,
      budgetUsed: budget.used,
    });
  }

  return summary;
}

/** 给状态页/日报用的只读摘要 */
export function youthSummary(state, users = []) {
  const nameOf = new Map();
  for (const u of users) nameOf.set(String(u.userid), nickOf(u));
  const out = [];
  for (const [uid, u] of Object.entries(state?.users || {})) {
    out.push({
      nickname: nameOf.get(uid) || maskIdentifier(uid),
      coins: Number(u.coins || 0),
      chest: Number(u.chest?.count || 0),
      signon: Boolean(u.signon),
      listen: Boolean(u.listen),
      welfare: Boolean(u.welfare),
      pending: u.pending ? Number(u.pending.tid) : 0,
      tasksDone: Array.isArray(u.tasks) ? u.tasks.reduce((s, t) => s + Number(t.done || 0), 0) : 0,
      tasksTotal: Array.isArray(u.tasks) ? u.tasks.reduce((s, t) => s + Number(t.maxRounds || 0), 0) : 0,
      logs: (u.logs || []).slice(-4),
    });
  }
  return out;
}
