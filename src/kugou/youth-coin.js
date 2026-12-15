// 酷狗概念版（KugouYouth）网关 + 金币钱包 + 任务接口
//
// ⚠ 和音乐钱包不是一个账本：
//   概念版  /yutc/youth/v1/user/info      → balance_coins（1 万 ≈ 1 元，概念版 APP 可提现）
//   音乐    /mstc/musicsymbol/v1/user/info → balance_coins（只能换豪华 VIP）
//   同一个酷狗账号两边余额完全不同；任务进度却是共享的，所以 Worker 接管概念版
//   金币任务后，音乐侧金币任务（MUSIC_COIN_FARM）必须保持关闭。
//
// 签名沿用 kgcoin.py 的 api / youth_api：appid 1005 / clientver 20489 / android 盐，
// 参数里**不能**带 srcappid（带了必 20006）；路径前缀 /yutc/youth（普通接口）、
// /youth（福利中心）、/concepts（翻牌活动）。
import { createHash } from 'node:crypto';
import { cryptoMd5 } from './crypto.js';
import { ANDROID_SIGN_SALT } from './config.js';

const BASE = 'https://gateway.kugou.com';
const APPID = '1005';
const CLIENTVER = '20489';
const TICKET_SALT = 't6us8yan^mEtWj7P';
const UA =
  'Mozilla/5.0 (Linux; Android 14; 2203121C Build/UKQ1.231003.002; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 ' +
  'Mobile Safari/537.36 KugouYouth';

// 与 Python string.ascii_letters + string.digits 顺序一致（小写 → 大写 → 数字）
const DFID_POOL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** 概念版设备指纹：mid / dfid 都按 kgcoin.py 的算法从 token 推导 */
export function deriveYouthDevice(user) {
  const token = String(user?.token || '');
  const userid = String(user?.userid || '');
  let mid = '-';
  let dfid = '-';
  try {
    const n = BigInt('0x' + cryptoMd5(`kg-mid:${token}`)) % 10n ** 39n;
    mid = n.toString().padStart(39, '0');
  } catch {
    mid = userid || '-';
  }
  try {
    const h = createHash('sha256').update(`kg-dfid:${token}`).digest('hex');
    let out = '';
    for (let i = 0; i < 23; i++) {
      out += DFID_POOL[parseInt(h.slice(i * 2, i * 2 + 2), 16) % DFID_POOL.length];
    }
    dfid = out;
  } catch {
    dfid = '-';
  }
  return { mid, dfid, uuid: '-' };
}

/** 概念版任务提交的 ticket：md5(userid + taskid + 秒 + 盐) */
export function makeYouthTicket(userid, taskid) {
  const raw = `${String(userid || '')}${Number(taskid)}${Math.floor(Date.now() / 1000)}${TICKET_SALT}`;
  return cryptoMd5(raw);
}

/**
 * 概念版网关请求（对齐 kgcoin.py api/youth_api/concepts_api）
 * @param {object} user {userid, token}
 * @param {{path:string, prefix?:string, method?:string, params?:object, body?:object}} opts
 * @returns {Promise<object>} 明文 JSON（网络异常返回 {status:0,error}）
 */
export async function youthRequest(user, opts = {}) {
  const { path, prefix = '/yutc/youth', method = 'GET', params = {}, body } = opts;
  const dev = deriveYouthDevice(user);
  const p = {
    appid: APPID,
    clientver: CLIENTVER,
    clienttime: String(Math.floor(Date.now() / 1000)),
    mid: dev.mid,
    uuid: dev.uuid,
    dfid: dev.dfid,
    userid: String(user?.userid || ''),
    token: String(user?.token || ''),
  };
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) p[k] = String(v);
  }
  const raw = body !== undefined && body !== null ? JSON.stringify(body) : '';
  const joined = Object.keys(p)
    .sort()
    .map((k) => `${k}=${p[k]}`)
    .join('');
  p.signature = cryptoMd5(`${ANDROID_SIGN_SALT}${joined}${raw}${ANDROID_SIGN_SALT}`);

  const qs = Object.keys(p)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(p[k])}`)
    .join('&');
  const url = `${BASE}${prefix}${path}?${qs}`;

  try {
    const res = await fetch(url, {
      method: method.toUpperCase(),
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json; charset=utf-8',
        cookie: `token=${user?.token || ''}; userid=${user?.userid || ''}; dfid=${dev.dfid}`,
        dfid: dev.dfid,
        mid: dev.mid,
        clienttime: p.clienttime,
        'KG-CLIENTTIMEMS': String(Date.now()),
      },
      ...(raw ? { body: raw } : {}),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { status: 0, error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
    }
  } catch (e) {
    return { status: 0, error: e?.message || String(e) };
  }
}

/* ─────────────── 基础解析 ─────────────── */

export function respOk(r) {
  return Number(r?.status) === 1;
}

export function respErr(r) {
  return (
    r?.error ||
    r?.error_msg ||
    r?.errmsg ||
    `errcode=${r?.errcode ?? r?.error_code ?? '?'}`
  );
}

/* ─────────────── 只读查询 ─────────────── */

/** 兼容旧调用：GET /yutc/youth + path（仅 GET，无 body） */
export async function youthGet(user, path, extra = {}) {
  return youthRequest(user, { path, params: extra });
}

/** 解析 /yutc/youth/v1/user/info 的 account */
export function parseYouthAccount(body) {
  const acc = body?.data?.account || {};
  const code = Number(body?.errcode || body?.error_code || 0);
  return {
    ok: Number(body?.status) === 1 && !code,
    errcode: code,
    error: body?.error || body?.errmsg || '',
    balance: Math.floor(Number(acc.balance_coins || 0)) || 0,
    total: Math.floor(Number(acc.total_coins || 0)) || 0,
    cash: Number(acc.cash || 0) || 0,
    rate: Number(body?.data?.coin_rmb_rate || 10000) || 10000,
  };
}

/** 概念版金币余额（best-effort，异常不外抛） */
export async function youthCoinQuery(user) {
  try {
    return parseYouthAccount(await youthRequest(user, { path: '/v1/user/info' }));
  } catch (e) {
    return { ok: false, error: e?.message || String(e), balance: 0, total: 0, cash: 0, rate: 10000 };
  }
}

/* ─────────────── 任务 / 福利接口 ─────────────── */

/** 签到状态：GET /yutc/youth/v1/task/sign_state */
export async function youthSignState(user) {
  return youthRequest(user, { path: '/v1/task/sign_state' });
}

/** 解析签到状态 → 今日签到项 */
export function parseYouthSignState(body) {
  const list = Array.isArray(body?.data?.list) ? body.data.list : [];
  const today = list.find((x) => Number(x?.today) === 1) || null;
  return {
    ok: respOk(body),
    error: respOk(body) ? '' : respErr(body),
    today,
    state: today ? Number(today.state ?? 0) : -1,
    code: today?.code ?? '',
  };
}

/** 签到风控检查：GET /yutc/youth/v1/task/check_risk?taskid=100001 */
export async function youthCheckRisk(user, taskid = 100001) {
  return youthRequest(user, { path: '/v1/task/check_risk', params: { taskid } });
}

/** 签到：POST /yutc/youth/v1/task/signon?taskid=100001&from=client body {code, source:18} */
export async function youthSignon(user, code) {
  return youthRequest(user, {
    path: '/v1/task/signon',
    method: 'POST',
    params: { taskid: '100001', from: 'client' },
    body: { code, source: 18 },
  });
}

/** 听歌上报（2006 任务判定通道）：POST /youth/v2/report/listen_song body {mixsongid} */
export async function youthListenReport(user, mixsongid) {
  return youthRequest(user, {
    prefix: '/youth',
    path: '/v2/report/listen_song',
    method: 'POST',
    body: { mixsongid },
  });
}

/** 福利中心：分享任务上报（无 body）POST /youth/v1/invite/task_report */
export async function youthInviteTaskReport(user) {
  return youthRequest(user, {
    prefix: '/youth',
    path: '/v1/invite/task_report',
    method: 'POST',
  });
}

/** 福利中心：账号统计 GET /youth/v5/user/get_account_stat?supper_sign=0 */
export async function youthAccountStat(user) {
  return youthRequest(user, {
    prefix: '/youth',
    path: '/v5/user/get_account_stat',
    params: { supper_sign: 0 },
  });
}

/** 福利中心：新人免费 VIP POST /youth/v1/activity/receive_new_user_vip {period_id} */
export async function youthReceiveNewUserVip(user, periodId) {
  return youthRequest(user, {
    prefix: '/youth',
    path: '/v1/activity/receive_new_user_vip',
    method: 'POST',
    body: { period_id: periodId },
  });
}

/** 福利中心：排行榜奖励（无 body）POST /youth/v1/invite/receive_rank_award */
export async function youthRankAward(user) {
  return youthRequest(user, {
    prefix: '/youth',
    path: '/v1/invite/receive_rank_award',
    method: 'POST',
  });
}

/** 任务总表：GET /yutc/youth/v1/system/infos（响应较大，每天每号只拉一次） */
export async function youthSystemInfos(user) {
  return youthRequest(user, { path: '/v1/system/infos' });
}

/** 单任务详情：GET /yutc/youth/v1/task/info?taskid=&source=18&pagename=taskcenter&appver=1000 */
export async function youthTaskInfo(user, taskid) {
  return youthRequest(user, {
    path: '/v1/task/info',
    params: { taskid, source: 18, pagename: 'taskcenter', appver: 1000 },
  });
}

/** 解析 /v1/task/info（1105 宝箱用） */
export function parseYouthTaskInfo(body) {
  const data = body?.data || {};
  const s = data.state || {};
  const pr = data.profile || {};
  return {
    ok: respOk(body),
    error: respOk(body) ? '' : respErr(body),
    done: Number(s.done_count || 0),
    cap: Number(s.max_done_count || pr.max_done_count || 0),
    next: Number(s.next_award_time || 0),
    serverTime: Number(s.server_time || 0),
    coins: Number(s.coins || pr.award_coins || pr.show_coins || 200),
    name: pr.name || '',
  };
}

/**
 * 解析 /v1/system/infos → 今日可做任务清单（精简，缓存进 KV）
 * 对齐 kgcoin.py collect_tasks：跳过 1 / 2124 / 未开放 / 已满 / 1105（单独处理）；
 * 1107 需抽奖次数 > 0；9/2022/45 的 show_coins 用固定值。
 */
export function parseYouthSystemInfos(body, { caps = {}, skip = [], showOverride = {} } = {}) {
  if (!respOk(body)) {
    return { ok: false, error: respErr(body), tasks: [], ts: 0 };
  }
  const data = body?.data || {};
  const skipSet = new Set([1, 1105, ...skip.map(Number)]);
  const tasks = [];
  for (const t of data.tasks || []) {
    const pr = t?.profile || {};
    const st = t?.state || {};
    const tid = Number(pr.taskid);
    if (!tid || skipSet.has(tid)) continue;
    if (!Number(pr.open ?? 1)) continue;
    const done = Number(st.done_count || 0);
    const cap = Number(st.max_done_count || pr.max_done_count || 0);
    if (cap && done >= cap) continue;
    let rest = cap ? cap - done : 1;
    if (tid === 1107) {
      const ch = Number(st?.lottery?.chances || 0);
      if (ch <= 0) continue;
      rest = Math.min(rest, ch);
    }
    let show = Number(pr.show_coins || pr.award_coins || 0);
    if (showOverride[tid] !== undefined) show = Number(showOverride[tid]);
    const limit = caps[tid] !== undefined ? Number(caps[tid]) : rest;
    const maxRounds = Math.max(0, Math.min(rest, limit));
    if (maxRounds <= 0) continue;
    tasks.push({
      tid,
      name: String(pr.name || ''),
      show,
      maxRounds,
      done: 0,
      dead: 0,
    });
  }
  return { ok: true, error: '', tasks, ts: Number(data.ts || 0) };
}

/** 解析 /v1/task/submit 响应（基础提交与翻倍档同一结构） */
export function parseYouthSubmit(body) {
  if (!respOk(body)) {
    return {
      ok: false,
      coins: 0,
      doubleCode: '',
      errcode: Number(body?.errcode ?? body?.error_code ?? 0),
      error: respErr(body),
    };
  }
  const d = body?.data || {};
  return {
    ok: true,
    coins: Number(d?.awards?.coins || 0),
    doubleCode: d?.double_code || '',
    errcode: 0,
    error: '',
  };
}

/**
 * 提交任务：POST /yutc/youth/v1/task/submit
 * @param {object} extra 翻倍档传 {double_code, double_award_type:2, use_uni_award:1}
 */
export async function youthTaskSubmit(user, taskid, showCoins, extra = {}) {
  const tid = Number(taskid);
  const body = {
    appver: 1000,
    taskid: tid,
    show_coins: Number(showCoins || 0),
    source: 18,
    clienttime_ms: Date.now(),
    user_label: {},
    ticket: makeYouthTicket(user?.userid, tid),
  };
  if (extra && Object.keys(extra).length) {
    for (const [k, v] of Object.entries(extra)) body[k] = v;
    body.clienttime_ms = Date.now();
    body.ticket = makeYouthTicket(user?.userid, tid);
  }
  return youthRequest(user, { path: '/v1/task/submit', method: 'POST', body });
}
