// 金币任务编排
//
// 每日目标：把可自动化的金币任务刷满（约 2 万币），再用金币兑换 2 天豪华 VIP，
// 剩余金币留在账户里攒着。
//
// 免费版 Workers 限制：每次调用最多 50 个子请求，所以拆成三段执行：
//   01:20（CRON_SVIP）  豪华 VIP 5 档任务 + 金币批次 A（签到 / 看视频 / 新人）
//   02:40（CRON_COIN）  金币批次 B（应用推广 / 抽奖 / 浏览类）+ 兑换
//   每 10 分钟（CRON_CHEST）宝箱 1105 + 餐补 1108，到点才领
//
// 所有进度写进 KV（coin_state / coin_state_std），当天已领过的任务不再重复请求，
// 既省子请求又避免无谓的风控。
import { beijingDate } from './checkin.js';
import { deriveDevice } from './kugou/svip.js';
import {
  coinSubmit,
  coinSignon,
  coinLotteryExchange,
  coinTaskInfo,
  coinUserInfo,
  coinGiftDetail,
  coinExcharge,
  parseCoinSubmit,
  parseCoinSignon,
  parseCoinAccount,
  parseCoinTaskInfo,
  parseCoinGift,
  parseCoinExchange,
} from './kugou/coin.js';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sleep = (min, max) => delay(min + Math.random() * Math.max(0, max - min));

/* ─────────────── 任务表（写死，避免每次拉几百 KB 的 /system/infos） ─────────────── */

// 任务 id → 展示名
export const COIN_TASK_NAMES = {
  6: '分享歌曲',
  9: '看视频领奖励',
  21: '浏览歌单',
  23: '浏览歌曲',
  28: '浏览任务',
  29: '浏览任务',
  31: '浏览任务',
  35: '浏览任务',
  36: '浏览任务',
  37: '浏览任务',
  45: '应用推广奖励',
  1105: '宝箱领金币',
  1107: '抽奖活动',
  1108: '吃饭补贴',
  1109: '新人专属任务',
  1139: '金币中心奖励',
  1160: '天天看广告',
  1175: '会员每日领大额金币',
  1192: '浏览任务',
  1198: '浏览任务',
  2176: '浏览任务',
  2192: '浏览任务',
  2193: '浏览任务',
  2238: '免费领1天豪华VIP',
};

// 批次 A（北京 01:20，紧跟豪华 VIP 任务之后）
const BATCH_A = [
  { id: 9, max: 24, gap: [1500, 3000] }, // 单次 100~999，日上限 24 次
  { id: 1109, max: 5, gap: [1200, 2500] }, // 新人一次性，400/次
];

// 批次 B（北京 02:40）
// 注意预算：本批无其它流程占用，46 - 8（兑换预留）= 38 个提交，
// 所以 45/1107 各收一点，保证末尾 13 个浏览任务都能跑到。
const BATCH_B = [
  { id: 45, max: 10, gap: [1500, 3000] }, // 100,100,50,50,30... 递减
  { id: 1107, max: 5, gap: [1500, 2800], lottery: true }, // 先换抽奖次数再抽
  { id: 1139, max: 2, gap: [1500, 2500] },
  { id: 1175, max: 1, gap: [1500, 2500] }, // 需 VIP，2000/天
  { id: 1160, max: 1, gap: [1200, 2200] },
  { id: 6, max: 1 },
  { id: 21, max: 1 },
  { id: 23, max: 1 },
  { id: 28, max: 1 },
  { id: 29, max: 1 },
  { id: 31, max: 1 },
  { id: 35, max: 1 },
  { id: 36, max: 1 },
  { id: 37, max: 1 },
  { id: 1192, max: 1 },
  { id: 1198, max: 1 },
  { id: 2176, max: 1 },
  { id: 2192, max: 1 },
  { id: 2193, max: 1 },
];

// 餐补（1108）不按本地小时数过滤：服务端 state=0 就是当前可领，2 是未到时段，
// 直接信服务端，避免时区/时段边界判断出错（每 10 分钟一轮，代价仅 1 个子请求）。

// 兑换阶梯：按「每天成本」从低到高，够 2 天就停
export const EXCHANGE_LADDER = [
  { id: 3518, coins: 5000, days: 1, name: '1天豪华VIP（周限1次）' },
  { id: 3422, coins: 10000, days: 1, name: '活动1天豪华VIP（日限1次）' },
  { id: 3458, coins: 10000, days: 1, name: '1天豪华VIP_免模' },
  { id: 3408, coins: 10000, days: 1, name: '1天豪华VIP（补签）' },
];

/* ─────────────── 工具 ─────────────── */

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

function displayName(user) {
  return user.nickname ? maskDisplayName(user.nickname) : maskIdentifier(user.userid);
}

/** 北京时间的小时（0-23） */
export function beijingHour() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCHours();
}

/** 子请求预算：免费版每次调用 50 个，留 4 个余量 */
export function makeBudget(max = 46) {
  return {
    max,
    used: 0,
    get left() {
      return Math.max(0, this.max - this.used);
    },
    take(n = 1) {
      if (this.used + n > this.max) return false;
      this.used += n;
      return true;
    },
  };
}

/**
 * 从共享预算里切一块给单个账号。
 * 多账号时如果不切，第一个号会把 46 个子请求吃光，后面的号只能干瞪眼。
 */
export function budgetSlice(parent, size) {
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

/* ─────────────── 当日进度（KV 里的一份 JSON） ─────────────── */

export function newCoinState(date = beijingDate()) {
  return { date, users: {} };
}

/** 跨天自动重置 */
export function ensureCoinDay(state, date = beijingDate()) {
  if (!state || state.date !== date) return newCoinState(date);
  if (!state.users) state.users = {};
  return state;
}

function userState(state, userid) {
  const key = String(userid);
  if (!state.users[key]) {
    state.users[key] = {
      signon: 0,
      counts: {},
      dead: {},
      chest: 0,
      meals: [],
      exchange: { days: 0, orders: [] },
    };
  }
  const st = state.users[key];
  if (!st.counts) st.counts = {};
  if (!st.dead) st.dead = {};
  if (!st.meals) st.meals = [];
  if (!st.exchange) st.exchange = { days: 0, orders: [] };
  if (!st.exchange.used) st.exchange.used = {};
  if (!st.exchange.orders) st.exchange.orders = [];
  return st;
}

/* ─────────────── 刷币 ─────────────── */

/**
 * 按批次刷金币
 * @param {Array} users
 * @param {(msg: string) => void} log
 * @param {{batch?: 'a'|'b', state: object, date?: string, budget?: object}} opts
 */
// 这些错误码代表「今天到此为止」，标记后不再请求；其它错误只停本轮，下一轮重试
const TERMINAL_CODES = new Set([50003, 50028, 50048, 50053, 50054, 11005]);

export async function runCoinFarm(users, log = () => {}, opts = {}) {
  const date = opts.date || beijingDate();
  const state = ensureCoinDay(opts.state, date);
  const sharedBudget = opts.budget || makeBudget(46);
  const reserve = Number(opts.reserve || 0); // 给后面的兑换留子请求
  const batch = opts.batch === 'b' ? 'b' : 'a';
  const plan = batch === 'a' ? BATCH_A : BATCH_B;
  const summary = { date, batch, coins: 0, accounts: [], skipped: 0 };

  for (const [idx, user] of users.entries()) {
    const nick = displayName(user);
    const device = deriveDevice(user);
    const st = userState(state, user.userid);
    let coins = 0;

    // 多账号：把剩余预算按「还没跑的账号数」均分，避免第一个号吃光。
    // reserve 只在切分时扣一次，切完的额度里不再额外保留。
    const remainingUsers = users.length - idx;
    const avail = Math.max(0, sharedBudget.left - reserve);
    const budget = budgetSlice(sharedBudget, Math.max(1, Math.floor(avail / remainingUsers)));
    if (users.length > 1) {
      log(`[金币] ${nick} 本轮预算 ${budget.max} 个子请求（${remainingUsers} 个号均分剩余 ${avail}）`);
    }

    try {
      // 金币签到（每天一次，连续 7 天递增）
      if (batch === 'a' && !st.signon) {
        if (budget.left < 1) {
          log('[金币] 子请求预算不足，跳过签到');
        } else {
          budget.take();
          const r = parseCoinSignon(await coinSignon(user, device, date.replace(/-/g, '')));
          if (r.ok && r.coins > 0) {
            st.signon = r.coins;
            coins += r.coins;
            log(`[金币] ${nick} 签到 +${r.coins}`);
          } else {
            // 失败不写 -1，下一轮可重试
            log(`[金币] ${nick} 签到未成功：${r.error || `errcode ${r.errcode}`}`);
          }
          await sleep(800, 1600);
        }
      }

      for (const task of plan) {
        const name = COIN_TASK_NAMES[task.id] || `任务${task.id}`;
        if (st.dead[task.id]) continue;
        const limit = task.max || 1;
        let got = Number(st.counts[task.id] || 0);
        if (got >= limit) continue;

        try {
          while (got < limit) {
            const need = task.lottery ? 2 : 1;
            if (budget.left < need) {
              log(`[金币] ${nick} 本号预算用尽（已用 ${budget.used}/${budget.max}），提前收工`);
              break;
            }
            // 抽奖类：先看广告换 1 次机会
            if (task.lottery) {
              budget.take();
              const ex = await coinLotteryExchange(user, device);
              if (!ex || Number(ex.status) !== 1) {
                log(`[金币] ${nick} ${name} 换抽奖次数失败，跳过`);
                break;
              }
            }
            await sleep(...(task.gap || [1200, 2400]));
            budget.take();
            const r = parseCoinSubmit(await coinSubmit(user, device, task.id));
            if (r.ok && r.coins > 0) {
              got += 1;
              st.counts[task.id] = got;
              coins += r.coins;
              log(`[金币] ${nick} ${name} +${r.coins}（${got}/${limit}）`);
            } else {
              if (TERMINAL_CODES.has(r.errcode)) st.dead[task.id] = 1;
              log(`[金币] ${nick} ${name} 停止：${r.error || `errcode ${r.errcode}`}`);
              break;
            }
          }
        } catch (e) {
          log(`[金币] ${nick} ${name} 异常：${e?.message || e}`);
          break;
        }
        if (budget.left < 1) break;
      }
    } catch (e) {
      log(`[金币] ${nick} 本轮异常：${e?.message || e}`);
    }

    summary.accounts.push({ nickname: nick, coins });
    st.coins = Number(st.coins || 0) + coins;
    summary.coins += coins;
  }

  return summary;
}

/* ─────────────── 宝箱 + 餐补（每 10 分钟） ─────────────── */

export async function runChest(users, log = () => {}, opts = {}) {
  const date = opts.date || beijingDate();
  const state = ensureCoinDay(opts.state, date);
  const budget = opts.budget || makeBudget(12);
  const now = Math.floor(Date.now() / 1000);
  const summary = { date, chest: 0, meals: 0, chestEvents: [] };

  for (const user of users) {
    const nick = displayName(user);
    const device = deriveDevice(user);
    const st = userState(state, user.userid);

    try {
      // 1105 宝箱：5~10 分钟一次，日上限 50
      if (budget.left >= 2) {
        budget.take();
        const info = parseCoinTaskInfo(await coinTaskInfo(user, device, 1105));
        const s = info.state || {};
        const next = Number(s.next_award_time || 0);
        const done = Number(s.done_count || 0);
        const max = Number(s.max_done_count || 50);
        if (info.ok && done < max && (!next || now + 20 >= next)) {
          budget.take();
          const r = parseCoinSubmit(await coinSubmit(user, device, 1105));
          if (r.ok && r.coins > 0) {
            st.chest = Number(st.chest || 0) + 1;
            st.coins = Number(st.coins || 0) + r.coins;
            summary.chest += r.coins;
            summary.chestEvents.push({ nick, coins: Number(r.coins) });
            log(`[宝箱] ${nick} +${r.coins}（今日第 ${st.chest} 次）`);
          } else if (r.errcode !== 50028) {
            // 50028 = 未到时间，下一轮再来
            log(`[宝箱] ${nick} 领取失败：${r.error || `errcode ${r.errcode}`}`);
          }
        }
      }

      // 1108 餐补：4 个时段各 100 币，服务端 state=0 即可领
      if (budget.left >= 2) {
        budget.take();
        const info = parseCoinTaskInfo(await coinTaskInfo(user, device, 1108));
        const meals = Array.isArray(info.state?.meals) ? info.state.meals : [];
        const target = meals.find(
          (m) => Number(m.state) === 0 && !st.meals.includes(Number(m.id))
        );
        if (target && budget.left >= 1) {
          budget.take();
          const r = parseCoinSubmit(await coinSubmit(user, device, 1108, { mealId: target.id }));
          if (r.ok && r.coins > 0) {
            st.meals.push(Number(target.id));
            st.coins = Number(st.coins || 0) + r.coins;
            summary.meals += r.coins;
            log(`[餐补] ${nick} ${target.name || target.id} +${r.coins}`);
          } else {
            log(`[餐补] ${nick} ${target.name || target.id} 未领取：${r.error || `errcode ${r.errcode}`}`);
          }
        }
      }
    } catch (e) {
      log(`[宝箱/餐补] ${nick} 异常：${e?.message || e}`);
    }
  }

  return summary;
}

/* ─────────────── 兑换豪华 VIP ─────────────── */

/**
 * 兑换到 targetDays 天为止（默认 2 天）
 * @param {{svipDays?: Record<string, number>}} opts svipDays: 本轮豪华 VIP 流程已经兑换的天数
 */
export async function runExchange(users, log = () => {}, opts = {}) {
  const date = opts.date || beijingDate();
  const state = ensureCoinDay(opts.state, date);
  const budget = opts.budget || makeBudget(10);
  const target = Number(opts.targetDays ?? 2);
  const svipDays = opts.svipDays || {};
  const summary = { date, target, days: 0, coinsSpent: 0, orders: [], accounts: [] };

  for (const user of users) {
    const nick = displayName(user);
    const device = deriveDevice(user);
    const st = userState(state, user.userid);

    // 把豪华 VIP 流程今天已经兑换的天数记进状态（只记一次）
    const svipToday = Number(svipDays[String(user.userid)] || 0);
    if (svipToday > 0 && Number(st.exchange.days || 0) < svipToday) {
      st.exchange.days = svipToday;
    }

    let days = Number(st.exchange.days || 0);
    if (days >= target) {
      summary.accounts.push({ nickname: nick, days, balance: st.balance ?? null });
      continue;
    }
    if (budget.left < 2) break;

    try {
      budget.take();
      const acc = parseCoinAccount(await coinUserInfo(user, device));
      let balance = acc.balance;
      if (!acc.ok) {
        log(`[兑换] ${nick} 余额查询失败，跳过`);
        continue;
      }

      const tried = new Set(Object.keys(st.exchange.used || {}).map(Number));
      while (days < target) {
        if (budget.left < 2) break;
        let pick = null;

        // 从便宜到贵找一个「当前可兑 + 余额够」的礼品
        for (const gift of EXCHANGE_LADDER) {
          if (tried.has(gift.id)) continue;
          if (gift.days > target - days) continue;
          if (balance < gift.coins) continue;
          if (budget.left < 2) break;
          budget.take();
          const d = parseCoinGift(await coinGiftDetail(user, device, gift.id));
          tried.add(gift.id);
          if (d.ok && d.canExchange) {
            pick = { ...gift, coins: d.coins || gift.coins };
            break;
          }
        }

        if (!pick) break;

        budget.take();
        const ex = parseCoinExchange(
          await coinExcharge(user, device, { giftId: pick.id, coins: pick.coins })
        );
        if (ex.ok) {
          days += pick.days;
          balance -= pick.coins;
          st.exchange.days = days;
          st.exchange.used[pick.id] = 1;
          if (ex.orderNo) st.exchange.orders.push(ex.orderNo);
          summary.days += pick.days;
          summary.coinsSpent += pick.coins;
          if (ex.orderNo) summary.orders.push(ex.orderNo);
          log(
            `[兑换] ${nick} ${pick.name} 成功 -${pick.coins} 币` +
              `${ex.orderNo ? `，订单 ${ex.orderNo}` : ''}（今日累计 ${days}/${target} 天）`
          );
        } else {
          log(`[兑换] ${nick} ${pick.name} 失败：${ex.error || `errcode ${ex.errcode}`}`);
          if (ex.limited) st.exchange.used[pick.id] = 1;
          else break;
        }
        await sleep(1200, 2500);
      }

      st.balance = balance;
    } catch (e) {
      log(`[兑换] ${nick} 异常：${e?.message || e}`);
    }

    summary.accounts.push({ nickname: nick, days, balance: st.balance ?? null });
    st.days = days;
  }

  return summary;
}

/** 只读：金币余额 + 今日兑换进度（给 /api/coin/status 用） */
export async function coinQuery(user, state) {
  const device = deriveDevice(user);
  const acc = parseCoinAccount(await coinUserInfo(user, device));
  const st = state?.users?.[String(user.userid)] || {};
  return {
    nickname: displayName(user),
    ok: acc.ok,
    balance: acc.balance,
    total: acc.total,
    cash: acc.cash,
    todayCoins: Number(st.coins || 0),
    exchangeDays: Number(st.exchange?.days || 0),
    orders: st.exchange?.orders || [],
    // 每 10 分钟的宝箱 / 餐补任务留下的痕迹（日报用来展示，不必单独推送）
    chestTimes: Number(st.chest || 0),
    mealTimes: Array.isArray(st.meals) ? st.meals.length : 0,
  };
}
