#!/usr/bin/env node
/**
 * qa/redgreen.mjs — 紅綠對比驗證
 *
 * 目的：證明 QA 清單裡的項目真的能抓到它該抓的 bug。
 * 做法：把 web/src  checkout 到「修復之前」的 revision、重新 build、跑 QA，
 *       確認對應項目是紅燈；再回到 HEAD 跑一次，確認轉綠。
 *
 * 用法： node qa/redgreen.mjs
 *
 * 注意：這個腳本會暫時改寫 web/src/（只限這個目錄），結束時一律還原成 HEAD。
 *       執行前請確認 web/src 沒有未提交的修改。
 */

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB = join(ROOT, 'web');

// 每個 revision 跑哪些項目、以及「在這一點應該看到紅燈」的清單
const RUNS = [
  {
    rev: 'cf14e7e',
    note: 'drawer 引入、雙重綁定尚未修（5dc378a 之前）',
    only: ['QA-02', 'QA-03', 'QA-14'],
    expectRed: ['QA-02', 'QA-03'],
  },
  {
    rev: 'e28ff05~1',
    note: '隨機 guest name 尚未修（e28ff05 之前）',
    only: ['QA-14', 'QA-15', 'QA-16', 'QA-17', 'QA-18', 'QA-19'],
    // QA-17（設定名稱後送訊）與 QA-19（markdown/sanitize）在舊版也是綠燈：
    // 前者舊代碼同樣處理顯式命名，後者 4ca7a96 早已引入。這兩項是覆蓋檢查，不是回歸檢查。
    expectRed: ['QA-14', 'QA-15', 'QA-16', 'QA-18'],
  },
  {
    rev: 'HEAD',
    note: 'HEAD — drawer 修復（含 P0/P1/P3）皆已 landing',
    only: ['QA-02', 'QA-03', 'QA-14', 'QA-15', 'QA-16', 'QA-17', 'QA-18', 'QA-19'],
    expectRed: [],
  },
];

function git(args, opts = {}) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return (r.stdout ?? '').trim();
}

// `git checkout <rev> -- web/src` overwrites the working tree; uncommitted changes
// there would be silently lost (finally only restores HEAD). Refuse to start dirty.
const dirty = git(['status', '--porcelain', 'web/src']);
if (dirty) {
  console.error('[abort] web/src 有未提交修改，會被本腳本覆蓋：');
  console.error(dirty);
  console.error('請先 commit 或 stash 再執行。');
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function parseResults(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(QA-\d+)\s+(✓ PASS|✗ FAIL|– SKIP)/);
    if (m) map.set(m[1], m[2].includes('PASS') ? 'PASS' : m[2].includes('SKIP') ? 'SKIP' : 'FAIL');
  }
  return map;
}

function restoreHead() {
  try {
    git(['checkout', 'HEAD', '--', 'web/src']);
    console.log('[restore] web/src 已還原為 HEAD');
  } catch (e) {
    console.error(`[restore] 失敗：${e.message}`);
    console.error('請手動執行： git checkout HEAD -- web/src');
  }
}

const collected = new Map(); // rev -> Map(id -> status)
let problems = 0;

try {
  for (const r of RUNS) {
    console.log('');
    console.log('═'.repeat(80));
    console.log(`▶ ${r.rev} — ${r.note}`);
    console.log('═'.repeat(80));

    git(['checkout', r.rev, '--', 'web/src']);
    console.log(`[checkout] web/src → ${r.rev}`);

    const build = run(process.execPath, [join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: WEB });
    if (build.status !== 0) {
      console.log(`[build] 失敗：\n${build.out.split('\n').slice(-12).join('\n')}`);
      collected.set(r.rev, new Map());
      continue;
    }
    console.log('[build] ok');

    const args = [join(ROOT, 'qa', 'drawer-qa.mjs')];
    if (r.only) args.push(`--only=${r.only.join(',')}`);
    const qa = run(process.execPath, args);

    const logPath = join(ROOT, 'qa', `_redgreen-${r.rev.replace(/[~]/g, '_')}.log`);
    writeFileSync(logPath, qa.out);
    process.stdout.write(qa.out);
    console.log(`[log] ${logPath}`);

    const parsed = parseResults(qa.out);
    collected.set(r.rev, parsed);

    // 驗證「該紅的紅了、該綠的綠了」
    for (const id of r.expectRed) {
      const got = parsed.get(id);
      if (got !== 'FAIL') {
        console.log(`  !! ${id} 預期在 ${r.rev} 是紅燈，實際 ${got ?? '(未執行)'}`);
        problems++;
      }
    }
    for (const [id, got] of parsed) {
      if (!r.expectRed.includes(id) && got === 'FAIL') {
        console.log(`  ?? ${id} 在 ${r.rev} 預期綠燈，實際紅燈`);
      }
    }
  }
} finally {
  restoreHead();
  // 還原後重新 build，讓本地 dist 回到 HEAD 的狀態
  const build = run(process.execPath, [join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: WEB });
  console.log(`[restore-build] ${build.status === 0 ? 'ok' : '失敗'}`);
}

// 彙總表
console.log('');
console.log('═'.repeat(80));
console.log('  紅綠對比彙總');
console.log('═'.repeat(80));
const allIds = [...new Set([...collected.values()].flatMap((m) => [...m.keys()]))].sort((a, b) =>
  a.localeCompare(b, 'en', { numeric: true }),
);
const revs = RUNS.map((r) => r.rev);
const head = collected.get('HEAD') ?? new Map();
console.log(`  ${'ID'.padEnd(8)} ${revs.map((v) => v.padEnd(14)).join('')} 判定`);
for (const id of allIds) {
  const cells = revs.map((rev) => {
    const s = collected.get(rev)?.get(id);
    if (!s) return '—'.padEnd(14);
    const arrow = s === 'FAIL' ? '🔴' : s === 'PASS' ? '🟢' : '⚪';
    return `${arrow} ${s}`.padEnd(14);
  });
  const before = cells.slice(0, -1).map((c) => c.trim()).filter((c) => c && c !== '—');
  const headStatus = head.get(id);
  const wasRed = before.some((c) => c.startsWith('🔴'));
  let verdict = '';
  if (!headStatus || headStatus === 'SKIP') verdict = '未執行（被 filter 排除）';
  else if (wasRed && headStatus === 'PASS') verdict = '紅 → 綠 ✓（修復有效）';
  else if (!wasRed && headStatus === 'PASS') verdict = '綠（無回歸）';
  else verdict = '仍紅燈（待修）';
  console.log(`  ${id.padEnd(8)} ${cells.join('')}${verdict}`);
}
console.log('═'.repeat(80));
console.log(problems === 0 ? '所有預期紅燈都如期亮起。' : `有 ${problems} 項與預期不符，詳見上方 !! 標記。`);
process.exit(problems === 0 ? 0 : 1);
