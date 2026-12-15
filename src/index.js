// 酷狗自动领取 —— Cloudflare Workers 入口
//   概念版：/youth/* 概念 VIP（听歌 1 天 + 广告 8 次）
//   酷狗音乐：/mstc/musicsymbol/v1 豪华 VIP（5 档任务 + 5000 币兑换 1 天）
import { runCheckin, beijingDate } from './checkin.js';
import { runSvip, svipQuery } from './svip.js';
import { runCoinFarm, runChest, runExchange, ensureCoinDay, makeBudget, budgetSlice, coinQuery } from './coin.js';
import { runYouthTasks, ensureYouthDay } from './youth-task.js';
import {
  getUsers,
  upsertUser,
  removeUser,
  getState,
  saveState,
  clearState,
  getCoinState,
  saveCoinState,
  getYouthState,
  saveYouthState,
} from './store.js';
import { statusPage, loginPage } from './pages.js';
import { youthCoinQuery } from './kugou/youth-coin.js';
import { qrKey, qrCheck, userDetail } from './kugou/endpoints.js';
import { cryptoMd5, cryptoAesEncrypt, cryptoAesDecrypt, cryptoRSAEncrypt } from './kugou/crypto.js';

const QR_TTL = 120; // 二维码有效期（秒）

// 定时任务（免费版最多 5 条 cron，每次调用最多 50 个子请求）
const CRON_CONCEPT = '10 17 * * *'; // 北京 01:10 —— 概念 VIP
const CRON_SVIP = '20 17 * * *'; // 北京 01:20 —— 豪华 VIP 5 档（taskid 2238）+ 音乐侧金币批次 A + 兑换
const CRON_COIN = '40 18 * * *'; // 北京 02:40 —— 音乐侧金币批次 B + 兑换
const CRON_YOUTH_TICK = '*/10 * * * *'; // 每 10 分钟 —— 概念版金币续跑（翻倍链/剩余任务/宝箱 1105）+ 音乐侧宝箱 1105 / 餐补 1108 / 白天补兑
const CRON_REPORT = '0 0 * * *'; // 北京 08:00 —— 签到日报推送（原 GitHub Actions notify.yml，fork 仓库 cron 不可靠，搬进 Worker）

// 音乐侧金币任务开关（金币批次 A/B、宝箱 1105 + 餐补 1108、自动兑换豪华 VIP）—— 已恢复。
// 概念版金币（可提现）由本 Worker 的 youth-task.js 接管（每 10 分钟续跑，北京 00:00 起）；
// 任务进度两边共享，所以顺序上让概念版先刷（00:00 起），音乐侧 01:20 / 02:40 再吃剩下的额度：
// 概念版刷够 1w 停手，剩余任务额度归音乐侧，两边金币各进各的钱包。
const MUSIC_COIN_FARM = true;

export default {
  /**
   * 定时任务 —— 按 cron 表达式分流
   */
  async scheduled(event, env, ctx) {
    const cron = event.cron;
    if (cron === CRON_SVIP) return ctx.waitUntil(runStdDaily(env));
    if (cron === CRON_COIN) return ctx.waitUntil(runCoinBatchB(env));
    if (cron === CRON_YOUTH_TICK) return ctx.waitUntil(runEvery10(env));
    if (cron === CRON_REPORT) return ctx.waitUntil(runDailyReport(env));
    return ctx.waitUntil(runScheduled(env, 'concept'));
  },

  /**
   * HTTP 路由
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const type = normalizeType(url.searchParams.get('type'));

    try {
      switch (path) {
        case '/':
          return html(await renderStatus(env));
        case '/login':
          return html(loginPage());
        case '/api/qr': {
          if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
          const denyQr = adminGuard(request, env);
          if (denyQr) return denyQr;
          return handleQrGen(env, type);
        }
        case '/api/qr/status':
          return handleQrStatus(request, env, type);
        case '/api/auth':
          return handleAuth(request, env);
        case '/api/test-notify': {
          // 自检：确认 WECOM_WEBHOOK 配好、推送通道可用（需管理密钥）
          if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
          const denyNotify = adminGuard(request, env);
          if (denyNotify) return denyNotify;
          const hhmm = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
          const sent = await notifyWecom(
            env,
            '🔔 通知自检',
            `Worker 推送通道正常\n\n北京时间 ${hhmm}`
          );
          return json({ ok: sent, configured: Boolean(String(env.WECOM_WEBHOOK || '').trim()) });
        }
        case '/api/report': {
          // 手动补推日报（需管理密钥）—— cron 没赶上的时候用；?dry=1 只返回正文不推送
          if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
          const denyReport = adminGuard(request, env);
          if (denyReport) return denyReport;
          const result = await runDailyReport(env, { dry: url.searchParams.get('dry') === '1' });
          return json(result);
        }
        case '/api/checkin': {
          if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
          const denyCheckin = adminGuard(request, env);
          if (denyCheckin) return denyCheckin;
          return handleManualCheckin(request, env, type);
        }
        case '/api/state':
          return json({ state: await getState(env.KG_KV, type) });
        case '/api/accounts': {
          if (request.method === 'GET') return handleAccountsList(env, type);
          if (request.method === 'DELETE') {
            const denyDel = adminGuard(request, env);
            if (denyDel) return denyDel;
            return handleAccountDelete(request, env, type);
          }
          return json({ ok: false, error: 'method not allowed' }, 405);
        }
        case '/api/svip/status':
          return handleSvipStatus(env);
        case '/api/coin/status':
          return handleCoinStatus(env);
        case '/api/youth/run': {
          // 手动跑一轮概念版金币任务（需管理密钥）；?mode=tick 只续跑一小轮
          if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
          const denyYouth = adminGuard(request, env);
          if (denyYouth) return denyYouth;
          const mode = url.searchParams.get('mode') === 'tick' ? 'tick' : 'main';
          return handleYouthRun(env, mode);
        }
        case '/probe':
          return json(runProbe());
        default:
          return new Response('Not Found', { status: 404 });
      }
    } catch (e) {
      console.error('unhandled error:', e);
      return json({ ok: false, error: String(e?.message || e) }, 500);
    }
  },
};

/* ─────────────── 定时任务 ─────────────── */

async function runScheduled(env, kind) {
  if (kind === 'std') return runStdDaily(env);

  const users = await getUsers(env.KG_KV, 'concept');
  if (users.length === 0) {
    console.log(`[${kind}] no accounts configured, skip`);
    return;
  }

  const logs = [];
  const push = (m) => {
    logs.push(m);
    console.log(m);
  };

  const report = await runCheckin(users, push);
  if (report.needRefresh) {
    await env.KG_KV.put('userinfo', JSON.stringify(report.refreshedUsers));
    push('token 已刷新并写回存储');
  }
  await saveState(env.KG_KV, {
    date: report.date,
    results: report.results,
    summary: report.summary,
    logs,
    finishedAt: Date.now(),
    trigger: 'cron',
  });
}

/* ─────────────── 豪华 VIP + 金币（酷狗音乐） ─────────────── */

function logger() {
  const logs = [];
  const push = (m) => {
    logs.push(m);
    console.log(m);
  };
  return { logs, push };
}

/** 01:20：豪华 VIP 5 档任务（含 3518 兑换）+ 金币批次 A + 首次兑换 */
async function runStdDaily(env) {
  const listKind = await resolveListKind(env, 'std');
  const users = await getUsers(env.KG_KV, listKind);
  if (users.length === 0) {
    console.log('[std] no accounts configured, skip');
    return;
  }

  const date = beijingDate();
  const { logs, push } = logger();
  const coinState = ensureCoinDay(await getCoinState(env.KG_KV, listKind), date);

  // 1) 豪华 VIP：5 档任务攒 5000 币，能兑 3518（每周 1 次）就兑 1 天
  const report = await runSvip(users, push);
  if (report.needRefresh) {
    await env.KG_KV.put(listKind === 'std' ? 'userinfo_std' : 'userinfo', JSON.stringify(report.refreshedUsers));
    push('token 已刷新并写回存储');
  }

  // 记录本轮真正兑换成功的天数（"已领取" 才算，61016 的"已领取过"不算今天）
  const svipDays = {};
  users.forEach((u, i) => {
    if (report.results[i]?.status === '已领取') svipDays[String(u.userid)] = 1;
  });

  // 2) 金币批次 A（签到 / 看视频 / 新人任务）+ 3) 首次兑换
  // MUSIC_COIN_FARM 关闭时整段跳过（金币任务让给手机面板的概念版脚本）
  let farm = { coins: 0, accounts: [] };
  let exchange = { days: 0, coinsSpent: 0, orders: [] };
  if (MUSIC_COIN_FARM) {
    // 预算共享：本函数里 svip 已用掉约 9 个/账号，金币和兑换共用剩下的
    const budget = makeBudget(Math.max(14, 46 - users.length * 9));
    farm = await runCoinFarm(users, push, {
      batch: 'a',
      state: coinState,
      date,
      budget,
      reserve: 8,
    });
    exchange = await runExchange(users, push, {
      state: coinState,
      date,
      targetDays: 2,
      svipDays,
      budget,
    });
  }

  await saveState(
    env.KG_KV,
    {
      date: report.date,
      results: report.results,
      summary: report.summary,
      coin: { coins: farm.coins, accounts: farm.accounts },
      exchange: { days: exchange.days, coinsSpent: exchange.coinsSpent, orders: exchange.orders },
      logs,
      finishedAt: Date.now(),
      trigger: 'cron',
      source: listKind,
    },
    'std'
  );
  if (MUSIC_COIN_FARM) {
    await saveCoinState(env.KG_KV, coinState, listKind);
    push(`[汇总] 金币批次A +${farm.coins}，兑换 ${exchange.days} 天（-${exchange.coinsSpent} 币）`);
  }
}

/** 02:40：金币批次 B + 再次尝试兑换（音乐侧，金币任务已恢复） */
async function runCoinBatchB(env, sharedBudget) {
  if (!MUSIC_COIN_FARM) return;
  const listKind = await resolveListKind(env, 'std');
  const users = await getUsers(env.KG_KV, listKind);
  if (users.length === 0) return;

  const date = beijingDate();
  const { push } = logger();
  const coinState = ensureCoinDay(await getCoinState(env.KG_KV, listKind), date);

  const budget = sharedBudget || makeBudget(46);
  const farm = await runCoinFarm(users, push, { batch: 'b', state: coinState, date, budget, reserve: 8 });
  const exchange = await runExchange(users, push, {
    state: coinState,
    date,
    targetDays: 2,
    budget,
  });

  await saveCoinState(env.KG_KV, coinState, listKind);
  push(`[汇总] 金币批次B +${farm.coins}，本轮兑换 ${exchange.days} 天（-${exchange.coinsSpent} 币）`);
}

/** 每 10 分钟：宝箱 1105 + 餐补 1108（+ 白天补兑）—— 音乐侧，可与概念版共用预算 */
async function runChestCron(env, sharedBudget) {
  if (!MUSIC_COIN_FARM) return;
  const listKind = await resolveListKind(env, 'std');
  const users = await getUsers(env.KG_KV, listKind);
  if (users.length === 0) return;

  const date = beijingDate();
  const { push } = logger();
  const coinState = ensureCoinDay(await getCoinState(env.KG_KV, listKind), date);

  const budget = sharedBudget || makeBudget(44);
  const chest = await runChest(users, push, { state: coinState, date, budget });

  // 白天余额够了就补兑，直到每天 2 天
  const hour = Number(new Date(Date.now() + 8 * 3600 * 1000).getUTCHours());
  if (hour >= 2 && budget.left >= 3) {
    await runExchange(users, push, {
      state: coinState,
      date,
      targetDays: 2,
      budget,
    });
  }

  await saveCoinState(env.KG_KV, coinState, listKind);
  if (chest.chest || chest.meals) push(`[汇总] 宝箱 +${chest.chest}，餐补 +${chest.meals}`);

  // 只推「高价值宝箱」，且一轮 cron 内合并成一条，避免每 10 分钟刷屏。
  // 阈值可用环境变量 CHEST_ALERT_MIN 调整（默认 800），设为 0 或不配 Webhook 即关闭。
  const threshold = Number(env.CHEST_ALERT_MIN ?? 800);
  const hits = (chest.chestEvents || []).filter((e) => e.coins >= threshold);
  if (threshold > 0 && hits.length) {
    const total = hits.reduce((sum, e) => sum + e.coins, 0);
    const lines = hits.map((e) => `- ${e.nick} 开出 **${e.coins}** 金币`).join('\n');
    const hhmm = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(11, 16);
    await notifyWecom(
      env,
      `🎁 高价值宝箱（≥${threshold}）`,
      `${lines}\n\n合计 **+${total}** 金币 · 北京时间 ${hhmm}`
    );
  }
}

/**
 * 每 10 分钟（CRON_YOUTH_TICK）总调度：
 *   1) 概念版金币（可提现，优先）：翻倍链续跑 / 剩余任务 / 宝箱 1105
 *   2) 音乐侧宝箱 1105 + 餐补 1108 + 白天补兑（用剩余预算）
 * 两块共用一份子请求预算（免费版单次 50 个上限），概念版最多占 26 个。
 */
async function runEvery10(env) {
  const shared = makeBudget(42);
  const yBudget = budgetSlice(shared, 26);
  await runYouthTick(env, yBudget);
  await runChestCron(env, shared);
}

/* ─────────────── 概念版金币任务（Worker 接管）─────────────── */

/**
 * 00:30（CRON_YOUTH_MAIN）：概念版金币主流程
 * 签到 / 听歌上报 / 福利中心 / 拉任务清单 / 开刷（含翻倍链）+ 宝箱
 */
async function runYouthMain(env) {
  const users = await getUsers(env.KG_KV, 'concept');
  if (users.length === 0) {
    console.log('[youth] no accounts configured, skip');
    return;
  }
  const date = beijingDate();
  const { push } = logger();
  const state = ensureYouthDay(await getYouthState(env.KG_KV), date);
  const summary = await runYouthTasks(users, push, {
    state,
    date,
    mode: 'main',
    target: env.YOUTH_TARGET,
    budget: makeBudget(40),
  });
  await saveYouthState(env.KG_KV, state);
  console.log(
    `[youth] main ${summary.date} 目标 ${summary.target}：` +
      summary.accounts.map((a) => `${a.nickname} +${a.coins}${a.reached ? '✓' : ''}`).join('，')
  );
  return summary;
}

/**
 * 每 10 分钟（CRON_YOUTH_TICK）：续跑概念版金币
 * 翻倍链续跑 / 剩余任务 / 宝箱 1105 冷却领取
 * @param {object} [sharedBudget] 与音乐侧宝箱共用的子请求预算
 */
async function runYouthTick(env, sharedBudget) {
  const users = await getUsers(env.KG_KV, 'concept');
  if (users.length === 0) return;
  const date = beijingDate();
  const { push } = logger();
  const state = ensureYouthDay(await getYouthState(env.KG_KV), date);
  const before = JSON.stringify(state);

  const summary = await runYouthTasks(users, push, {
    state,
    date,
    mode: 'tick',
    target: env.YOUTH_TARGET,
    budget: sharedBudget || makeBudget(28),
  });
  // 所有账号都已达标 / 宝箱已结束：本轮零请求，状态也没变 → 不必写 KV
  if (JSON.stringify(state) !== before) await saveYouthState(env.KG_KV, state);
  const active = summary.accounts.filter((a) => a.budgetUsed > 0);
  if (active.length) {
    console.log(
      `[youth] tick ${summary.date}：` +
        active.map((a) => `${a.nickname} +${a.gained}(${a.coins}/${a.target})`).join('，')
    );
  }
  return summary;
}

/** 手动触发（流式日志）：POST /api/youth/run?mode=main|tick */
async function handleYouthRun(env, mode) {
  const users = await getUsers(env.KG_KV, 'concept');
  if (users.length === 0) {
    return json({ ok: false, error: '未配置概念版账号，请先扫码登录' }, 400);
  }
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const write = (s) => writer.write(encoder.encode(s));

  const task = async () => {
    try {
      const date = beijingDate();
      const state = ensureYouthDay(await getYouthState(env.KG_KV), date);
      write(`概念版金币任务（${mode === 'tick' ? '续跑' : '主流程'}）${date}\n`);
      const summary = await runYouthTasks(users, (m) => write(`${m}\n`), {
        state,
        date,
        mode,
        target: env.YOUTH_TARGET,
        budget: makeBudget(mode === 'tick' ? 28 : 40),
      });
      await saveYouthState(env.KG_KV, state);
      write(
        `\n=== 完成：目标 ${summary.target}/号，` +
          summary.accounts.map((a) => `${a.nickname} 今日 ${a.coins}${a.reached ? '✓' : ''}`).join('，') +
          ' ===\n'
      );
    } catch (e) {
      write(`异常中止: ${e?.message || e}\n`);
    } finally {
      try {
        await writer.close();
      } catch {
        /* 已关闭 */
      }
    }
  };
  task(); // 不 await，立即返回流

  return new Response(readable, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/**
 * 豪华 VIP 的账号来源：
 *   1. 优先用「酷狗音乐」扫码的独立账号池
 *   2. 没有时回退到概念版账号池（同一个酷狗账号也能领，避免重复扫码）
 */
async function resolveListKind(env, kind) {
  if (kind !== 'std') return 'concept';
  const std = await getUsers(env.KG_KV, 'std');
  return std.length > 0 ? 'std' : 'concept';
}

/* ─────────────── 状态页 ─────────────── */

async function renderStatus(env) {
  const [conceptState, stdState, conceptAccounts, stdOwnAccounts, conceptCoinState, stdCoinState, coinRows] =
    await Promise.all([
      getState(env.KG_KV, 'concept'),
      getState(env.KG_KV, 'std'),
      buildAccounts(env, 'concept'),
      buildAccounts(env, 'std'),
      getCoinState(env.KG_KV, 'concept'),
      getCoinState(env.KG_KV, 'std'),
      collectCoinRows(env),
    ]);
  // 没有「酷狗音乐」专用账号时，实际执行会回退到概念版账号池，页面也按回退展示
  const stdFallback = stdOwnAccounts.length === 0 && conceptAccounts.length > 0;
  return statusPage({
    conceptState,
    stdState,
    conceptAccounts,
    stdAccounts: stdFallback ? conceptAccounts : stdOwnAccounts,
    stdFallback,
    coinRows,
    coinState: stdFallback ? conceptCoinState : stdCoinState,
  });
}

/* ─────────────── 扫码登录 ─────────────── */

async function handleQrGen(env, type) {
  try {
    const res = await qrKey();
    const key = res.body?.data?.qrcode;
    if (!key) {
      return json({ ok: false, error: `获取二维码失败: ${JSON.stringify(res.body)?.slice(0, 300)}` });
    }
    // 生成 SVG（服务端渲染，浏览器直接展示）
    const svg = await renderQrSvg(`https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${key}`);
    // 存 2 分钟，并记录二维码归属的账号池（防止两类扫码串号）
    await env.KG_KV.put(`qr:${key}`, JSON.stringify({ created: Date.now(), type }), {
      expirationTtl: QR_TTL,
    });
    return json({ ok: true, key, svg, type });
  } catch (e) {
    return json({ ok: false, error: String(e?.body?.msg || e?.message || e) });
  }
}

async function handleQrStatus(request, env, type) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key');
  if (!key) return json({ status: -1, error: 'missing key' });

  const rec = await env.KG_KV.get(`qr:${key}`);
  if (!rec) return json({ status: 0 }); // 过期或不存在

  try {
    const meta = JSON.parse(rec);
    if (meta?.type && meta.type !== type) {
      return json({ status: -1, error: '二维码类型不匹配，请重新生成' });
    }
  } catch {
    /* 旧数据忽略 */
  }

  try {
    const res = await qrCheck(key);
    const data = res.body?.data || {};
    const status = Number(data.status ?? 1);
    if (status === 4) {
      const userid = data.userid;
      const token = data.token;
      if (userid && token) {
        // 扫码响应里已带昵称（标准版登录），没有时再查一次详情
        let nickname = String(data.nickname || '').trim();
        if (!nickname) {
          try {
            const detail = await userDetail({ userid, token });
            nickname = detail?.body?.data?.nickname || '';
          } catch {
            /* 忽略 */
          }
        }
        await upsertUser(env.KG_KV, { userid, token, nickname }, type);
        await env.KG_KV.delete(`qr:${key}`); // 一次性
        return json({ status: 4, nickname, type });
      }
      return json({ status: -1, error: '登录成功但缺少 token' });
    }
    return json({ status });
  } catch (e) {
    return json({ status: -1, error: String(e?.body?.msg || e?.message || e) });
  }
}

/** 二维码 SVG 渲染（动态 import qrcode 包，见 qr-render.js） */
async function renderQrSvg(text) {
  const { toSvg } = await import('./qr-render.js');
  return toSvg(text);
}

/* ─────────────── 账号管理 ─────────────── */

/**
 * 账号的不透明标识：md5(userid) 前 8 位。
 * 页面只拿到它，真实 userid 与 token 永不出现在前端。
 */
function opaqueId(userid) {
  return cryptoMd5(`kg:${userid}`).slice(0, 8);
}

/** 账号列表（脱敏，绝不返回 token） */
async function buildAccounts(env, kind) {
  const users = await getUsers(env.KG_KV, kind);
  const state = await getState(env.KG_KV, kind);

  // 从最近一次执行结果里补状态，方便一眼看到各号情况
  const byNickname = new Map();
  for (const r of state?.results || []) {
    if (r.nickname) byNickname.set(r.nickname, r);
  }

  return users.map((u) => {
    const maskedNickname = u.nickname ? maskDisplayName(u.nickname) : '';
    const r = maskedNickname ? byNickname.get(maskedNickname) : null;
    return {
      id: opaqueId(u.userid),
      nickname: maskedNickname || maskIdentifier(u.userid),
      addedAt: u.addedAt || null,
      vipExpiry: r?.vipExpiry || '',
      lastStatus: r?.status || '',
      svipOrder: r?.orderNo || '',
      svipProgress: kind === 'std' && r ? `${r.done || 0}/${r.max || 5}` : '',
    };
  });
}

/** 账号列表 API */
async function handleAccountsList(env, type) {
  const accounts = await buildAccounts(env, type);
  return json({ ok: true, type, count: accounts.length, accounts });
}

/** 删除账号 */
async function handleAccountDelete(request, env, type) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: '请求体必须是 JSON' }, 400);
  }

  const id = String(body.id || '').trim();
  if (!id) return json({ ok: false, error: '缺少 id' }, 400);

  const users = await getUsers(env.KG_KV, type);
  // 用同样的哈希比对，前端无法反推真实 userid
  const target = users.find((u) => opaqueId(u.userid) === id);
  if (!target) return json({ ok: false, error: '账号不存在（可能已删除）' }, 404);

  await removeUser(env.KG_KV, target.userid, type);

  // 全删光时一并清掉历史状态，避免状态页残留已删账号的信息
  const remaining = (await getUsers(env.KG_KV, type)).length;
  if (remaining === 0) await clearState(env.KG_KV, type);

  console.log(`account deleted [${type}]: ${maskIdentifier(target.userid)}, remaining=${remaining}`);
  return json({ ok: true, type, remaining });
}

function maskDisplayName(name) {
  const s = String(name ?? '');
  if (s.length === 0) return '';
  if (s.length === 1) return `${s[0]}********`;
  if (s.length === 2) return `${s[0]}********${s[1]}`;
  return `${s.slice(0, 3)}***${s.slice(-2)}`;
}

function maskIdentifier(value) {
  const s = String(value ?? '');
  if (s.length === 0) return '';
  if (s.length <= 2) return '*'.repeat(s.length);
  if (s.length <= 6) return `${s[0]}***${s[s.length - 1]}`;
  return `${s.slice(0, 3)}***${s.slice(-2)}`;
}

/* ─────────────── 只读：豪华 VIP 状态 ─────────────── */

async function handleSvipStatus(env) {
  const listKind = await resolveListKind(env, 'std');
  const users = await getUsers(env.KG_KV, listKind);
  const results = [];

  for (const u of users) {
    const row = {
      nickname: u.nickname ? maskDisplayName(u.nickname) : maskIdentifier(u.userid),
      source: listKind,
      ok: false,
      eligible: false,
      done: 0,
      max: 5,
      unitCoins: 1000,
      exchangeStatus: 0,
      orderNo: '',
      needCoins: 0,
      canExchange: false,
      error: '',
    };
    try {
      const { info, detail, errcode, raw } = await svipQuery(u);
      row.ok = info.ok;
      row.eligible = info.eligible;
      row.done = info.done;
      row.max = info.max;
      row.unitCoins = info.unitCoins;
      row.exchangeStatus = info.exchangeStatus;
      row.orderNo = info.orderNo;
      row.error = info.ok ? '' : raw?.error || `errcode ${errcode}`;
      if (detail) {
        row.needCoins = detail.coins;
        row.canExchange = detail.canExchange;
      }
    } catch (e) {
      row.error = e?.body?.msg || e?.message || String(e);
    }
    results.push(row);
  }

  return json({ ok: true, source: listKind, count: results.length, results });
}

/* ─────────────── 只读：金币余额 / 今日进度 ─────────────── */

/** 账号并集：概念池 + 音乐池按 userid 合并，两个池的 token 各自保留 */
function mergeAccountPools(conceptUsers, stdUsers) {
  const map = new Map();
  for (const u of conceptUsers) {
    map.set(String(u.userid), {
      userid: String(u.userid),
      nickname: u.nickname || '',
      concept: u,
      std: null,
    });
  }
  for (const u of stdUsers) {
    const key = String(u.userid);
    const cur = map.get(key);
    if (cur) cur.std = u;
    else map.set(key, { userid: key, nickname: u.nickname || '', concept: null, std: u });
  }
  return [...map.values()];
}

/**
 * 金币面板数据：每个账号查两本账
 *   概念版钱包（/yutc/youth/v1/user/info，1 万 ≈ 1 元，可提现）
 *   音乐钱包  （/mstc/musicsymbol/v1/user/info，只能换豪华 VIP）
 * 两本账互不相通，所以必须分开显示，否则和手机 APP 对不上。
 */
async function collectCoinRows(env) {
  const [conceptUsers, stdUsers, conceptCoinState, stdCoinState, rawYouthState] = await Promise.all([
    getUsers(env.KG_KV, 'concept'),
    getUsers(env.KG_KV, 'std'),
    getCoinState(env.KG_KV, 'concept'),
    getCoinState(env.KG_KV, 'std'),
    getYouthState(env.KG_KV),
  ]);
  const listKind = await resolveListKind(env, 'std');
  const coinState = ensureCoinDay(
    listKind === 'std' ? stdCoinState : conceptCoinState,
    beijingDate()
  );
  // 概念版金币任务（Worker 接管后）的当日进度：独立 KV key，跨天先重置
  const youthState = ensureYouthDay(rawYouthState, beijingDate());
  const accounts = mergeAccountPools(conceptUsers, stdUsers);

  return Promise.all(
    accounts.map(async (a) => {
      const nick = a.nickname
        ? maskDisplayName(a.nickname)
        : maskIdentifier(a.userid);
      const st = coinState?.users?.[a.userid] || {};
      const ex = st.exchange || {};
      const yst = youthState?.users?.[a.userid] || {};

      let music = null;
      let concept = null;
      try {
        music = await coinQuery(a.std || a.concept, coinState);
      } catch (e) {
        music = { ok: false, balance: null, error: e?.body?.msg || e?.message || String(e) };
      }
      concept = await youthCoinQuery(a.concept || a.std);

      // 今日刷币进度：概念版任务（youth_coin_state）与音乐侧任务（coin_state）各记各的
      const youthCoins = Number(yst.coins || 0);
      const musicCoins = Number(st.coins || 0);
      const youthChest = Number(yst.chest?.count || 0);
      const musicChest = Number(st.chest || 0);
      const meals = Array.isArray(st.meals) ? st.meals.length : 0;

      return {
        nickname: nick,
        inStd: Boolean(a.std),
        inConcept: Boolean(a.concept),
        // 音乐钱包（能换豪华 VIP 的那本）
        musicBalance: music?.ok ? Number(music.balance || 0) : null,
        musicTotal: music?.ok ? Number(music.total || 0) : null,
        musicOk: Boolean(music?.ok),
        musicError: music?.ok ? '' : music?.error || '查询失败',
        // 概念版钱包（手机 APP 上看到的那本，Worker 概念版任务刷的就是它）
        conceptBalance: concept?.ok ? Number(concept.balance || 0) : null,
        conceptTotal: concept?.ok ? Number(concept.total || 0) : null,
        conceptOk: Boolean(concept?.ok),
        conceptError: concept?.ok ? '' : concept?.error || '查询失败',
        // 今日刷币 / 兑换进度
        coins: youthCoins,
        musicCoins,
        days: Number(ex.days || 0),
        chest: musicChest + youthChest,
        meals,
        order: (ex.orders || []).slice(-1)[0] || '',
        // 概念版任务细节（状态页/日报展示用）
        youthChestDone: Boolean(yst.chest?.done || yst.chest?.dead),
        youthSignon: Boolean(yst.signon),
        youthListen: Boolean(yst.listen),
        youthWelfare: Boolean(yst.welfare),
        youthLogs: Array.isArray(yst.logs) ? yst.logs.slice(-3) : [],
      };
    })
  );
}

async function handleCoinStatus(env) {
  const listKind = await resolveListKind(env, 'std');
  const rows = await collectCoinRows(env);
  return json({
    ok: true,
    source: listKind,
    date: beijingDate(),
    count: rows.length,
    results: rows.map((r) => ({
      nickname: r.nickname,
      ok: r.musicOk,
      // 兼容老字段：balance = 音乐钱包余额（脚本刷的那本）
      balance: r.musicBalance,
      total: r.musicTotal,
      conceptBalance: r.conceptBalance,
      conceptTotal: r.conceptTotal,
      conceptOk: r.conceptOk,
      inStd: r.inStd,
      inConcept: r.inConcept,
      todayCoins: r.coins,
      musicTodayCoins: r.musicCoins,
      exchangeDays: r.days,
      chestTimes: r.chest,
      mealTimes: r.meals,
      youth: {
        signon: r.youthSignon,
        listen: r.youthListen,
        welfare: r.youthWelfare,
        chestDone: r.youthChestDone,
        logs: r.youthLogs,
      },
      orders: r.order ? [r.order] : [],
      error: r.musicError || '',
      conceptError: r.conceptError || '',
    })),
  });
}

/* ─────────────── 手动执行（流式输出） ─────────────── */

async function handleManualCheckin(request, env, type) {
  const listKind = await resolveListKind(env, type);
  const users = await getUsers(env.KG_KV, listKind);
  if (users.length === 0) {
    return json({ ok: false, error: '未配置账号，请先扫码登录' }, 400);
  }

  // 流式返回日志，保持连接（HTTP 请求无墙钟限制）
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const write = (s) => writer.write(encoder.encode(s));

  const task = async () => {
    try {
      if (type === 'std') {
        const date = beijingDate();
        const coinState = ensureCoinDay(await getCoinState(env.KG_KV, listKind), date);
        const report = await runSvip(users, (m) => write(`${m}\n`));
        if (report.needRefresh) {
          await env.KG_KV.put(
            listKind === 'std' ? 'userinfo_std' : 'userinfo',
            JSON.stringify(report.refreshedUsers)
          );
          write('token 已刷新并写回存储\n');
        }

        const svipDays = {};
        users.forEach((u, i) => {
          if (report.results[i]?.status === '已领取') svipDays[String(u.userid)] = 1;
        });

        let farm = { coins: 0, accounts: [] };
        let exchange = { days: 0, coinsSpent: 0, orders: [] };
        if (MUSIC_COIN_FARM) {
          write('\n--- 金币批次 A ---\n');
          const manualBudget = makeBudget(Math.max(14, 46 - users.length * 9));
          farm = await runCoinFarm(users, (m) => write(`${m}\n`), {
            batch: 'a',
            state: coinState,
            date,
            budget: manualBudget,
            reserve: 8,
          });

          write('\n--- 兑换豪华 VIP ---\n');
          exchange = await runExchange(users, (m) => write(`${m}\n`), {
            state: coinState,
            date,
            targetDays: 2,
            svipDays,
            budget: manualBudget,
          });
        } else {
          write('\n（音乐金币任务已停用：跳过金币批次 A 与自动兑换；概念版金币由 00:30 主流程 + 每 10 分钟续跑的概念版任务刷）\n');
        }

        await saveState(
          env.KG_KV,
          {
            date: report.date,
            results: report.results,
            summary: report.summary,
            coin: { coins: farm.coins, accounts: farm.accounts },
            exchange: { days: exchange.days, coinsSpent: exchange.coinsSpent, orders: exchange.orders },
            logs: [],
            finishedAt: Date.now(),
            trigger: 'manual',
            source: listKind,
          },
          'std'
        );
        await saveCoinState(env.KG_KV, coinState, listKind);
        write(
          `\n=== 完成：VIP 已领取 ${report.summary.claimed} / 已领过 ${report.summary.success - report.summary.claimed} / 失败 ${report.summary.fail}` +
            `，金币 +${farm.coins}，兑换 ${exchange.days} 天 ===\n`
        );
        return;
      }

      const report = await runCheckin(users, (m) => write(`${m}\n`));
      if (report.needRefresh) {
        await env.KG_KV.put('userinfo', JSON.stringify(report.refreshedUsers));
        write('token 已刷新并写回存储\n');
      }
      await saveState(env.KG_KV, {
        date: report.date,
        results: report.results,
        summary: report.summary,
        logs: [],
        finishedAt: Date.now(),
        trigger: 'manual',
      });
      write(`\n=== 完成：成功 ${report.summary.success} / 失败 ${report.summary.fail} ===\n`);
    } catch (e) {
      write(`异常中止: ${e?.message || e}\n`);
    } finally {
      try {
        await writer.close();
      } catch {
        /* 已关闭 */
      }
    }
  };
  task(); // 不 await，立即返回流

  return new Response(readable, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/* ─────────────── crypto 探针 ─────────────── */

function runProbe() {
  const out = { ok: true, tests: {} };
  try {
    const h = cryptoMd5('1234567890');
    out.tests.md5 = h === 'e807f1fcf82d132f9bb018ca6738a19f' ? 'ok' : `fail: ${h}`;
    if (out.tests.md5 !== 'ok') out.ok = false;
  } catch (e) {
    out.tests.md5 = `error: ${e.message}`;
    out.ok = false;
  }
  try {
    const enc = cryptoAesEncrypt('hello kg', { key: 'c24f74ca2820225badc01946dba4fdf7', iv: 'adc01946dba4fdf7' });
    const dec = cryptoAesDecrypt(enc, 'c24f74ca2820225badc01946dba4fdf7', 'adc01946dba4fdf7');
    out.tests.aes = dec === 'hello kg' ? 'ok' : `fail: ${dec}`;
    if (out.tests.aes !== 'ok') out.ok = false;
  } catch (e) {
    out.tests.aes = `error: ${e.message}`;
    out.ok = false;
  }
  try {
    const pk = cryptoRSAEncrypt({ token: 'abc', clienttime: 1700000000 });
    out.tests.rsa = /^[0-9a-f]{256}$/.test(pk) ? 'ok' : `fail: len=${pk.length}`;
    if (out.tests.rsa !== 'ok') out.ok = false;
  } catch (e) {
    out.tests.rsa = `error: ${e.message}`;
    out.ok = false;
  }
  out.date = beijingDate();
  return out;
}

/* ─────────────── 工具 ─────────────── */

function normalizeType(raw) {
  const v = String(raw || '').toLowerCase();
  if (v === 'std' || v === 'svip' || v === 'music') return 'std';
  return 'concept';
}

function html(body) {
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/* ─────────────── 管理密钥门禁 ───────────────
 * 只保护「会改变状态」的接口（删账号 / 触发签到 / 生成登录码），
 * 只读接口（state、svip/status、coin/status）保持公开，日报工作流不受影响。
 * 未配置 env.ADMIN_KEY 时整个门禁关闭，行为与改动前一致。
 */
function adminKeyOf(env) {
  return String(env.ADMIN_KEY || '').trim();
}

/**
 * 取请求头里的密钥并还原成原文。
 * HTTP 头只允许 ASCII，中文密钥（如「暮秋」）在浏览器里必须先 encodeURIComponent，
 * 所以这里解一次百分号编码，让「暮秋」和「%E6%9A%AE%E7%A7%8B」两种写法都认。
 */
function headerKey(request) {
  const raw = String(request.headers.get('x-admin-key') || '').trim();
  if (!raw || !raw.includes('%')) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function adminGuard(request, env) {
  const need = adminKeyOf(env);
  if (!need) return null;                       // 未配置 → 不启用
  if (headerKey(request) === need) return null; // 密钥正确 → 放行
  return json({ ok: false, error: '需要管理密钥（ADMIN_KEY），请在页面提示框中输入' }, 401);
}

function handleAuth(request, env) {
  const need = adminKeyOf(env);
  if (!need) return json({ required: false, ok: true });
  return json({ required: true, ok: headerKey(request) === need });
}

/* ─────────────── 企业微信推送 ───────────────
 * Worker 本身没有通知能力，这里只做最薄的一层：拿到 env.WECOM_WEBHOOK 就 POST 一条
 * markdown。没配就静默跳过。放在任务最后调用，推送失败不影响签到结果。
 */
async function notifyWecom(env, title, content) {
  const url = String(env.WECOM_WEBHOOK || '').trim();
  if (!url) return false;
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { content: `### ${title}\n${content}`.slice(0, 4000) },
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (data.errcode !== 0) console.error('wecom notify rejected:', data);
    return data.errcode === 0;
  } catch (e) {
    console.error('wecom notify failed:', e?.message || e);
    return false;
  }
}

/**
 * 签到日报 —— 原 GitHub Actions notify.yml 负责，但 fork 仓库的 schedule 从未触发，
 * 搬进 Worker 用自己的 cron 推。数据读 KV 快照（零外部网络，稳健），
 * 余额做 best-effort 实时查询，失败也不影响其余内容推送。
 *
 * 口径约定（避免「推送值与实际数据对不上」）：
 *   - 每个板块都标注数据日期（快照日期 / 实时），不再用今天日期盖住昨天的快照；
 *   - 概念版、豪华 VIP 逐账号列出，不再只取第一个账号；
 *   - 金币状态先过 ensureCoinDay，跨天不会把昨天的进度当成今天；
 *   - 兑换天数按账号求和（原来取 max 会少算）。
 * opts.dry=true 时只生成正文不推送（供 /api/report?dry=1 自检）。
 */
async function runDailyReport(env, opts = {}) {
  const dry = Boolean(opts.dry);
  const today = beijingDate();
  const lines = [];
  lines.push(`**日期**：${today}`);

  // 概念版 VIP：cron 01:10 写回的状态快照
  try {
    const st = await getState(env.KG_KV, 'concept');
    if (st?.summary) {
      const s = st.summary;
      const ok = (s.total || 0) > 0 && (s.fail || 0) === 0;
      lines.push(
        `**概念版 VIP**：${ok ? '✅' : '⚠️'} ${s.success || 0} 成功 / ${s.fail || 0} 失败`
      );
      for (const r of st.results || []) {
        // 成功且领取完整的账号只留到期时间；有异常时才展开听歌/广告/错误，避免与标题的「X 成功 / Y 失败」重复
        const abnormal =
          (r.status && r.status !== '成功') ||
          (r.listen && r.listen !== '成功') ||
          (r.vipClaim && r.vipClaim !== '8/8') ||
          r.error;
        const parts = [];
        if (r.status && r.status !== '成功') parts.push(r.status);
        const expiry = String(r.vipExpiry || '').split(' ')[0]; // 只显示到日期，不展示具体时分秒
        if (expiry) parts.push(`到期 ${expiry}`);
        if (abnormal) {
          if (r.listen && r.listen !== '成功') parts.push(`听歌 ${r.listen}`);
          if (r.vipClaim && r.vipClaim !== '8/8') parts.push(`广告 ${r.vipClaim}`);
          if (r.error) parts.push(`错误：${r.error}`);
        }
        lines.push(`- ${r.nickname || '（未知账号）'}：${parts.join('，') || '成功'}`);
      }
    } else {
      lines.push('**概念版 VIP**：⚠️ 无状态快照');
    }
  } catch (e) {
    lines.push(`❌ 概念版 VIP 读取失败（${e?.message || e}）`);
  }

  // 豪华 VIP：cron 01:20 写回的状态快照（逐账号展示，失败账号不再被隐藏）
  const kind = await resolveListKind(env, 'std');
  let svipDate = '';
  let svipClaimed = 0;
  const svipClaimedByNick = new Map();
  try {
    const st = await getState(env.KG_KV, kind);
    const results = st?.results || [];
    svipDate = st?.date || '';
    svipClaimed = results.filter((r) => r.status === '已领取').length;
    for (const r of results) {
      if (r.status === '已领取' && r.nickname) svipClaimedByNick.set(r.nickname, 1);
    }
    const failed = results.filter((r) => r.status === '失败').length;
    if (results.length) {
      const icon = failed > 0 ? '⚠️' : svipClaimed > 0 ? '✅' : 'ℹ️';
      lines.push(`**豪华 VIP**：${icon} ${svipClaimed}/${results.length} 已兑换`);
      for (const r of results) {
        const parts = [`${r.done || 0}/${r.max || 5} 档`];
        if (r.status === '已领取') parts.push('已兑换 1 天');
        else if (r.status === '已领取过') parts.push('已领过');
        else if (r.error) parts.push(r.error);
        else if (r.status && r.status !== '成功') parts.push(r.status);
        lines.push(`- ${r.nickname || '（未知账号）'}：${parts.join('，')}`);
      }
    } else {
      lines.push('**豪华 VIP**：⚠️ 无状态快照');
    }
  } catch (e) {
    lines.push(`❌ 豪华 VIP 读取失败（${e?.message || e}）`);
  }

  // 概念版金币任务（Worker 接管的 kgcoin 流程，KV youth_coin_state）—— 始终展示
  try {
    {
      const [rawYs, conceptUsers, stdUsers] = await Promise.all([
        getYouthState(env.KG_KV),
        getUsers(env.KG_KV, 'concept'),
        getUsers(env.KG_KV, 'std'),
      ]);
      const nameOf = new Map();
      for (const u of [...conceptUsers, ...stdUsers]) {
        const id = String(u.userid);
        if (!nameOf.has(id)) nameOf.set(id, u.nickname ? maskDisplayName(u.nickname) : maskIdentifier(id));
      }
      const yDate = rawYs?.date || '';
      const stale = yDate !== today;
      const ys = ensureYouthDay(rawYs, today);
      lines.push(
        stale
          ? `**概念版金币任务**（今日尚无记录，KV 快照为 ${yDate || '无'}）：`
          : '**概念版金币任务**（Worker 刷币）：'
      );
      const entries = Object.entries(ys?.users || {});
      if (!entries.length) lines.push('今日暂无记录');
      for (const [uid, u] of entries) {
        const nick = nameOf.get(uid) || maskIdentifier(uid);
        const coins = Number(u.coins || 0);
        const chest = Number(u.chest?.count || 0);
        const marks = [
          u.signon === 1 ? '已签到' : u.signon === 2 ? '签到失败' : '未签到',
          u.listen ? '已听歌' : '未听歌',
          u.welfare ? '福利已领' : '福利未领',
        ];
        const pending = u.pending ? `，翻倍链待续(${u.pending.tid})` : '';
        lines.push(`${nick}：今日 +${coins} 金币，宝箱 ${chest} 次，${marks.join('/')}${pending}`);
      }
    }
  } catch (e) {
    lines.push(`❌ 概念版金币任务读取失败（${e?.message || e}）`);
  }

  // 音乐侧金币任务（豪华VIP金币，KV coin_state）—— MUSIC_COIN_FARM 开启时展示
  if (MUSIC_COIN_FARM) try {
    const [rawCs, conceptUsers, stdUsers] = await Promise.all([
      getCoinState(env.KG_KV, kind),
      getUsers(env.KG_KV, 'concept'),
      getUsers(env.KG_KV, 'std'),
    ]);
    const nameOf = new Map();
    for (const u of [...conceptUsers, ...stdUsers]) {
      const id = String(u.userid);
      if (!nameOf.has(id)) nameOf.set(id, u.nickname ? maskDisplayName(u.nickname) : maskIdentifier(id));
    }
    const csDate = rawCs?.date || '';
    const stale = csDate !== today;
    const cs = ensureCoinDay(rawCs, today);
    let todayCoins = 0;
    let chest = 0;
    let meals = 0;
    lines.push(
      stale
        ? `**金币任务**（今日尚无记录，KV 快照为 ${csDate || '无'}）：`
        : '**金币任务**（豪华VIP金币）：'
    );
    const entries = Object.entries(cs?.users || {});
    if (!entries.length) lines.push('今日暂无记录');
    for (const [uid, u] of entries) {
      const nick = nameOf.get(uid) || maskIdentifier(uid);
      const coins = Number(u.coins || 0);
      const c = Number(u.chest || 0);
      const m = Array.isArray(u.meals) ? u.meals.length : 0;
      let d = Number(u.exchange?.days || 0);
      // SVIP 快照与金币状态同为今天时，用已领取数兜底（防止 runExchange 没来得及记入）
      if (!stale && svipDate === today) d = Math.max(d, svipClaimedByNick.get(nick) || 0);
      todayCoins += coins;
      chest += c;
      meals += m;
      lines.push(`${nick}：兑换 ${d} 天，开箱 ${c} 次，餐补 ${m} 次`);
    }
    if (chest === 0 && todayCoins === 0) {
      lines.push('⚠️ **异常**：今日开箱 0 次且金币无增长，每 10 分钟的 cron 可能没在跑');
    }
  } catch (e) {
    lines.push(`❌ 金币读取失败（${e?.message || e}）`);
  }

  // 两本账余额 best-effort（要实时请求酷狗），失败就省略，不影响日报送达
  try {
    const rows = await collectCoinRows(env);
    if (rows.length) {
      const fmt = (v) => (v == null ? '—' : String(v));
      lines.push('**钱包余额**：');
      for (const r of rows) {
        const cb = Number(r.conceptBalance) || 0;
        const concept = cb > 0 ? `${fmt(r.conceptBalance)}（≈${(cb / 10000).toFixed(2)} 元）` : fmt(r.conceptBalance);
        lines.push(`${r.nickname}：`);
        lines.push(`概念版金币 ${concept}（今日获得 ${Number(r.coins) || 0}）`);
        lines.push(`豪华VIP金币 ${fmt(r.musicBalance)}（今日获得 ${Number(r.musicCoins) || 0}）`);
      }
    }
  } catch (e) {
    console.warn('日报余额读取跳过:', e?.message || e);
  }

  // 控制台地址单独成段，用分隔线隔开（企业微信会折叠普通空行）
  lines.push('');
  lines.push('————————');
  lines.push('控制台：http://kgcheckin.qfml671092945.workers.dev');

  const sent = dry ? false : await notifyWecom(env, '酷狗 VIP 签到日报', lines.join('\n'));
  if (!dry) console.log('[日报] 推送结果:', sent);
  return {
    ok: dry ? true : sent,
    dry,
    configured: Boolean(String(env.WECOM_WEBHOOK || '').trim()),
    md: lines.join('\n'),
  };
}
