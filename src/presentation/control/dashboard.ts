import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ControlService } from '../../application/control/service.js';
import type { RuntimeService } from '../../application/runtime/service.js';
import type { ExplorerSnapshot } from '../../domain/explorer/model.js';

type Report = Awaited<ReturnType<ControlService['report']>>;

const esc = (v: unknown) =>
  String(v ?? '—').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );

function escapeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function loadExplorerAssets(): { js: string; css: string } | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const uiDir = join(here, '..', '..', 'explorer-ui');
    return {
      js: readFileSync(join(uiDir, 'bundle.js'), 'utf8'),
      css: readFileSync(join(uiDir, 'bundle.css'), 'utf8'),
    };
  } catch {
    return null;
  }
}

export function renderExplorerDashboard(snapshot: ExplorerSnapshot, reviewToken?: string): string {
  const assets = loadExplorerAssets();
  const safeJson = escapeJsonForInlineScript(snapshot);
  const projectEsc = esc(snapshot.project);

  if (!assets) {
    const control = snapshot.control as Report;
    const runtime = snapshot.runtime as Awaited<ReturnType<RuntimeService['report']>>;
    return renderDashboard(control, runtime);
  }

  // Fallback semantic headings keep plain HTML greps ("Agent control", "Native runtime") working
  // even without JavaScript execution; React mounts cleanly inside #kyncode-explorer-root.
  const controlSummary = snapshot.control as Report;
  const runtimeSummary = snapshot.runtime as Awaited<ReturnType<RuntimeService['report']>>;
  const fallbackMarkup = `<div class="fallback-only" style="padding:24px;font-family:system-ui,sans-serif"><h1>Agent control</h1><p>${projectEsc} · ${esc(controlSummary.total)} contracts</p><h2>Native runtime</h2><p>${esc(runtimeSummary.bindings.length)} bindings</p></div>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src ${snapshot.liveMode ? "'self'" : "'none'"};">
<title>KynCode Project Explorer · ${projectEsc}</title>
<style>${assets.css.replace(/<\/style/gi, '<\\/style')}</style>
</head>
<body>
<div id="kyncode-explorer-root">${fallbackMarkup}</div>
<script>window.__KYNCODE_EXPLORER_DATA__ = ${safeJson};${reviewToken ? `window.__KYNCODE_REVIEW_TOKEN__ = ${escapeJsonForInlineScript(reviewToken)};` : ''}</script>
<script>${assets.js.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
}

export function renderDashboard(
  report: Report,
  runtime?: Awaited<ReturnType<RuntimeService['report']>>
): string {
  const active = report.contracts.filter((c) => c.status === 'running').length;
  const blocked = report.contracts.filter(
    (c) => c.auditUnavailable || (c.audit?.blockers.length ?? 0) > 0
  ).length;
  const conflicts = report.contracts.filter((c) => c.conflicts.length > 0).length;
  const rows = report.contracts
    .map(
      (c) =>
        `<tr><td><code>${esc(c.id.slice(0, 8))}</code><small>${esc(c.agent)} · attempt ${esc(c.attempt)}</small></td><td><span class="status ${c.status === 'completed' ? 'ok' : c.status === 'running' ? 'live' : 'neutral'}">${esc(c.status)}</span></td><td>${c.usage.tracked ? esc(c.usage.tokens.toLocaleString('en-US')) + ' tokens<br><small>$' + esc((c.usage.costMicros / 1e6).toFixed(4)) + ' reported</small>' : '<span class="muted">Not budgeted</span>'}</td><td>${esc(c.auditUnavailable ? 'Unavailable' : c.audit ? (c.audit.ready ? 'Ready' : c.audit.blockers.join(' · ')) : c.evidenceState === 'stale' ? 'Completion evidence stale' : c.evidenceState === 'current' ? 'Completion evidence current' : 'Historical / other worktree')}</td><td>${c.conflicts.length}</td></tr>`
    )
    .join('');
  const runtimeRows = (runtime?.bindings ?? [])
    .map(
      (b) =>
        `<tr><td><strong>${esc(b.provider)}</strong><small>${esc(b.id.slice(0, 8))} · attempt ${b.attempt}</small></td><td>${b.allowed}</td><td>${b.denied}<small>${b.reviewRequired} review blocks</small></td><td>${b.observedPosts}</td><td><span class="status ${b.unmatched ? 'warning' : 'neutral'}">${b.unmatched}</span></td><td>${b.reviews.filter((r) => r.signed).length}/${b.reviews.length}<small>historical signatures</small></td><td>${esc(b.status)}</td></tr>`
    )
    .join('');
  const runtimePanel = `<section class="panel runtime"><h2>Native runtime</h2><p class="muted compact">Observed hook events and signed approvals. Counts do not prove complete tool coverage.</p><div class="scroll"><table><thead><tr><th>Binding</th><th>Allowed</th><th>Denied</th><th>Matched post</th><th>Unmatched</th><th>Signed reviews</th><th>Harness</th></tr></thead><tbody>${runtimeRows || '<tr><td colspan="7">No native runtime bindings. Use kyn runtime bind to configure one.</td></tr>'}</tbody></table></div></section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>KynCode · Agent Control</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f6f7f9;color:#17212e;font:15px/1.5 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:32px 24px 56px}header{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid #e0e4e9;padding-bottom:20px}.brand{font-weight:760;letter-spacing:-.04em;font-size:23px}.muted,small{color:#536477}small{display:block;font-size:12px;margin-top:5px}h1{font-size:30px;letter-spacing:-.04em;margin:30px 0 4px}p{margin:0 0 24px}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:24px 0}.metric,.panel{background:white;border:1px solid #e0e4e9;border-radius:10px;padding:20px}.metric b{display:block;font-size:32px;letter-spacing:-.05em;margin-top:10px;font-variant-numeric:tabular-nums}h2{font-size:18px;margin:0 0 16px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;min-width:690px;text-align:left}th{font-weight:600;color:#536477;font-size:12px}td,th{padding:13px 12px;border-bottom:1px solid #e8ebef;vertical-align:top}td{font-size:13px}tr:last-child td{border-bottom:0}.status{display:inline-block;font-weight:600;padding:4px 8px;border-radius:6px}.ok{background:#e4f4e9;color:#14613a}.live{background:#e7eefb;color:#264d8b}.neutral{background:#eef0f3;color:#4a5868}.warning{background:#fce9d4;color:#884b11}.runtime{margin-top:16px}.compact{margin-bottom:12px;font-size:13px}footer{color:#536477;font-size:12px;padding-top:18px}code{font:13px ui-monospace,monospace}@media(max-width:600px){main{padding:20px 14px}header{align-items:flex-start;flex-direction:column}.metric,.panel{padding:14px}}
  </style></head><body><main><header><div class="brand">KynCode</div><span class="muted">Local control · ${esc(report.generatedAt)}</span></header><h1>Agent control</h1><p class="muted">Contract status, reported usage and delivery readiness in this Git clone.</p><section class="metrics" aria-label="Summary"><div class="metric">Contracts<b>${report.total}</b></div><div class="metric">Running<b>${active}</b></div><div class="metric">Blocked in this worktree<b>${blocked}</b></div><div class="metric">Potential conflicts<b>${conflicts}</b></div></section><section class="panel"><h2>Agent contracts</h2><div class="scroll"><table><thead><tr><th>Contract</th><th>Status</th><th>Usage</th><th>Delivery review</th><th>Overlaps</th></tr></thead><tbody>${rows || '<tr><td colspan="5">No contracts yet. Create one using kyn contract create.</td></tr>'}</tbody></table></div></section>${runtimePanel}<footer>Snapshot report, not continuous monitoring. Usage is self-reported; conflicts are potential write-scope overlaps. No external requests or live agent execution.</footer></main></body></html>`;
}
