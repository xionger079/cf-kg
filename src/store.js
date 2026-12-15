// KV 存储层 —— 支持两套账号：概念版（概念 VIP）/ 酷狗音乐（豪华 VIP）
//
// key 规划（新增 std 时保持老数据零迁移）：
//   concept: userinfo      / state
//   std:     userinfo_std  / state_std
const KEY_MAP = {
  concept: { users: 'userinfo', state: 'state', coin: 'coin_state' },
  std: { users: 'userinfo_std', state: 'state_std', coin: 'coin_state_std' },
};

function keys(kind) {
  return KEY_MAP[kind] || KEY_MAP.concept;
}

/** 读取账号列表 */
export async function getUsers(kv, kind = 'concept') {
  const raw = await kv.get(keys(kind).users);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** 写入账号列表 */
export async function saveUsers(kv, users, kind = 'concept') {
  await kv.put(keys(kind).users, JSON.stringify(users));
}

/** upsert 账号（按 userid 去重） */
export async function upsertUser(kv, { userid, token, nickname }, kind = 'concept') {
  const users = await getUsers(kv, kind);
  const idx = users.findIndex((u) => String(u.userid) === String(userid));
  if (idx >= 0) {
    // 已存在：更新 token；仅在拿到新昵称时覆盖，避免登录接口异常把昵称清空
    users[idx] = { ...users[idx], token, ...(nickname ? { nickname } : {}) };
  } else {
    users.push({
      userid: String(userid),
      token,
      nickname: nickname || '',
      addedAt: Date.now(),
    });
  }
  await saveUsers(kv, users, kind);
  return users;
}

/** 删除账号（按 userid），返回是否删到了东西 */
export async function removeUser(kv, userid, kind = 'concept') {
  const users = await getUsers(kv, kind);
  const next = users.filter((u) => String(u.userid) !== String(userid));
  if (next.length === users.length) return false;
  await saveUsers(kv, next, kind);
  return true;
}

/** 读取最近一次执行状态 */
export async function getState(kv, kind = 'concept') {
  const raw = await kv.get(keys(kind).state);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 写入执行状态 */
export async function saveState(kv, state, kind = 'concept') {
  await kv.put(keys(kind).state, JSON.stringify(state));
}

/** 清空某类账号的状态（账号全删时用） */
export async function clearState(kv, kind = 'concept') {
  await kv.delete(keys(kind).state);
  await kv.delete(keys(kind).coin);
}

/** 读取金币任务进度（当日） */
export async function getCoinState(kv, kind = 'concept') {
  const raw = await kv.get(keys(kind).coin);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 写入金币任务进度（当日） */
export async function saveCoinState(kv, state, kind = 'concept') {
  await kv.put(keys(kind).coin, JSON.stringify(state));
}

/* ─────────────── 概念版金币任务（Worker 接管）───────────────
 * 独立 key：youth_coin_state —— 和音乐侧 coin_state 隔离，避免两套进度互相覆盖。
 */
const YOUTH_COIN_KEY = 'youth_coin_state';

/** 读取概念版金币任务进度（当日） */
export async function getYouthState(kv) {
  const raw = await kv.get(YOUTH_COIN_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 写入概念版金币任务进度（当日） */
export async function saveYouthState(kv, state) {
  await kv.put(YOUTH_COIN_KEY, JSON.stringify(state));
}

export { keys as storeKeys };
