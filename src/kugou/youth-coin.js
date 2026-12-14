// 酷狗概念版（KugouYouth）金币钱包 —— 只读查询
//
// ⚠ 和音乐钱包不是一个账本：
//   概念版  /yutc/youth/v1/user/info      → balance_coins（1 万 ≈ 1 元，概念版 APP 可提现）
//   音乐    /mstc/musicsymbol/v1/user/info → balance_coins（只能换豪华 VIP）
//   同一个酷狗账号两边余额完全不同；任务进度却是共享的（音乐侧提交 1139/9/45
//   之后概念版 APP 里也显示已满），所以「任务领完了但概念版余额不涨」是正常现象。
//
// 签名沿用 kgcoin.py 的 youth_api：appid 1005 / clientver 20489 / android 盐，
// 参数里**不能**带 srcappid（带了必 20006）；路径要带 /yutc 前缀，少了直接 400。
import { cryptoMd5 } from './crypto.js';
import { ANDROID_SIGN_SALT } from './config.js';

const BASE = 'https://gateway.kugou.com';
const PREFIX = '/yutc/youth';
const APPID = '1005';
const CLIENTVER = '20489';
const UA =
  'Mozilla/5.0 (Linux; Android 14; 2203121C Build/UKQ1.231003.002; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 ' +
  'Mobile Safari/537.36 KugouYouth';

/** 概念版设备指纹：mid 用 kg-mid 派生（39 位十进制），dfid 缺省 '-' 服务端也认 */
function deriveYouthDevice(user) {
  const token = String(user?.token || '');
  const userid = String(user?.userid || '');
  let mid = '-';
  try {
    const n = BigInt('0x' + cryptoMd5(`kg-mid:${token}`)) % 10n ** 39n;
    mid = n.toString().padStart(39, '0');
  } catch {
    mid = userid || '-';
  }
  return { mid, dfid: '-', uuid: '-' };
}

/** GET /yutc/youth + path，返回明文 JSON（失败返回 {status:0,error}） */
export async function youthGet(user, path, extra = {}) {
  const dev = deriveYouthDevice(user);
  const params = {
    appid: APPID,
    clientver: CLIENTVER,
    clienttime: String(Math.floor(Date.now() / 1000)),
    mid: dev.mid,
    uuid: dev.uuid,
    dfid: dev.dfid,
    userid: String(user.userid || ''),
    token: String(user.token || ''),
    ...extra,
  };
  const joined = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('');
  params.signature = cryptoMd5(`${ANDROID_SIGN_SALT}${joined}${ANDROID_SIGN_SALT}`);

  const qs = Object.keys(params)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');

  const res = await fetch(`${BASE}${PREFIX}${path}?${qs}`, {
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json; charset=utf-8',
      cookie: `token=${user.token}; userid=${user.userid}; dfid=${dev.dfid}`,
      dfid: dev.dfid,
      mid: dev.mid,
      clienttime: params.clienttime,
      'KG-CLIENTTIMEMS': String(Date.now()),
    },
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { status: 0, error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
  }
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
    return parseYouthAccount(await youthGet(user, '/v1/user/info'));
  } catch (e) {
    return { ok: false, error: e?.message || String(e), balance: 0, total: 0, cash: 0, rate: 10000 };
  }
}
