// HTML 页面 —— 状态页（金币任务 + 豪华 VIP + 概念版）+ 扫码登录页
//
// 两类账号完全独立：
//   concept → KV userinfo / state      → 概念版 APP 扫码
//   std     → KV userinfo_std / state_std → 酷狗音乐 APP 扫码
//
// 页面零依赖：所有样式与交互都内联，深色 + 网格 + 霓虹描边的科技风。

const STATUS_CLASS = {
  成功: 'ok',
  已领取: 'ok',
  已领取过: 'info',
  部分失败: 'warn',
  未达标: 'warn',
  跳过: 'warn',
  无资格: 'warn',
};

function statusPill(status) {
  const text = String(status ?? '').trim();
  if (!text) return '<span class="dash">—</span>';
  const cls = STATUS_CLASS[text] || 'bad';
  return `<span class="pill ${cls}">${escapeHtml(text)}</span>`;
}

function progressBar(value, max) {
  const v = Number(value) || 0;
  const m = Number(max) || 0;
  const pct = m > 0 ? Math.min(100, Math.round((v / m) * 100)) : 0;
  return `<span class="prog"><span class="track"><i style="width:${pct}%"></i></span><span class="prog-text">${v}/${m}</span></span>`;
}

function fmtNum(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US');
}

/* ─────────────── 管理密钥（ADMIN_KEY）前端辅助 ─────────────── */
// 敏感接口（删除账号 / 触发签到 / 生成登录码）需要带上 x-admin-key。
// 未在服务端配置 ADMIN_KEY 时，这些请求照常放行，行为与改动前完全一致。
const ADMIN_HELPER = `
var ADMIN_KEY = localStorage.getItem('kg_admin_key') || '';
function adminHeaders(extra) {
  var h = {};
  if (extra) { for (var k in extra) h[k] = extra[k]; }
  // 请求头只能是 ASCII，中文密钥（如「暮秋」）必须编码后发送，服务端会解码还原
  if (ADMIN_KEY) h['x-admin-key'] = encodeURIComponent(ADMIN_KEY);
  return h;
}
function adminSaveKey(v) {
  ADMIN_KEY = String(v || '').trim();
  try {
    if (ADMIN_KEY) localStorage.setItem('kg_admin_key', ADMIN_KEY);
    else localStorage.removeItem('kg_admin_key');
  } catch (e) {}
}
// 校验本机保存的密钥是否被服务端接受：{required:是否开了门禁, ok:是否通过}
function adminCheck() {
  return fetch('/api/auth', { headers: adminHeaders() })
    .then(function (r) { return r.json(); })
    .catch(function () { return { required: false, ok: true }; });
}
function adminFetch(url, opts) {
  opts = opts || {};
  opts.headers = adminHeaders(opts.headers);
  return fetch(url, opts).then(function (resp) {
    if (resp.status !== 401) return resp;
    var input = prompt('该操作需要管理密钥（ADMIN_KEY），请输入：');
    if (!input) return resp;
    ADMIN_KEY = input.trim();
    try { localStorage.setItem('kg_admin_key', ADMIN_KEY); } catch (e) {}
    opts.headers = adminHeaders(opts.headers);
    return fetch(url, opts);
  });
}
`;

/* ─────────────── 状态页 ─────────────── */

export function statusPage({
  conceptState,
  stdState,
  conceptAccounts,
  stdAccounts,
  stdFallback = false,
  coinRows = [],
  coinState = null,
}) {
  const conceptRows = (conceptState?.results || [])
    .map(
      (r) => `<tr>
        <td class="mono">${escapeHtml(r.nickname)}</td>
        <td>${statusPill(r.status)}</td>
        <td class="mono">${escapeHtml(r.listen)}</td>
        <td class="mono">${escapeHtml(r.vipClaim)}</td>
        <td class="mono dim">${escapeHtml(r.vipExpiry)}</td>
      </tr>`
    )
    .join('');

  const stdRows = (stdState?.results || [])
    .map(
      (r) => `<tr>
        <td class="mono">${escapeHtml(r.nickname)}</td>
        <td>${statusPill(r.status)}</td>
        <td>${progressBar(r.done ?? 0, r.max ?? 5)}</td>
        <td class="mono gain">${r.coins ? `+${fmtNum(r.coins)}` : '<span class="dash">—</span>'}</td>
        <td class="mono-sm">${escapeHtml(r.orderNo || '—')}</td>
        <td class="mono-sm dim">${escapeHtml(r.error || '—')}</td>
      </tr>`
    )
    .join('');

  const conceptEmpty = conceptAccounts.length === 0;
  const stdEmpty = stdAccounts.length === 0;
  // 回退时这两个表格是同一批概念版账号，删除要落到 concept 池
  const stdKind = stdFallback ? 'concept' : 'std';

  const conceptAccountRows = conceptAccounts
    .map(
      (a) => `<tr data-id="${escapeHtml(a.id)}">
        <td class="mono">${escapeHtml(a.nickname)}</td>
        <td class="mono dim">${escapeHtml(a.vipExpiry || '—')}</td>
        <td>${statusPill(a.lastStatus)}</td>
        <td class="mono-sm dim">${a.addedAt ? escapeHtml(formatTime(a.addedAt)) : '—'}</td>
        <td class="ta-r">
          <button class="btn danger sm" data-del="${escapeHtml(a.id)}" data-kind="concept" data-name="${escapeHtml(a.nickname)}">删除</button>
        </td>
      </tr>`
    )
    .join('');

  const stdAccountRows = stdAccounts
    .map(
      (a) => `<tr data-id="${escapeHtml(a.id)}">
        <td class="mono">${escapeHtml(a.nickname)}</td>
        <td class="mono">${escapeHtml(a.svipProgress || '—')}</td>
        <td>${statusPill(a.lastStatus)}</td>
        <td class="mono-sm">${escapeHtml(a.svipOrder || '—')}</td>
        <td class="mono-sm dim">${a.addedAt ? escapeHtml(formatTime(a.addedAt)) : '—'}</td>
        <td class="ta-r">
          <button class="btn danger sm" data-del="${escapeHtml(a.id)}" data-kind="${stdKind}" data-name="${escapeHtml(a.nickname)}">删除</button>
        </td>
      </tr>`
    )
    .join('');

  const coinRowsHtml = (coinRows || [])
    .map(
      (r) => `<tr>
        <td class="mono">${escapeHtml(r.nickname)}</td>
        <td class="mono">${r.conceptBalance == null ? '<span class="dash">—</span>' : fmtNum(r.conceptBalance)}<span class="unit">≈${((Number(r.conceptBalance) || 0) / 10000).toFixed(2)} 元</span></td>
        <td class="mono">${r.musicBalance == null ? '<span class="dash">—</span>' : fmtNum(r.musicBalance)}<span class="unit">≈${((Number(r.musicBalance) || 0) / 10000).toFixed(2)} 元</span></td>
        <td class="mono gain">${r.coins ? `+${fmtNum(r.coins)}` : '<span class="dash">—</span>'}${r.musicCoins ? `<span class="unit">音乐 +${fmtNum(r.musicCoins)}</span>` : ''}</td>
        <td>${progressBar(r.days || 0, 2)}</td>
        <td><span class="chip">宝箱 ${fmtNum(r.chest || 0)}</span><span class="chip">餐补 ${fmtNum(r.meals || 0)}</span></td>
        <td class="mono-sm dim">${escapeHtml(r.order || '—')}</td>
      </tr>`
    )
    .join('');

  const coinTotal = (coinRows || []).reduce((sum, r) => sum + (r.coins || 0), 0);
  const conceptBalance = (coinRows || []).reduce((sum, r) => sum + (r.conceptBalance || 0), 0);
  const musicBalance = (coinRows || []).reduce((sum, r) => sum + (r.musicBalance || 0), 0);
  const coinDays = (coinRows || []).reduce((sum, r) => sum + (r.days || 0), 0);
  const coinTarget = Math.max(2, (coinRows || []).length * 2);
  const chestTotal = (coinRows || []).reduce((sum, r) => sum + (r.chest || 0), 0);
  const mealTotal = (coinRows || []).reduce((sum, r) => sum + (r.meals || 0), 0);

  const coinPct = Math.min(100, Math.round((coinTotal / 20000) * 100));
  const balancePct = Math.min(100, Math.round((musicBalance / 10000) * 100));
  const dayPct = Math.min(100, Math.round((coinDays / coinTarget) * 100));

  const stdClaimed = stdState?.summary?.claimed ?? 0;
  const stdSuccess = stdState?.summary?.success ?? 0;
  const stdFail = stdState?.summary?.fail ?? 0;
  const stdTotal = stdState?.summary?.total ?? 0;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="theme-color" content="#05070d" />
<title>KG AUTO · 酷狗自动领取控制台</title>
<style>
:root{
  --bg:#04060c;
  --panel:rgba(14,22,42,.76);
  --line:rgba(86,160,255,.16);
  --txt:#e6f0ff;
  --muted:#8ba3c7;
  --dim:#5b7095;
  --cyan:#22d3ee;
  --blue:#4f8cff;
  --purple:#a78bfa;
  --green:#34d399;
  --amber:#fbbf24;
  --red:#fb7185;
  --orange:#fb923c;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
}
*{margin:0;padding:0;box-sizing:border-box}
html{scroll-behavior:smooth}
body{
  min-height:100vh;
  padding:28px 18px 44px;
  color:var(--txt);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
  background:
    radial-gradient(900px 520px at 10% -12%,rgba(34,211,238,.18),transparent 62%),
    radial-gradient(820px 500px at 92% -4%,rgba(167,139,250,.16),transparent 62%),
    radial-gradient(760px 620px at 50% 112%,rgba(59,130,246,.14),transparent 64%),
    var(--bg);
}
body::before{
  content:"";
  position:fixed;
  inset:0;
  z-index:0;
  pointer-events:none;
  background-image:
    linear-gradient(rgba(120,180,255,.055) 1px,transparent 1px),
    linear-gradient(90deg,rgba(120,180,255,.055) 1px,transparent 1px);
  background-size:46px 46px;
  -webkit-mask-image:radial-gradient(ellipse at 50% 0%,#000 24%,transparent 76%);
  mask-image:radial-gradient(ellipse at 50% 0%,#000 24%,transparent 76%);
}
body::after{
  content:"";
  position:fixed;
  inset:0;
  z-index:0;
  pointer-events:none;
  background:radial-gradient(ellipse at 50% 0%,transparent 55%,rgba(0,0,0,.55) 100%);
}
.container{position:relative;z-index:1;max-width:1120px;margin:0 auto}

/* ── 顶栏 ── */
.topbar{
  display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;
  padding:16px 20px;margin-bottom:20px;
  border:1px solid var(--line);border-radius:18px;
  background:linear-gradient(180deg,rgba(18,30,54,.86),rgba(7,12,24,.78));
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.04),0 24px 60px -38px rgba(34,211,238,.55);
}
.brand{display:flex;align-items:center;gap:14px;min-width:0}
.logo{
  width:46px;height:46px;flex:none;display:grid;place-items:center;
  clip-path:polygon(50% 0,93% 25%,93% 75%,50% 100%,7% 75%,7% 25%);
  background:linear-gradient(150deg,#22d3ee,#2563eb 55%,#7c3aed);
  box-shadow:0 0 26px rgba(34,211,238,.45);
  position:relative;
}
.logo svg{width:24px;height:24px;color:#041018}
.brand h1{
  font-size:21px;line-height:1.05;letter-spacing:.16em;font-weight:800;
  background:linear-gradient(90deg,#f2fbff,#7dd3fc 42%,#a78bfa);
  -webkit-background-clip:text;background-clip:text;color:transparent;
  white-space:nowrap;
}
.brand h1 span{
  background:linear-gradient(90deg,#22d3ee,#a78bfa);
  -webkit-background-clip:text;background-clip:text;color:transparent;
}
.brand .sub{
  margin-top:6px;font-family:var(--mono);font-size:11px;letter-spacing:.06em;color:var(--muted);
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
}
.brand .sub .dot{width:4px;height:4px;border-radius:50%;background:var(--dim)}
.top-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.live{
  display:inline-flex;align-items:center;gap:7px;
  font-family:var(--mono);font-size:10px;letter-spacing:.14em;font-weight:600;
  color:#9ff5e4;border:1px solid rgba(52,211,153,.34);background:rgba(52,211,153,.08);
  padding:7px 11px;border-radius:999px;
}
.live i{width:7px;height:7px;border-radius:50%;background:var(--green);animation:pulse 2s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(52,211,153,.55)}70%{box-shadow:0 0 0 8px rgba(52,211,153,0)}100%{box-shadow:0 0 0 0 rgba(52,211,153,0)}}
.clock{font-family:var(--mono);font-size:11px;letter-spacing:.08em;color:var(--dim)}

/* ── 数据总览 ── */
.stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px;margin-bottom:20px}
@media (max-width:979px){.stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:640px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.stats .stat:last-child{grid-column:span 2}}
.stat{
  min-width:0;position:relative;overflow:hidden;padding:16px 18px;
  border:1px solid var(--line);border-radius:16px;
  background:linear-gradient(158deg,rgba(18,31,58,.86),rgba(8,13,26,.82));
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
}
.stat::after{
  content:"";position:absolute;right:-38px;top:-38px;width:110px;height:110px;border-radius:50%;
  background:radial-gradient(circle,rgba(34,211,238,.22),transparent 68%);
  pointer-events:none;
}
.stat .k{display:flex;align-items:center;gap:7px;font-family:var(--mono);font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--dim)}
.stat .k svg{width:14px;height:14px;color:var(--cyan);opacity:.85}
.stat .v{margin-top:10px;font-family:var(--mono);font-size:27px;font-weight:700;line-height:1;color:#f2f8ff;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.stat .v small{margin-left:5px;font-size:11px;font-weight:500;color:var(--muted);letter-spacing:0}
.stat .bar{height:4px;margin-top:13px;border-radius:99px;background:rgba(120,170,255,.12);overflow:hidden}
.stat .bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#22d3ee,#4f8cff)}
.stat.cyan .v{color:#67e8f9}
.stat.green .v{color:#6ee7b7}
.stat.purple .v{color:#c4b5fd}
.stat.amber .v{color:#fcd34d}
.stat.green .bar i{background:linear-gradient(90deg,#34d399,#22d3ee)}
.stat.purple .bar i{background:linear-gradient(90deg,#a78bfa,#4f8cff)}
.stat.amber .bar i{background:linear-gradient(90deg,#fbbf24,#fb923c)}

/* ── 面板 ── */
.panel{
  position:relative;overflow:hidden;padding:20px;margin-bottom:18px;
  border:1px solid var(--line);border-radius:18px;
  background:linear-gradient(180deg,rgba(16,27,50,.8),rgba(6,10,20,.88));
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
}
.panel::before{
  content:"";position:absolute;left:0;right:0;top:0;height:1px;
  background:linear-gradient(90deg,transparent,rgba(34,211,238,.75),rgba(167,139,250,.55),transparent);
}
.panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}
.panel-title{display:flex;align-items:center;gap:11px;min-width:0}
.icon{
  width:36px;height:36px;flex:none;display:grid;place-items:center;border-radius:11px;
  border:1px solid rgba(34,211,238,.28);
  background:linear-gradient(158deg,rgba(34,211,238,.18),rgba(79,140,255,.07));
  color:#67e8f9;
}
.icon.purple{border-color:rgba(167,139,250,.3);background:linear-gradient(158deg,rgba(167,139,250,.18),rgba(79,140,255,.06));color:#c4b5fd}
.icon.orange{border-color:rgba(251,146,60,.3);background:linear-gradient(158deg,rgba(251,146,60,.16),rgba(251,191,36,.05));color:#fdba74}
.icon svg{width:19px;height:19px}
.panel h2{font-size:15px;font-weight:700;letter-spacing:.05em}
.panel-meta{margin-top:5px;font-family:var(--mono);font-size:10.5px;letter-spacing:.03em;color:var(--dim)}
.badge{
  flex:none;font-family:var(--mono);font-size:10px;font-weight:700;letter-spacing:.14em;
  padding:4px 9px;border-radius:999px;border:1px solid;
}
.badge.cyan{color:#67e8f9;border-color:rgba(34,211,238,.4);background:rgba(34,211,238,.09)}
.badge.purple{color:#c4b5fd;border-color:rgba(167,139,250,.4);background:rgba(167,139,250,.09)}
.badge.orange{color:#fdba74;border-color:rgba(251,146,60,.4);background:rgba(251,146,60,.09)}

.meta{display:flex;gap:9px;flex-wrap:wrap;margin-bottom:14px}
.meta span{
  display:inline-flex;align-items:center;gap:6px;
  font-family:var(--mono);font-size:11px;color:var(--muted);
  border:1px solid rgba(120,170,255,.13);background:rgba(120,170,255,.05);
  padding:5px 10px;border-radius:8px;
}
.meta b{color:#eaf4ff;font-weight:600;font-variant-numeric:tabular-nums}

/* ── 表格 ── */
.table-wrap{overflow-x:auto;border:1px solid rgba(120,170,255,.11);border-radius:12px;background:rgba(4,8,16,.35);-webkit-overflow-scrolling:touch}
.table-wrap::-webkit-scrollbar{height:8px}
.table-wrap::-webkit-scrollbar-thumb{background:rgba(34,211,238,.22);border-radius:99px}
table{width:100%;border-collapse:collapse;font-size:13px;min-width:620px}
thead th{
  font-family:var(--mono);font-size:10px;letter-spacing:.13em;text-transform:uppercase;
  text-align:left;white-space:nowrap;color:var(--dim);
  padding:11px 14px;background:rgba(10,17,32,.82);border-bottom:1px solid rgba(120,170,255,.14);
}
tbody td{padding:11px 14px;border-bottom:1px solid rgba(120,170,255,.07);color:#cfe0f7;white-space:nowrap;vertical-align:middle}
tbody tr:last-child td{border-bottom:none}
tbody tr{transition:background .18s ease}
tbody tr:hover{background:rgba(56,120,255,.07)}
td.ta-r{text-align:right}
td.mono{font-family:var(--mono);font-variant-numeric:tabular-nums;color:#eaf4ff}
td.mono-sm{font-family:var(--mono);font-size:11px;color:#9fb6d8}
td.dim{color:var(--dim)}
td.gain{color:#6ee7b7}
.unit{margin-left:7px;font-family:var(--mono);font-size:10px;color:var(--dim)}
.dash{color:var(--dim)}

/* ── 状态 / 进度 ── */
.pill{
  display:inline-flex;align-items:center;gap:6px;
  font-family:var(--mono);font-size:11px;font-weight:600;letter-spacing:.02em;
  padding:3px 9px;border-radius:999px;border:1px solid;
}
.pill::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
.pill.ok{color:#6ee7b7;border-color:rgba(52,211,153,.35);background:rgba(52,211,153,.08)}
.pill.info{color:#93c5fd;border-color:rgba(96,165,250,.35);background:rgba(96,165,250,.08)}
.pill.warn{color:#fcd34d;border-color:rgba(251,191,36,.35);background:rgba(251,191,36,.08)}
.pill.bad{color:#fda4af;border-color:rgba(251,113,133,.35);background:rgba(251,113,133,.08)}
.prog{display:inline-flex;align-items:center;gap:9px;font-family:var(--mono);font-size:11px;color:#9fb6d8}
.prog .track{width:58px;height:5px;border-radius:99px;background:rgba(120,170,255,.14);overflow:hidden;flex:none}
.prog .track i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#34d399,#22d3ee)}
.prog-text{font-variant-numeric:tabular-nums;color:#cfe0f7}
.chip{
  display:inline-block;margin-right:5px;padding:2px 7px;border-radius:6px;
  font-family:var(--mono);font-size:10.5px;color:#9fb6d8;
  border:1px solid rgba(120,170,255,.16);background:rgba(120,170,255,.05);
}

/* ── 子标题 ── */
.subhead{
  display:flex;align-items:center;gap:10px;margin:20px 0 11px;
  font-family:var(--mono);font-size:10px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--dim);
}
.subhead::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,rgba(120,170,255,.22),transparent)}

/* ── 按钮 ── */
.btn{
  appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;
  padding:9px 16px;border:1px solid transparent;border-radius:10px;
  font-family:inherit;font-size:13px;font-weight:600;line-height:1;cursor:pointer;
  transition:transform .18s ease,filter .18s ease,background .18s ease,border-color .18s ease;
  text-decoration:none;white-space:nowrap;
}
.btn:active{transform:translateY(1px)}
.btn.primary{background:linear-gradient(135deg,#0891b2,#2563eb);color:#f0fdff;box-shadow:0 10px 26px -14px rgba(34,211,238,.9)}
.btn.primary:hover{filter:brightness(1.12);transform:translateY(-1px)}
.btn.orange{background:linear-gradient(135deg,#c2410c,#f59e0b);color:#fff7ed;box-shadow:0 10px 26px -14px rgba(251,146,60,.9)}
.btn.orange:hover{filter:brightness(1.12);transform:translateY(-1px)}
.btn.ghost{background:rgba(120,170,255,.06);border-color:rgba(120,170,255,.22);color:#cfe0f7}
.btn.ghost:hover{background:rgba(120,170,255,.13);border-color:rgba(120,170,255,.42)}
.btn.on{border-color:rgba(34,211,238,.55);color:#67e8f9;background:rgba(34,211,238,.12)}
.btn.danger{background:rgba(251,113,133,.06);border-color:rgba(251,113,133,.3);color:#fda4af}
.btn.danger:hover{background:rgba(251,113,133,.16);border-color:rgba(251,113,133,.55)}
.btn.sm{padding:6px 12px;font-size:12px;border-radius:8px}
.btn:disabled{opacity:.38;cursor:not-allowed;transform:none;filter:none;box-shadow:none}

/* ── 空状态 / 提示 ── */
.empty{
  padding:20px;text-align:center;font-size:13px;color:var(--dim);
  border:1px dashed rgba(120,170,255,.18);border-radius:12px;background:rgba(120,170,255,.02);
}
.empty a{color:#67e8f9}
.hint{margin-top:13px;font-size:12px;line-height:1.7;color:var(--dim)}
.hint b{color:#9fb6d8;font-weight:600}
.notice{
  display:flex;align-items:flex-start;gap:10px;margin-bottom:18px;padding:13px 15px;
  border:1px solid rgba(251,191,36,.32);border-radius:12px;
  background:rgba(251,191,36,.07);color:#fcd34d;font-size:13px;line-height:1.65;
}
.notice a{color:#67e8f9}
.notice .n-icon{flex:none;width:18px;height:18px;margin-top:1px}

/* ── 终端 ── */
.actions{display:flex;gap:10px;flex-wrap:wrap}
.terminal{display:none;margin-top:16px;border:1px solid rgba(34,211,238,.22);border-radius:12px;background:#04070f;overflow:hidden}
.terminal.show{display:block}
.term-bar{display:flex;align-items:center;gap:6px;padding:9px 12px;background:rgba(13,22,40,.92);border-bottom:1px solid rgba(34,211,238,.14)}
.term-bar i{width:9px;height:9px;border-radius:50%;background:#334155}
.term-bar i:nth-child(1){background:#f87171}
.term-bar i:nth-child(2){background:#fbbf24}
.term-bar i:nth-child(3){background:#34d399}
.term-bar span{margin-left:auto;font-family:var(--mono);font-size:10px;letter-spacing:.14em;color:#4b6382}
#log{
  height:280px;overflow-y:auto;padding:12px 14px;
  font-family:var(--mono);font-size:12px;line-height:1.75;white-space:pre-wrap;color:#9fe8ff;
  background:linear-gradient(180deg,rgba(34,211,238,.03),transparent);
}
#log::-webkit-scrollbar{width:8px}
#log::-webkit-scrollbar-thumb{background:rgba(34,211,238,.24);border-radius:99px}

.footer{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  margin-top:26px;padding-top:16px;border-top:1px solid rgba(120,170,255,.1);
  font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;color:#40536f;
}
.footer .ver{color:#4b6382}

@media (max-width:640px){
  body{padding:16px 12px 34px}
  .topbar{padding:14px;border-radius:16px}
  .brand h1{font-size:17px;letter-spacing:.12em}
  .brand .sub{font-size:10px}
  .stat .v{font-size:22px}
  .panel{padding:15px;border-radius:16px}
  .panel-meta{font-size:9.5px}
  .clock{display:none}
  table{min-width:560px;font-size:12px}
  thead th,tbody td{padding:9px 10px}
}
</style>
</head>
<body>
<div class="container">

  <header class="topbar">
    <div class="brand">
      <div class="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 13v-2M8 16V8M12 19V5M16 16V8M20 13v-2"/>
        </svg>
      </div>
      <div>
        <h1>KG <span>AUTO</span></h1>
        <div class="sub">
          <span>酷狗自动领取控制台</span><span class="dot"></span>
          <span>概念 VIP / 豪华 VIP / 金币任务</span>
        </div>
      </div>
    </div>
    <div class="top-actions">
      <span class="live"><i></i>AUTO ONLINE</span>
      <span class="clock" id="clock">--:--:-- CST</span>
      <a class="btn ghost" href="/login">扫码登录</a>
      <button class="btn ghost" id="keyBtn" title="管理密钥（ADMIN_KEY）：设置 / 更换 / 清除本机保存的值">密钥</button>
      <button class="btn ghost" id="refreshBtn">刷新状态</button>
    </div>
  </header>

  ${
    conceptEmpty && stdEmpty
      ? `<div class="notice">
           <svg class="n-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
           <span>尚未配置任何账号，请先 <a href="/login">扫码登录</a>（概念版 APP / 酷狗音乐 APP 各扫各的）。</div>`
      : ''
  }

  <!-- ── 总览 ── -->
  <section class="stats">
    <div class="stat cyan">
      <div class="k">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg>
        概念版账号
      </div>
      <div class="v">${conceptAccounts.length}<small>个</small></div>
      <div class="bar"><i style="width:${conceptEmpty ? 0 : 100}%"></i></div>
    </div>

    <div class="stat purple">
      <div class="k">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.4l6.1-.9z"/></svg>
        酷狗音乐账号
      </div>
      <div class="v">${stdAccounts.length}<small>个${stdFallback ? ' · 回退' : ''}</small></div>
      <div class="bar"><i style="width:${stdEmpty ? 0 : 100}%"></i></div>
    </div>

    <div class="stat green">
      <div class="k">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>
        今日金币
      </div>
      <div class="v">${fmtNum(coinTotal)}<small>币</small></div>
      <div class="bar"><i style="width:${coinPct}%"></i></div>
    </div>

    <div class="stat amber">
      <div class="k">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 10h16M7 10V7a5 5 0 0 1 10 0v3"/><rect x="4" y="10" width="16" height="10" rx="2"/></svg>
        概念版金币
      </div>
      <div class="v">${fmtNum(conceptBalance)}<small>≈${(conceptBalance / 10000).toFixed(2)} 元</small></div>
      <div class="bar"><i style="width:${Math.min(100, Math.round((conceptBalance / 10000) * 100))}%"></i></div>
    </div>

    <div class="stat cyan">
      <div class="k">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M9 15l2 2 4-4"/></svg>
        今日豪华 VIP
      </div>
      <div class="v">${coinDays}<small>/ ${coinTarget} 天</small></div>
      <div class="bar"><i style="width:${dayPct}%"></i></div>
    </div>
  </section>

  <!-- ── 金币任务 ── -->
  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">
        <span class="icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>
        </span>
        <div>
          <h2>金币任务</h2>
          <div class="panel-meta">每 10 分钟：概念版任务（00:00 起）+ 宝箱 1105 · 音乐侧 01:20 / 02:40 批次 · 每日兑 2 天豪华 VIP</div>
        </div>
      </div>
      <span class="badge cyan">FARM</span>
    </div>

    ${
      (coinRows || []).length === 0
        ? `<div class="empty">暂无账号，添加酷狗账号后自动开始刷币。</div>`
        : `<div class="meta">
             <span>日期 <b>${escapeHtml(coinState?.date || '—')}</b></span>
             <span>今日收益 <b class="gain">+${fmtNum(coinTotal)}</b></span>
             <span>概念版 <b>${fmtNum(conceptBalance)}</b> ≈${(conceptBalance / 10000).toFixed(2)} 元</span>
             <span>音乐 <b>${fmtNum(musicBalance)}</b> ≈${(musicBalance / 10000).toFixed(2)} 元</span>
             <span>今日兑换 <b>${coinDays}/${coinTarget}</b> 天</span>
             <span>宝箱 <b>${fmtNum(chestTotal)}</b> · 餐补 <b>${fmtNum(mealTotal)}</b></span>
           </div>
           <div class="table-wrap">
             <table>
               <thead>
                 <tr><th>账号</th><th>概念版金币</th><th>音乐金币</th><th>今日收益</th><th>今日兑换</th><th>宝箱 / 餐补</th><th>最近订单</th></tr>
               </thead>
               <tbody>${coinRowsHtml}</tbody>
             </table>
           </div>
           <p class="hint">
             两本账互不相通：<b>概念版金币</b>（手机概念版 APP 显示的那本，1 万 ≈ 1 元，可提现）与
             <b>音乐金币</b>（只能换豪华 VIP）。任务进度两边共享，Worker 让<b>概念版先刷</b>（每 10 分钟续跑，
             签到 / 听歌上报 / 福利中心 / 翻倍链 / 宝箱 1105，刷够 1w 停手），剩余额度再由音乐侧
             01:20 批次 A、02:40 批次 B、每 10 分钟宝箱 + 餐补继续吃，两边金币各进各的钱包。<br>
             音乐侧每日先兑 <b>3518</b>（5000 币），再兑 <b>3422 / 3408</b>（各 10000 币），够 2 天即止。
           </p>`
    }
  </section>

  <!-- ── 豪华 VIP ── -->
  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">
        <span class="icon purple">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8l4.2 3.2L12 5l4.8 6.2L21 8l-1.8 11H4.8z"/><path d="M7 19h10"/></svg>
        </span>
        <div>
          <h2>豪华 VIP</h2>
          <div class="panel-meta">每天 01:20 · 5 档任务攒 5000 币 · 金币自动补兑</div>
        </div>
      </div>
      <span class="badge purple">SVIP</span>
    </div>

    ${
      stdState
        ? `<div class="meta">
             <span>日期 <b>${escapeHtml(stdState.date)}</b></span>
             <span>已领取 <b class="gain">${stdClaimed}</b></span>
             <span>已领过 <b style="color:#93c5fd">${Math.max(0, stdSuccess - stdClaimed)}</b></span>
             <span>失败 <b style="color:#fda4af">${stdFail}</b></span>
             <span>账号数 <b>${stdTotal}</b></span>
           </div>
           <div class="table-wrap">
             <table>
               <thead>
                 <tr><th>账号</th><th>状态</th><th>今日进度</th><th>本次金币</th><th>订单号</th><th>说明</th></tr>
               </thead>
               <tbody>${stdRows}</tbody>
             </table>
           </div>
           ${stdState.source === 'concept' ? `<p class="hint">本次使用概念版账号池执行（未添加酷狗音乐专用账号时的自动回退）。</p>` : ''}`
        : `<div class="empty">暂无记录，等待首次定时执行或手动领取。</div>`
    }

    <div class="subhead">账号 · ${stdAccounts.length} 个${stdFallback ? '（回退概念版账号池）' : ''}</div>
    ${
      stdEmpty
        ? `<div class="empty">暂无专用账号，<a href="/login">用酷狗音乐 APP 扫码</a>添加；不添加时会自动复用概念版账号池。</div>`
        : `<div class="table-wrap">
             <table>
               <thead>
                 <tr><th>昵称</th><th>今日进度</th><th>上次状态</th><th>订单号</th><th>添加时间</th><th class="ta-r">操作</th></tr>
               </thead>
               <tbody>${stdAccountRows}</tbody>
             </table>
           </div>
           <p class="hint">${
             stdFallback
               ? '当前未添加酷狗音乐专用账号，上面这批即概念版账号（同一酷狗账号也能领豪华 VIP）。用酷狗音乐 APP 扫码后会自动切到独立账号池。'
               : '仅用于豪华 VIP（每日 5 档任务攒 5000 币兑换）。'
           }</p>`
    }
  </section>

  <!-- ── 概念版 ── -->
  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">
        <span class="icon orange">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M10 8.5l6 3.5-6 3.5z"/></svg>
        </span>
        <div>
          <h2>概念 VIP</h2>
          <div class="panel-meta">每天 01:10 · 听歌 1 天 + 广告 8 次</div>
        </div>
      </div>
      <span class="badge orange">CONCEPT</span>
    </div>

    ${
      conceptState
        ? `<div class="meta">
             <span>日期 <b>${escapeHtml(conceptState.date)}</b></span>
             <span>成功 <b class="gain">${conceptState.summary?.success ?? 0}</b></span>
             <span>失败 <b style="color:#fda4af">${conceptState.summary?.fail ?? 0}</b></span>
             <span>账号数 <b>${conceptState.summary?.total ?? 0}</b></span>
           </div>
           <div class="table-wrap">
             <table>
               <thead>
                 <tr><th>账号</th><th>状态</th><th>听歌领取</th><th>广告领取</th><th>VIP 到期</th></tr>
               </thead>
               <tbody>${conceptRows}</tbody>
             </table>
           </div>`
        : `<div class="empty">暂无记录，等待首次定时执行或手动触发。</div>`
    }

    <div class="subhead">账号 · ${conceptAccounts.length} 个</div>
    ${
      conceptEmpty
        ? `<div class="empty">暂无账号，<a href="/login">用概念版 APP 扫码</a>添加。</div>`
        : `<div class="table-wrap">
             <table>
               <thead>
                 <tr><th>昵称</th><th>VIP 到期</th><th>上次状态</th><th>添加时间</th><th class="ta-r">操作</th></tr>
               </thead>
               <tbody>${conceptAccountRows}</tbody>
             </table>
           </div>
           <p class="hint">仅用于概念版签到（听歌 1 天 + 广告 8 次）。</p>`
    }
  </section>

  <!-- ── 手动执行 ── -->
  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">
        <span class="icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10l3 2-3 2"/><path d="M12 14h5"/></svg>
        </span>
        <div>
          <h2>手动执行</h2>
          <div class="panel-meta">实时流式日志 · 多账号约需 1-4 分钟</div>
        </div>
      </div>
      <span class="badge cyan">CONSOLE</span>
    </div>

    <div class="actions">
      <button class="btn primary" data-run="concept" ${conceptEmpty ? 'disabled' : ''}>立即签到（概念版）</button>
      <button class="btn orange" data-run="std" ${stdEmpty && conceptEmpty ? 'disabled' : ''}>立即领取（豪华 VIP + 金币）</button>
      <a class="btn ghost" href="/login">扫码登录 / 添加账号</a>
    </div>

    <div class="terminal" id="terminal">
      <div class="term-bar"><i></i><i></i><i></i><span>RUN LOG</span></div>
      <div id="log"></div>
    </div>
  </section>

  <p class="footer">
    <span>KG AUTO · CLOUDFLARE WORKERS</span>
    <span class="ver">仅供个人学习使用</span>
  </p>
</div>

<script>${ADMIN_HELPER}
var termEl = document.getElementById('terminal');
var logEl = document.getElementById('log');

// ── 运行日志持久化 ──
// 每次执行的日志存到本机浏览器 localStorage，刷新后自动恢复并展开；
// 每段带北京时间戳，超过 3 天的自动清理，最多保留最近 30 段。
var LOG_KEY = 'kg_run_log_v1';
var LOG_TTL = 3 * 24 * 60 * 60 * 1000;
var logsArr = [];
var currentSeg = null;

function fmtLogTs(ts) {
  var d = new Date(ts + 8 * 3600 * 1000);
  var p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' +
    p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) + ' CST';
}
function logHeader(ts) { return '========== ' + fmtLogTs(ts) + ' =========='; }

function loadLogs() {
  try {
    var raw = localStorage.getItem(LOG_KEY);
    var arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) arr = [];
    var now = Date.now();
    return arr.filter(function (x) {
      return x && typeof x.ts === 'number' && typeof x.text === 'string' &&
        x.ts <= now + 60000 && (now - x.ts) <= LOG_TTL;
    });
  } catch (e) { return []; }
}
function saveLogs(arr) {
  try { localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-30))); } catch (e) {}
}
function renderAllLogs() {
  return logsArr.map(function (x) {
    return logHeader(x.ts) + '\\n' + x.text.replace(/\\n$/, '');
  }).join('\\n\\n');
}

// 页面加载即恢复上次日志（含清理过期段），并展开终端、滚动到底
logsArr = loadLogs();
saveLogs(logsArr);
if (logsArr.length) {
  logEl.textContent = renderAllLogs();
  termEl.classList.add('show');
  logEl.scrollTop = logEl.scrollHeight;
}

function appendLog(text) {
  termEl.classList.add('show');
  logEl.textContent += text + '\\n';
  logEl.scrollTop = logEl.scrollHeight;
  if (currentSeg) {
    currentSeg.text += text + '\\n';
    saveLogs(logsArr);
  }
}

document.getElementById('refreshBtn').onclick = function () { location.reload(); };

// ── 密钥（ADMIN_KEY）管理：设置 / 更换 / 清除 ──
var keyBtn = document.getElementById('keyBtn');
function paintKeyBtn() {
  if (!keyBtn) return;
  keyBtn.textContent = ADMIN_KEY ? '密钥 · 已设置' : '密钥';
  keyBtn.classList.toggle('on', !!ADMIN_KEY);
}
paintKeyBtn();
if (keyBtn) {
  keyBtn.onclick = function () {
    var tip = ADMIN_KEY
      ? '输入新的管理密钥（留空并确定 = 清除本机保存的值）：'
      : '输入管理密钥（ADMIN_KEY），只需一次，之后本机自动携带：';
    var input = prompt(tip, '');
    if (input === null) return;
    adminSaveKey(input);
    paintKeyBtn();
    if (!ADMIN_KEY) { alert('已清除本机保存的密钥，敏感操作会再次要求输入。'); return; }
    adminCheck().then(function (d) {
      if (d && d.required && d.ok) alert('密钥校验通过，已保存在本机浏览器。');
      else if (d && d.required) { alert('密钥不正确（服务端返回 401），请重新输入。'); }
      else alert('服务端未启用密钥门禁，本次输入已保存但不会生效。');
    });
  };
}
adminCheck().then(function (d) {
  if (d && d.required && ADMIN_KEY && !d.ok) {
    keyBtn && keyBtn.classList.remove('on');
    if (keyBtn) keyBtn.textContent = '密钥 · 已失效';
  }
});

function tickClock() {
  var el = document.getElementById('clock');
  if (!el) return;
  var d = new Date(Date.now() + 8 * 3600 * 1000);
  var p = function (n) { return String(n).padStart(2, '0'); };
  el.textContent = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) + ' CST';
}
tickClock();
setInterval(tickClock, 1000);

document.querySelectorAll('[data-del]').forEach(function (btn) {
  btn.onclick = async function () {
    var id = this.dataset.del;
    var kind = this.dataset.kind || 'concept';
    var name = this.dataset.name || '该账号';
    if (!confirm('确认删除账号「' + name + '」？\\n删除后 token 立即从存储移除，需重新扫码登录。')) return;
    this.disabled = true;
    this.textContent = '删除中...';
    try {
      var resp = await adminFetch('/api/accounts?type=' + kind, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id })
      });
      var data = await resp.json();
      if (!data.ok) throw new Error(data.error || '删除失败');
      location.reload();
    } catch (e) {
      this.disabled = false;
      this.textContent = '删除';
      alert('删除失败: ' + e.message);
    }
  };
});

document.querySelectorAll('[data-run]').forEach(function (btn) {
  btn.onclick = async function () {
    var type = this.dataset.run;
    var others = document.querySelectorAll('[data-run]');
    others.forEach(function (b) { b.disabled = true; });
    // 新建一段日志（不清空历史），实时写入本地存储
    currentSeg = { ts: Date.now(), text: '' };
    logsArr.push(currentSeg);
    if (logsArr.length > 30) { logsArr = logsArr.slice(-30); }
    saveLogs(logsArr);
    termEl.classList.add('show');
    logEl.textContent += (logEl.textContent ? '\\n\\n' : '') + logHeader(currentSeg.ts) + '\\n';
    appendLog(type === 'std'
      ? '触发豪华 VIP 领取 + 金币任务（约 1-3 分钟）...'
      : '触发概念版签到（多账号约需 1-4 分钟）...');
    try {
      var resp = await adminFetch('/api/checkin?type=' + type, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      if (!resp.ok) {
        var errData = await resp.json().catch(function () { return {}; });
        throw new Error(errData.error || ('HTTP ' + resp.status));
      }
      var reader = resp.body.getReader();
      var decoder = new TextDecoder();
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        appendLog(decoder.decode(chunk.value, { stream: true }));
      }
      appendLog('--- 完成（日志已保存，刷新后仍在），3 秒后刷新状态 ---');
      setTimeout(function () { location.reload(); }, 3000);
    } catch (e) {
      appendLog('请求失败: ' + e.message);
      others.forEach(function (b) { b.disabled = false; });
    }
  };
});
</script>
</body>
</html>`;
}

/* ─────────────── 扫码登录页 ─────────────── */

export function loginPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="theme-color" content="#05070d" />
<title>扫码登录 · KG AUTO</title>
<style>
:root{
  --bg:#04060c;--line:rgba(86,160,255,.16);--txt:#e6f0ff;--muted:#8ba3c7;--dim:#5b7095;
  --cyan:#22d3ee;--blue:#4f8cff;--purple:#a78bfa;--green:#34d399;--orange:#fb923c;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
}
*{margin:0;padding:0;box-sizing:border-box}
body{
  min-height:100vh;padding:28px 18px 40px;color:var(--txt);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
  background:
    radial-gradient(820px 480px at 12% -10%,rgba(34,211,238,.18),transparent 62%),
    radial-gradient(760px 460px at 90% -6%,rgba(167,139,250,.16),transparent 62%),
    radial-gradient(700px 560px at 50% 112%,rgba(59,130,246,.13),transparent 64%),
    var(--bg);
  display:flex;justify-content:center;
}
body::before{
  content:"";position:fixed;inset:0;z-index:0;pointer-events:none;
  background-image:
    linear-gradient(rgba(120,180,255,.055) 1px,transparent 1px),
    linear-gradient(90deg,rgba(120,180,255,.055) 1px,transparent 1px);
  background-size:46px 46px;
  -webkit-mask-image:radial-gradient(ellipse at 50% 0%,#000 24%,transparent 76%);
  mask-image:radial-gradient(ellipse at 50% 0%,#000 24%,transparent 76%);
}
body::after{content:"";position:fixed;inset:0;z-index:0;pointer-events:none;background:radial-gradient(ellipse at 50% 0%,transparent 55%,rgba(0,0,0,.55) 100%)}
.wrap{position:relative;z-index:1;max-width:960px;width:100%;margin-top:8px}
.head{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:22px;padding:16px 20px;border:1px solid var(--line);border-radius:18px;background:linear-gradient(180deg,rgba(18,30,54,.86),rgba(7,12,24,.78));backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.head-left{display:flex;align-items:center;gap:14px}
.logo{width:42px;height:42px;flex:none;display:grid;place-items:center;clip-path:polygon(50% 0,93% 25%,93% 75%,50% 100%,7% 75%,7% 25%);background:linear-gradient(150deg,#22d3ee,#2563eb 55%,#7c3aed);box-shadow:0 0 24px rgba(34,211,238,.45)}
.logo svg{width:22px;height:22px;color:#041018}
.head h1{font-size:19px;letter-spacing:.14em;font-weight:800;background:linear-gradient(90deg,#f2fbff,#7dd3fc 42%,#a78bfa);-webkit-background-clip:text;background-clip:text;color:transparent}
.head p{margin-top:5px;font-family:var(--mono);font-size:10.5px;letter-spacing:.05em;color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
.card{position:relative;overflow:hidden;padding:22px;border:1px solid var(--line);border-radius:18px;background:linear-gradient(180deg,rgba(16,27,50,.82),rgba(6,10,20,.9));backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);text-align:center}
.card::before{content:"";position:absolute;left:0;right:0;top:0;height:1px;background:linear-gradient(90deg,transparent,rgba(34,211,238,.75),rgba(167,139,250,.5),transparent)}
.card.std::before{background:linear-gradient(90deg,transparent,rgba(251,146,60,.8),rgba(251,191,36,.5),transparent)}
.card h2{font-size:15px;font-weight:700;letter-spacing:.04em;margin-bottom:7px;display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap}
.card .desc{color:var(--muted);font-size:12px;line-height:1.7;margin-bottom:16px}
.tag{font-family:var(--mono);font-size:10px;font-weight:700;letter-spacing:.12em;padding:3px 9px;border-radius:999px;border:1px solid;background:rgba(34,211,238,.09);color:#67e8f9;border-color:rgba(34,211,238,.4)}
.tag.std{background:rgba(251,146,60,.09);color:#fdba74;border-color:rgba(251,146,60,.4)}
.qr-frame{position:relative;display:inline-flex;padding:9px;border-radius:16px;border:1px solid rgba(34,211,238,.28);background:linear-gradient(150deg,rgba(34,211,238,.16),rgba(79,140,255,.06));animation:frameGlow 3.8s ease-in-out infinite}
.card.std .qr-frame{border-color:rgba(251,146,60,.28);background:linear-gradient(150deg,rgba(251,146,60,.14),rgba(251,191,36,.05));animation-name:frameGlowOrange}
.qr-frame::before,.qr-frame::after{content:"";position:absolute;width:18px;height:18px;border:2px solid rgba(34,211,238,.75);pointer-events:none;z-index:2}
.qr-frame::before{left:-1px;top:-1px;border-right:none;border-bottom:none;border-radius:7px 0 0 0}
.qr-frame::after{right:-1px;bottom:-1px;border-left:none;border-top:none;border-radius:0 0 7px 0}
.card.std .qr-frame::before,.card.std .qr-frame::after{border-color:rgba(251,146,60,.8)}
@keyframes frameGlow{0%,100%{box-shadow:0 0 34px -20px rgba(34,211,238,.55)}50%{box-shadow:0 0 50px -16px rgba(34,211,238,.9)}}
@keyframes frameGlowOrange{0%,100%{box-shadow:0 0 34px -20px rgba(251,146,60,.5)}50%{box-shadow:0 0 50px -16px rgba(251,146,60,.85)}}
.qrbox{position:relative;overflow:hidden;background:#fff;border-radius:11px;padding:14px;display:inline-flex;align-items:center;justify-content:center;min-height:212px;min-width:212px}
.qrbox svg{width:184px;height:184px;display:block}
.qrbox .placeholder{color:#64748b;font-size:12px;font-family:var(--mono);letter-spacing:.06em}
.status{margin-top:14px;font-family:var(--mono);font-size:11.5px;font-weight:600;min-height:20px;letter-spacing:.02em}
.ok{color:#6ee7b7}.err{color:#fda4af}.muted{color:var(--muted)}
.btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;margin-top:14px;padding:9px 18px;border:1px solid transparent;border-radius:10px;font-family:inherit;font-size:13px;font-weight:600;line-height:1;cursor:pointer;transition:transform .18s ease,filter .18s ease,background .18s ease,border-color .18s ease}
.btn.primary{background:linear-gradient(135deg,#0891b2,#2563eb);color:#f0fdff;box-shadow:0 10px 26px -14px rgba(34,211,238,.9)}
.btn.primary:hover{filter:brightness(1.12);transform:translateY(-1px)}
.btn.orange{background:linear-gradient(135deg,#c2410c,#f59e0b);color:#fff7ed;box-shadow:0 10px 26px -14px rgba(251,146,60,.9)}
.btn.orange:hover{filter:brightness(1.12);transform:translateY(-1px)}
.btn:disabled{opacity:.38;cursor:not-allowed;transform:none;filter:none;box-shadow:none}
.btn.ghost{background:rgba(120,170,255,.06);border-color:rgba(120,170,255,.22);color:#cfe0f7}
.btn.ghost:hover{background:rgba(120,170,255,.13);border-color:rgba(120,170,255,.42)}
.foot{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:24px;padding-top:16px;border-top:1px solid rgba(120,170,255,.1);font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;color:#40536f}
.foot a{color:#67e8f9;text-decoration:none}
.foot a:hover{text-decoration:underline}
@media (max-width:640px){
  body{padding:16px 12px 32px}
  .head{padding:14px;border-radius:16px}
  .head h1{font-size:16px}
  .card{padding:18px;border-radius:16px}
  .qrbox{min-height:190px;min-width:190px}
  .qrbox svg{width:166px;height:166px}
}
</style>
</head>
<body>
<div class="wrap">
  <header class="head">
    <div class="head-left">
      <div class="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 13v-2M8 16V8M12 19V5M16 16V8M20 13v-2"/>
        </svg>
      </div>
      <div>
        <h1>SCAN TO LINK</h1>
        <p>两个客户端分别扫码 · 落到两套独立账号池 · 二维码有效期约 2 分钟</p>
      </div>
    </div>
    <a class="btn ghost" href="/">返回控制台</a>
  </header>

  <div class="cards">
    <div class="card">
      <h2><span class="tag">CONCEPT</span>概念 VIP 签到</h2>
      <p class="desc">请用「酷狗概念版 APP」扫描<br/>每天领 1 天概念 VIP（听歌 + 广告任务）</p>
      <div class="qr-frame">
        <div class="qrbox" id="qrbox-concept"><span class="placeholder">正在生成二维码...</span></div>
      </div>
      <div class="status muted" id="status-concept"></div>
      <div><button class="btn primary" id="gen-concept">重新生成</button></div>
    </div>

    <div class="card std">
      <h2><span class="tag std">SVIP</span>酷狗音乐豪华 VIP</h2>
      <p class="desc">请用「酷狗音乐 APP」扫描<br/>每天做 5 档任务攒 5000 币换 1 天豪华 VIP</p>
      <div class="qr-frame">
        <div class="qrbox" id="qrbox-std"><span class="placeholder">正在生成二维码...</span></div>
      </div>
      <div class="status muted" id="status-std"></div>
      <div><button class="btn orange" id="gen-std">重新生成</button></div>
    </div>
  </div>

  <p class="foot"><span>KG AUTO · CLOUDFLARE WORKERS</span><span>·</span><a href="/">返回状态页</a></p>
</div>
<script>${ADMIN_HELPER}
function initCard(type, appName) {
  var box = document.getElementById('qrbox-' + type);
  var statusEl = document.getElementById('status-' + type);
  var genBtn = document.getElementById('gen-' + type);
  var currentKey = '';
  var polling = null;
  var elapsed = 0;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status ' + (cls || 'muted');
  }

  function stopPolling() {
    if (polling) { clearInterval(polling); polling = null; }
  }

  async function gen() {
    stopPolling();
    currentKey = '';
    elapsed = 0;
    genBtn.disabled = true;
    box.innerHTML = '<span class="placeholder">生成中...</span>';
    setStatus('正在向酷狗申请二维码...', 'muted');
    try {
      var resp = await adminFetch('/api/qr?type=' + type, { method: 'POST' });
      var data = await resp.json();
      if (!data.ok) throw new Error(data.error || '生成失败');
      currentKey = data.key;
      box.innerHTML = data.svg;
      setStatus('请用「' + appName + '」扫码', 'muted');
      genBtn.disabled = false;
      poll();
    } catch (e) {
      box.innerHTML = '<span class="placeholder">生成失败</span>';
      setStatus('二维码生成失败: ' + e.message, 'err');
      genBtn.disabled = false;
    }
  }

  function poll() {
    stopPolling();
    polling = setInterval(async function () {
      if (!currentKey) return;
      elapsed += 2;
      if (elapsed > 115) {
        stopPolling();
        setStatus('❌ 二维码已过期，请点击重新生成', 'err');
        return;
      }
      try {
        var resp = await fetch('/api/qr/status?type=' + type + '&key=' + encodeURIComponent(currentKey));
        var data = await resp.json();
        if (data.status === 4) {
          stopPolling();
          setStatus('✅ 登录成功！账号已保存，3 秒后返回...', 'ok');
          setTimeout(function () { location.href = '/'; }, 3000);
        } else if (data.status === 0) {
          stopPolling();
          setStatus('❌ 二维码已过期，请点击重新生成', 'err');
        } else if (data.status === 2) {
          setStatus('已扫码，请在手机上点击确认...', 'muted');
        } else if (data.status === -1) {
          stopPolling();
          setStatus('❌ ' + (data.error || '查询失败，请重新生成'), 'err');
        } else {
          setStatus('等待扫码... (' + elapsed + 's)', 'muted');
        }
      } catch (e) {
        setStatus('轮询失败，重试中...', 'err');
      }
    }, 2000);
  }

  genBtn.onclick = gen;
  gen();
}

initCard('concept', '酷狗概念版 APP');
initCard('std', '酷狗音乐 APP');
</script>
</body>
</html>`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts) {
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return '—';
  }
}
