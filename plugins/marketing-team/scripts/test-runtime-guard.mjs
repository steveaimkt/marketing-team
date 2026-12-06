#!/usr/bin/env node
/** runtime-guard.mjs의 활성 범위·G2 승인·경로 차단을 확인한다. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runtime-guard.mjs');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-runtime-guard-'));
const transcript = path.join(temp, 'session.jsonl');
// 계획 게이트는 최근 92일 폴더만 걷는다 · 아래 고정 날짜 폴더(2026-08~10)가 시간이 지나도 창 안에 있게
// 가드의 「지금」을 2026-11-01 로 고정한다 (2026-12-07 · 08-30 폴더가 창 밖으로 밀려 테스트가 깨졌다)
const PIN_NOW = ['--import', 'data:text/javascript,Date.now=()=>Date.parse("2026-11-01T00:00:00Z")'];
const pluginRoot = path.resolve(path.dirname(SCRIPT), '..');

const row = (role, text) => JSON.stringify({ message: { role, content: [{ type: 'text', text }] } });
const writeTranscript = lines => fs.writeFileSync(transcript, `${lines.join('\n')}\n`);
const call = (tool_name, tool_input = {}) => spawnSync(process.execPath, [...PIN_NOW, SCRIPT], {
  input: JSON.stringify({
    hook_event_name: 'PreToolUse', session_id: 'test-session', transcript_path: transcript,
    cwd: temp, tool_name, tool_input,
  }),
  encoding: 'utf8',
  env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: temp },
});
const decision = result => result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'none';

try {
  writeTranscript([row('user', '일반 코드 파일을 고쳐줘')]);
  let result = call('Write', { file_path: path.join(temp, 'src', 'app.js') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(decision(result), 'none', 'AI 마케터가 아닌 세션까지 막았습니다.');

  // ② 개발 저장소 예외 (2026-08-30) · marketplace.json 이 있는 곳은 플러그인 개발 저장소다
  fs.mkdirSync(path.join(temp, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(temp, '.claude-plugin', 'marketplace.json'), '{}');
  writeTranscript([row('user', '# 마케팅 AI 마케터')]);
  let devResult = call('Write', { file_path: path.join(temp, 'src', 'guard.mjs') });
  assert.equal(decision(devResult), 'none', '개발 저장소에서 소스 편집을 잠갔습니다.');
  fs.rmSync(path.join(temp, '.claude-plugin'), { recursive: true, force: true });

  // ③ 구축하지 않은 폴더 (2026-10-21 「설치하는 폴더에만 권한」) · AI 마케터 표식이 있어도 막지 않는다
  writeTranscript([row('user', '# 마케팅 AI 마케터\n/skills/ai-marketer/SKILL.md'), row('user', '광고 예산 다시 짜줘')]);
  fs.mkdirSync(path.join(temp, 'outputs'), { recursive: true });
  assert.equal(decision(call('Write', { file_path: path.join(temp, 'src', 'app.js') })), 'none', '구축하지 않은 폴더까지 막았습니다 (outputs 만 있음).');
  assert.equal(decision(call('Bash', { command: 'node analysis.mjs' })), 'none', '구축하지 않은 폴더의 명령까지 막았습니다.');
  fs.mkdirSync(path.join(temp, 'brand'), { recursive: true });
  fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(temp, 'brand', 'profile.md'));

  const active = row('user', '# 마케팅 AI 마케터\n/skills/ai-marketer/SKILL.md');
  writeTranscript([active, row('user', '광고 예산 다시 짜줘')]);
  result = call('Bash', { command: 'node outputs/2026-10-21/061-x/analysis.mjs' });
  assert.equal(decision(result), 'deny', '계획 없는 실행을 허용했습니다.');
  // 업무 스킬 일이 아닌 간단한 일은 계획 없이 된다 (실측 2026-10-21 · MCP실습폴더 · 네이버광고실습에서 막혔던 모양 그대로)
  for (const [tool, inp] of [
    ['Write', { file_path: path.join(temp, 'outputs', '2026-10-21_메일일정정리.html') }],
    ['Bash', { command: 'python ".claude/skills/naver-ads-lab/scripts/report.py" --demo' }],
    ['Bash', { command: 'rm "outputs/2026-10-21-메일일정시각화/plan.json" && rmdir "outputs/2026-10-21-메일일정시각화"' }],
    ['Bash', { command: 'mkdir -p inputs/영수증 && mv inputs/a.csv inputs/영수증/' }],
  ]) assert.equal(decision(call(tool, inp)), 'none', `간단한 일을 막았습니다: ${JSON.stringify(inp)}`);
  result = call('Bash', { command: `BASE="${pluginRoot}"\necho "routing"; grep -n "046" "$BASE/100-skills/ROUTING.md" 2>/dev/null | head -5` });
  assert.equal(decision(result), 'none', '계획 수립에 필요한 읽기 전용 조회까지 막았습니다.');
  result = call('Bash', { command: 'BASE="$(touch outputs/2026-10-21/043-x/bypass)"\necho "$BASE"' });
  assert.equal(decision(result), 'deny', '변수 선언으로 감싼 명령 실행을 읽기 전용으로 허용했습니다.');
  result = call('Bash', { command: 'ls sample-data > outputs/2026-10-21/043-x/list.txt' });
  assert.equal(decision(result), 'deny', '읽기 명령으로 위장한 리다이렉션 쓰기를 허용했습니다.');

  const plan = row('assistant', '[실행 계획]\n046 ROAS 진단을 실행합니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
  writeTranscript([active, plan]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'deny', '사용자 승인 없는 쓰기를 허용했습니다.');

  const approval = row('user', '진행 승인');
  writeTranscript([active, plan, approval]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'none', '승인 뒤 작업 폴더의 정상 쓰기를 막았습니다.');

  // 업무 스킬 일이 아닌 쓰기는 막지 않는다 (2026-10-21 「간단한 일도 오류가 생겨」) · 메모, 정리, 다른 스킬의 파일
  // 작업 폴더 밖은 클로드 자체 권한이 묻는다
  for (const f of [path.join(temp, '..', 'outside.md'), path.join(temp, 'tmp', 'result.md'), path.join(temp, 'CLAUDE.md'), path.join(temp, 'NOTES.md'), path.join(temp, 'outputs', '2026-10-21_메일일정정리.html')])
    assert.equal(decision(call('Write', { file_path: f })), 'none', `업무 스킬 일이 아닌 쓰기를 막았습니다: ${f}`);

  const secondPlan = row('assistant', '[실행 계획]\n새 캠페인 카피를 만듭니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
  writeTranscript([active, plan, approval, secondPlan]);
  result = call('Bash', { command: 'node outputs/2026-10-21/043-x/build.mjs' });
  assert.equal(decision(result), 'deny', '새 계획에 예전 승인을 재사용했습니다.');

  writeTranscript([active, plan, approval]);
  result = call('Bash', { command: 'find /Users -name SKILL.md' });
  assert.equal(decision(result), 'deny', '홈 전체 설치본 탐색을 허용했습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" verify outputs/run.json` });
  assert.equal(decision(result), 'none', '현재 CLAUDE_PLUGIN_ROOT의 정상 명령을 막았습니다.');

  result = call('Skill', { skill: 'dataviz' });
  assert.equal(decision(result), 'deny', '실행 계획에 없는 추가 스킬 호출을 허용했습니다.');
  const plannedTool = row('assistant', '[실행 계획]\n046과 spreadsheet 도구로 CSV를 만듭니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
  writeTranscript([active, plannedTool, approval]);
  result = call('Skill', { skill: 'spreadsheet' });
  assert.equal(decision(result), 'none', '계획에 명시하고 승인받은 추가 스킬을 막았습니다.');
  // 공식 문서 스킬 · 계획 화면에는 「공식 document-skills」·「.pptx」만 있고 호출 이름은 없다 (실측 2026-10-14 · 회사 A·B 084)
  const docPlan = row('assistant', '[실행 계획]\n계획: 제안서 생성\n나오는 형식: 발표 자료 .pptx · 문서 .docx · 문서 .md\n파일은 공식 document-skills 로 만듭니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
  writeTranscript([active, docPlan, approval]);
  for (const s of ['document-skills:pptx', '683bc88e56f3:pptx', 'document-skills:docx'])
    assert.equal(decision(call('Skill', { skill: s })), 'none', `승인한 계획의 형식에 있는 문서 스킬을 막았습니다: ${s}`);
  for (const s of ['document-skills:xlsx', 'document-skills:pdf', 'dataviz'])
    assert.equal(decision(call('Skill', { skill: s })), 'deny', `계획 형식에 없는 스킬을 허용했습니다: ${s}`);
  // 계획에 그 형식이 없으면 문서 스킬도 막는다
  writeTranscript([active, plan, approval]);
  assert.equal(decision(call('Skill', { skill: 'document-skills:pptx' })), 'deny', '형식에 없는 문서 스킬을 허용했습니다.');
  // 승인 뒤 셸 쓰기 거부 안내 · 공식 문서 스킬을 먼저 부르고, 그 스킬이 시키는 스크립트는 outputs 안에 써서 실행한다
  {
    const msg = JSON.parse(call('Bash', { command: 'mkdir -p outputs/2026-10-21/043-x' }).stdout).hookSpecificOutput.permissionDecisionReason;
    assert.ok(msg.indexOf('공식 문서 스킬') >= 0 && msg.indexOf('공식 문서 스킬') < msg.indexOf('make.py'), `거부 안내가 공식 문서 스킬보다 python 생성을 먼저 권합니다 · ${msg}`);
    assert.match(msg, /그 스킬이 시키는 스크립트/);
  }

  // 회귀 2026-08-30 · 훅 결함 — 승인 뒤 셸 쓰기 · 따옴표 오인 · 표식 인용 오인 · 스크립트 예외
  writeTranscript([active, plan, approval]);
  result = call('Bash', { command: `python3 -c "open('outputs/2026-10-21/043-x/y.md','w')"` });
  assert.equal(decision(result), 'deny', '승인 뒤 스크립트 언어로 쓰는 것을 허용했습니다.');
  result = call('Bash', { command: "cat > outputs/2026-10-21/043-x/x.md <<'EOF'\nhi\nEOF" });
  assert.equal(decision(result), 'deny', '승인 뒤 heredoc 쓰기를 허용했습니다.');
  result = call('Bash', { command: 'grep -n "=> {" outputs/result.md' });
  assert.equal(decision(result), 'none', '따옴표 속 기호를 문법으로 오인해 조회를 막았습니다.');
  result = call('Bash', { command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/run-receipt.mjs" start "outputs/run.json"' });
  assert.equal(decision(result), 'none', '절차가 요구하는 플러그인 스크립트 실행을 막았습니다.');
  // 064·065 계산 도구 (2026-09-14) — 승인 뒤에는 실행되고, 파일을 쓰지 않으니 P0 허용 목록에 들어간다
  result = call('Bash', { command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/cohort-retention.mjs" "sample-data/x.csv"' });
  assert.equal(decision(result), 'none', '승인 뒤 cohort-retention.mjs 실행을 막았습니다.');
  result = call('Bash', { command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/rfm-segments.mjs" "sample-data/x.csv" --dormancy-days 120' });
  assert.equal(decision(result), 'none', '승인 뒤 rfm-segments.mjs 실행을 막았습니다.');
  // 092 등록 심사 · 사용자 스킬 검사기는 읽기만 한다 (실측 2026-10-14 · 승인 뒤에도 막혔다)
  result = call('Bash', { command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/validate-my-skills.mjs" "outputs/2026-10-14/092-skill-builder-meta"' });
  assert.equal(decision(result), 'none', '승인 뒤 validate-my-skills.mjs 실행을 막았습니다.');
  // 굵은 표식도 계획으로 결속된다 (실측 2026-08-31 · 헛 재승인 2회)
  const boldPlan = row('assistant', '**[실행 계획]**\n광고 문구 3안\n**[승인 요청]**\n진행하려면 「진행 승인」');
  writeTranscript([active, boldPlan, approval]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'none', '굵은 표식 계획에 승인이 결속되지 않았습니다 — 헛 재승인이 난다.');

  const quotedMarker = row('assistant', '본보기 설명 · 되돌림 화면도 「[실행 계획]」·「[승인 요청]」 표식을 그대로 쓴다.');
  writeTranscript([active, plan, approval, quotedMarker]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'none', '문장 속 표식 인용을 새 계획으로 오인해 승인을 무효화했습니다.');

  // 회귀 v0.47 · 승인 유연화(R4) · 승인 전 상태 기계(R6) · 기준 폴더(R2)
  writeTranscript([active, plan, row('user', '진행 승인 그리고 규제 세팅도 확인해줘')]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'none', '「진행 승인」으로 시작하는 답을 거부했습니다.');
  writeTranscript([active, plan, row('user', '네 진행해주세요')]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'none', '자연스러운 승인 변형을 거부했습니다.');
  writeTranscript([active, plan, row('user', '진행 승인 보류할게')]);
  result = call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') });
  assert.equal(decision(result), 'deny', '보류 답변을 승인으로 오인했습니다.');
  // 「진행 승인」으로 시작하면 첫 문장 뒤 재료 속 「아직」은 철회가 아니다 (실측 2026-10-14 · 회사 B S3 · 승인을 한 번 더 받았다)
  for (const 말 of ['진행 승인. 백화점은 아직 정하지 않았어(여러 곳에 돌릴 공용 제안서). 희망 시기는 12월 둘째 주부터 2주, 면적은 10㎡ 정도. 지난 팝업 실적 자료는 지금 없어.',
    '진행 승인\n지속력 시험 자료는 아직 없어', '진행 승인 그리고 가격은 아직 공개하지 마']) {
    writeTranscript([active, plan, row('user', 말)]);
    assert.equal(decision(call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'none', `첫 문장 뒤 재료의 「아직」으로 승인을 막았습니다: ${말}`);
  }
  // 바로 이어지는 철회 · 뒤 문장이 철회로 시작하거나 승인을 거두면 여전히 막는다
  for (const 말 of ['진행 승인 아직 하지 마', '진행 승인… 아니 잠깐 아직', '진행 승인합니다. 아니, 취소할게요', '진행 승인. 잠깐, 다시 볼게', '진행 승인. 그런데 승인 취소할게요']) {
    writeTranscript([active, plan, row('user', 말)]);
    assert.equal(decision(call('Write', { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'deny', `바로 이어지는 철회를 승인으로 오인했습니다: ${말}`);
  }
  writeTranscript([active, plan]);
  result = call('Bash', { command: `node "${pluginRoot}/scripts/plan-compiler.mjs" compile "outputs/plan.json"` });
  assert.equal(decision(result), 'none', '승인 전 상태 기계(컴파일) 호출을 막았습니다 — G2 가 열리지 않습니다.');
  writeTranscript([active, plan, approval]);
  result = spawnSync(process.execPath, [...PIN_NOW, SCRIPT], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'test-session', transcript_path: transcript,
      cwd: os.tmpdir(), tool_name: 'Write', tool_input: { file_path: path.join(temp, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') } }),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: temp },
  });
  assert.equal(decision(result), 'none', '셸 cd 표류 시 작업 폴더 쓰기를 오차단했습니다.');

  // P0 · 스크립트 허용 목록 (2026-08-30 최종 검토) — scripts/ 에 파일이 있다고 다 허용하지 않는다
  writeTranscript([active, plan]);
  result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" start "outputs/run.json"` });
  assert.equal(decision(result), 'deny', '승인 전에 영수증 시작을 허용했습니다.');
  for (const dev of ['bootstrap.mjs', 'build-routing.mjs', 'sync-skills.mjs']) {
    result = call('Bash', { command: `node "${pluginRoot}/scripts/${dev}"` });
    assert.equal(decision(result), 'deny', `승인 전에 개발 스크립트를 허용했습니다: ${dev}`);
  }
  // ledger-stats 는 --summary(요약 파일)·--hook(스탬프)이 쓴다 — 읽기 점검만 허용 (릴리스 검토 2026-08-30)
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --summary` });
  assert.equal(decision(result), 'deny', '승인 전에 원장 요약 쓰기를 허용했습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --hook` });
  assert.equal(decision(result), 'deny', '승인 전에 원장 스탬프 쓰기를 허용했습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check` });
  assert.equal(decision(result), 'none', '읽기 점검(--check)까지 막았습니다.');
  // 결합 옵션 우회 (릴리스 관문 검토 2026-08-30) — 허용 플래그 뒤에 쓰기 플래그를 붙이는 수
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check --summary` });
  assert.equal(decision(result), 'deny', '허용 플래그 뒤에 붙인 쓰기 플래그(--summary)를 통과시켰습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check --hook` });
  assert.equal(decision(result), 'deny', '허용 플래그 뒤에 붙인 쓰기 플래그(--hook)를 통과시켰습니다.');
  // 따옴표 우회 (릴리스 재검토 2026-08-30) — 셸이 따옴표를 벗기면 같은 쓰기 플래그다
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check "--summary"` });
  assert.equal(decision(result), 'deny', '따옴표로 감싼 쓰기 플래그("--summary")를 통과시켰습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check '--hook'` });
  assert.equal(decision(result), 'deny', "따옴표로 감싼 쓰기 플래그('--hook')를 통과시켰습니다.");
  result = call('Bash', { command: `node "${pluginRoot}/scripts/ledger-stats.mjs" --check -"-summary"` });
  assert.equal(decision(result), 'deny', '접합 인용(-"-summary")을 통과시켰습니다.');
  writeTranscript([active, plan, approval]);
  result = call('Bash', { command: `node "${pluginRoot}/scripts/eval-routing.mjs" --update-baseline` });
  assert.equal(decision(result), 'deny', '승인 뒤 기준선 갱신 스크립트를 허용했습니다.');
  result = call('Bash', { command: `node "${pluginRoot}/scripts/build-catalog.mjs"` });
  assert.equal(decision(result), 'deny', '승인 뒤 생성 스크립트를 허용했습니다.');

  // 승인의 대상은 문장이 아니라 계획 해시다 · plan.json 이 있을 때만 본다 (하위 호환)
  {
    const rel = 'outputs/2026-08-30/046-roas-budget-rebalance';
    const dir = path.join(temp, rel);
    fs.mkdirSync(dir, { recursive: true });
    const planFile = path.join(dir, 'plan.json');
    writeTranscript([
      row('assistant', '# 마케팅 AI 마케터\n[실행 계획]\n1. 046\n[승인 요청]'),
      row('user', '진행 승인'),
    ]);
    const basePlan = () => ({
      schema: 'marketing-team.plan/v1', plan_id: 'p', request: '광고 예산 다시 짜줘', skills: ['046'],
      steps: [{
        step: 1, skill: '046',
        inputs: ['plugin:sample-data/A브랜드-채널성과-90일.csv'],
        outputs: [`workspace:${rel}/046-roas-budget-rebalance.md`],
        reviews: [{ kind: 'business', perspective: '재무' }],
      }],
      budget: { tool_calls: 0, wall_minutes: 0, review_rounds: 3 },
    });
    const pc = (...a) => spawnSync(process.execPath,
      [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), ...a], { cwd: temp, encoding: 'utf8' });
    const tryWrite = () => decision(call('Write', { file_path: path.join(dir, '046-roas-budget-rebalance.md') }));

    fs.writeFileSync(planFile, `${JSON.stringify(basePlan(), null, 2)}\n`);
    pc('compile', `${rel}/plan.json`);
    assert.equal(tryWrite(), 'deny', '승인 대기 계획에서 쓰기를 허용했습니다.');
    result = call('Bash', { command: `node "${pluginRoot}/scripts/plan-compiler.mjs" approve "${rel}/plan.json"` });
    assert.equal(decision(result), 'none', '승인 대기 상태가 상태 기계 호출까지 잠갔습니다 — approve 로 빠져나올 수 없습니다.');
    result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" start "${rel}/run.json"` });
    assert.equal(decision(result), 'deny', '계획 대기 중에 영수증 시작을 허용했습니다 (P0).');
    result = call('Bash', { command: 'ls outputs' });
    assert.equal(decision(result), 'none', '계획 대기가 읽기 조회까지 잠갔습니다.');
    result = call('Write', { file_path: planFile });
    assert.equal(decision(result), 'none', '무효 계획을 고칠 문이 없습니다 — plan.json 쓰기가 잠겼습니다.');

    pc('approve', `${rel}/plan.json`);
    assert.equal(tryWrite(), 'none', '승인 봉인한 계획의 쓰기를 막았습니다.');

    const changed = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    changed.request = '다른 요청';
    fs.writeFileSync(planFile, `${JSON.stringify(changed, null, 2)}\n`);
    assert.equal(tryWrite(), 'deny', '승인 뒤 바뀐 계획으로 쓰기를 허용했습니다.');

    pc('compile', `${rel}/plan.json`);
    pc('approve', `${rel}/plan.json`);
    assert.equal(tryWrite(), 'none', '재승인한 계획의 쓰기를 막았습니다.');

    fs.rmSync(planFile);
    assert.equal(tryWrite(), 'none', 'plan.json 이 없는 예전 경로까지 막았습니다.');
  }

  // ── 저위험 자동 승인 (2026-09-07) ────────────────────────────
  // 저위험 단일 업무는 사람 문장 없이 통과한다. pii·mutating·gate 는 그대로 막힌다.
  {
    const rel = 'outputs/2026-09-07/자동승인';
    const dir = path.join(temp, rel);
    fs.mkdirSync(dir, { recursive: true });
    const planFile = path.join(dir, 'plan.json');
    // 002 는 review: 브랜드·고객 을 요구한다. 006 은 요구하지 않는다.
    const 검토 = id => id === '002'
      ? [{ kind: 'business', perspective: '브랜드' }, { kind: 'business', perspective: '고객' }]
      : [];
    // 스킬 계약(writes_to)이 요구하는 산출물 셋을 그대로 적는다
    const 슬러그 = { '002': '002-competitor-analysis', '006': '006-review-mining' };
    const 산출 = id => {
      const g = 슬러그[id];
      if (!g) return [`workspace:${rel}/out.md`];
      const 끝 = id === '006' ? `${g}-해설.md` : `${g}.md`;
      return [`workspace:${rel}/${g}.xlsx`, `workspace:${rel}/${g}.html`, `workspace:${rel}/${끝}`];
    };
    const 계획 = id => ({
      schema: 'marketing-team.plan/v1', plan_id: 'auto', request: '경쟁사 비교해줘', skills: [id],
      // 독자 자료를 하나 둔다 · 빈 프로필 + 샘플이면 책 실습이라 결과를 직접 쓰지 못한다(v0.72.13 · 입력을 원고대로 맞춤)
      steps: [{ step: 1, skill: id, inputs: ['workspace:inputs/brief.md'], outputs: 산출(id), reviews: 검토(id) }],
      budget: { tool_calls: 0, wall_minutes: 0, review_rounds: 3 },
    });
    fs.mkdirSync(path.join(temp, 'inputs'), { recursive: true });
    fs.writeFileSync(path.join(temp, 'inputs', 'brief.md'), '# 브리프\n');
    const 써넣기 = skill => fs.writeFileSync(planFile, `${JSON.stringify(계획(skill), null, 2)}\n`);
    const pc = (...a) => spawnSync(process.execPath,
      [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), ...a], { cwd: temp, encoding: 'utf8' });
    let 쓸파일 = 'out.md';
    const 쓰기시도 = () => decision(call('Write', { file_path: path.join(dir, 쓸파일) }));

    // 승인 문장이 전혀 없는 대화
    writeTranscript([active, row('user', '경쟁사 비교해줘')]);

    // 002 는 gate·pii·mutating 이 전부 false → 문장 없이 통과해야 한다
    써넣기('002');
    쓸파일 = '002-competitor-analysis.md';
    pc('compile', `${rel}/plan.json`);
    pc('approve', `${rel}/plan.json`);
    assert.equal(쓰기시도(), 'none', '저위험 계획을 사람 문장 없이 통과시키지 못했습니다.');

    // 006 은 pii: true → 여전히 사람 승인이 있어야 한다
    써넣기('006');
    쓸파일 = '006-review-mining-해설.md';
    pc('compile', `${rel}/plan.json`);
    pc('approve', `${rel}/plan.json`);
    assert.equal(쓰기시도(), 'deny', 'pii: true 스킬을 승인 없이 통과시켰습니다.');

    // 계획이 스스로 저위험을 선언해도 소용없어야 한다 — 표시는 SKILL.md 에서 읽는다
    const 위장 = 계획('006');
    위장.low_risk = true;
    fs.writeFileSync(planFile, `${JSON.stringify(위장, null, 2)}\n`);
    pc('compile', `${rel}/plan.json`);
    pc('approve', `${rel}/plan.json`);
    assert.equal(쓰기시도(), 'deny', '계획이 선언한 low_risk 를 믿고 통과시켰습니다.');

    // 없는 스킬 번호는 저위험으로 치지 않는다
    써넣기('999');
    pc('compile', `${rel}/plan.json`);
    assert.equal(쓰기시도(), 'deny', '모르는 스킬을 저위험으로 통과시켰습니다.');

    // 사용자 스킬(brand/my-skills) · gate 를 안 적었으면 true 라 막고, gate: false 라고 적었을 때만 저위험이다 (SPEC §6)
    const 내스킬 = gate => {
      const d = path.join(temp, 'brand', 'my-skills', '101-ad-stop-judge');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nid: "101"\nname: 광고 소재 중단 판정\ncategory: custom\n${gate}writes_to: [outputs/{날짜}/101-ad-stop-judge/101-ad-stop-judge.md]\n---\n`);
      fs.writeFileSync(planFile, `${JSON.stringify({ ...계획('101'), steps: [{ step: 1, skill: '101', inputs: ['workspace:inputs/brief.md'],
        outputs: [`workspace:${rel}/101-ad-stop-judge.md`], reviews: gate ? [] : [{ kind: 'compliance' }] }] }, null, 2)}\n`);
      pc('compile', `${rel}/plan.json`);
      pc('approve', `${rel}/plan.json`);
    };
    쓸파일 = '101-ad-stop-judge.md';
    내스킬('');
    assert.equal(쓰기시도(), 'deny', 'gate 를 안 적은 사용자 스킬을 저위험으로 통과시켰습니다.');
    내스킬('gate: false\nmutating: false\n');
    assert.equal(쓰기시도(), 'none', 'gate: false 사용자 스킬을 저위험으로 보지 않았습니다.');
    fs.rmSync(path.join(temp, 'brand', 'my-skills'), { recursive: true, force: true });

    fs.rmSync(planFile, { force: true });
  }

  // ── ⏸ 열린 질문 뒤 다음 단계 시작 차단 (실측 2026-09-14 · 8장 CRM 체인 1차) ──
  // 100개 업무 스킬은 Skill 도구를 다시 타지 않고 한 대화 안에서 이어지므로,
  // 체인의 다음 단계로 넘어가는 실제 경계는 run-receipt.mjs step-start 다.
  {
    const pauseMsg = row('assistant', '⏸ 며칠부터 휴면으로 볼지 정해 주세요.\n기본값은 180일입니다.');
    writeTranscript([active, plan, approval, pauseMsg]);
    result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" step-start "outputs/run.json" --step 2` });
    assert.equal(decision(result), 'deny', '⏸ 질문에 답 없이 다음 단계 시작을 허용했습니다.');

    writeTranscript([active, plan, approval, pauseMsg, row('user', '180일로 할게요')]);
    result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" step-start "outputs/run.json" --step 2` });
    assert.equal(decision(result), 'none', '사용자 답이 온 뒤에도 다음 단계 시작을 막았습니다.');

    // 막는 것은 "다음 단계 시작"뿐이다 — 지금 단계를 마무리하는 것까지 잠그지 않는다
    writeTranscript([active, plan, approval, pauseMsg]);
    result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" step-done "outputs/run.json" --step 1` });
    assert.equal(decision(result), 'none', '⏸ 대기 중에 현재 단계 마무리(step-done)까지 막았습니다.');
  }

  // ── 체인 정본의 사람 멈춤 자리 (2026-12-06) · ⏸ 화면을 아예 안 내고 넘어가는 경우 ──
  // 실측 2026-09-14 · 리텐션캠페인에서 064 뒤 휴면 경계를 묻지 않고 065 로 넘어갔다.
  {
    const at = (role, text, time) => JSON.stringify({ timestamp: time, message: { role, content: [{ type: 'text', text }] } });
    const runRel = 'outputs/2026-12-06-리텐션/run-pause.json';
    fs.mkdirSync(path.join(temp, path.dirname(runRel)), { recursive: true });
    const steps = [
      { step: 1, skill: '064', status: 'completed', completed_at: '2026-12-06T10:00:00.000Z' },
      { step: 2, skill: '065', pause_before: '며칠부터 휴면으로 볼지 사용자가 정한다', status: 'pending' },
      { step: 3, skill: '073', status: 'pending' },
    ];
    fs.writeFileSync(path.join(temp, runRel), JSON.stringify({ steps }));
    const startStep = n => call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" step-start "${runRel}" --step ${n}` });
    const before = [at('user', '# 마케팅 AI 마케터', '2026-12-06T09:00:00.000Z'), plan, approval];

    writeTranscript([...before, at('assistant', '064 결과입니다. 이어서 065 를 돌립니다.', '2026-12-06T10:00:05.000Z')]);
    result = startStep(2);
    assert.equal(decision(result), 'deny', '사람 멈춤 자리를 ⏸ 없이 넘어가게 두었습니다.');
    assert.match(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason, /휴면/);

    writeTranscript([...before, at('assistant', '⏸ 며칠부터 휴면으로 볼지 정해 주세요.', '2026-12-06T10:00:05.000Z'),
      at('user', '120일', '2026-12-06T10:01:00.000Z')]);
    assert.equal(decision(startStep(2)), 'none', '사람이 답한 뒤에도 다음 단계를 막았습니다.');

    // 앞 단계를 끝내기 전의 사람 말은 답으로 치지 않는다
    writeTranscript([...before, at('user', '알아서 해줘', '2026-12-06T09:59:00.000Z'),
      at('assistant', '이어서 065 를 돌립니다.', '2026-12-06T10:00:05.000Z')]);
    assert.equal(decision(startStep(2)), 'deny', '앞 단계가 끝나기 전 말을 멈춤 답으로 쳤습니다.');

    // 멈춤 자리가 아닌 단계는 그대로 연다
    steps[1].status = 'completed'; steps[1].completed_at = '2026-12-06T10:02:00.000Z';
    fs.writeFileSync(path.join(temp, runRel), JSON.stringify({ steps }));
    writeTranscript([...before, at('assistant', '065 결과입니다.', '2026-12-06T10:02:05.000Z')]);
    assert.equal(decision(startStep(3)), 'none', '멈춤 자리가 아닌 단계까지 막았습니다.');

    // 기록에 시각이 없는 실행 면이면 판정하지 않는다 (벽돌 방지)
    steps[1].status = 'pending'; delete steps[1].completed_at;
    fs.writeFileSync(path.join(temp, runRel), JSON.stringify({ steps }));
    writeTranscript([active, plan, approval, row('assistant', '이어서 065 를 돌립니다.')]);
    assert.equal(decision(startStep(2)), 'none', '시각이 없는 기록에서 막았습니다.');
    fs.rmSync(path.join(temp, 'outputs/2026-12-06-리텐션'), { recursive: true, force: true });
  }

  // ── 계획 스코핑 (실측 2026-09-14 · 8장 CRM 체인) ──────────────
  // 옆 단계(이미 승인된 저위험 계획)의 plan.json 이 더 최근이라는 이유로,
  // 규제검토가 필요한 다른 단계의 승인·위험판정을 대신하면 안 된다.
  {
    const 저위험폴더 = 'outputs/2026-09-14/064-cohort-retention';
    const 게이트폴더 = 'outputs/2026-09-14/075-kakao-alimtalk';
    fs.mkdirSync(path.join(temp, 저위험폴더), { recursive: true });
    fs.mkdirSync(path.join(temp, 게이트폴더), { recursive: true });
    const 저위험계획 = {
      schema: 'marketing-team.plan/v1', plan_id: 'p', request: '재구매율 봐줘', skills: ['064'],
      steps: [{ step: 1, skill: '064', inputs: [], outputs: [`workspace:${저위험폴더}/064-cohort-retention.csv`], reviews: [] }],
      budget: { tool_calls: 0, wall_minutes: 0, review_rounds: 3 },
    };
    const planFile = path.join(temp, 저위험폴더, 'plan.json');
    fs.writeFileSync(planFile, `${JSON.stringify(저위험계획, null, 2)}\n`);
    const pc = (...a) => spawnSync(process.execPath,
      [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), ...a], { cwd: temp, encoding: 'utf8' });
    pc('compile', `${저위험폴더}/plan.json`);
    pc('approve', `${저위험폴더}/plan.json`);

    // 승인 문장이 전혀 없는 대화 · 075 자신의 plan.json 은 아직 없다
    writeTranscript([active, row('user', '카카오 알림톡도 설계해줘')]);
    result = call('Write', { file_path: path.join(temp, 게이트폴더, '075-kakao-alimtalk.md') });
    assert.equal(decision(result), 'deny', '옆 단계(064)의 승인된 저위험 계획을 075 에 대신 썼습니다.');

    fs.rmSync(planFile, { force: true });
  }

  // ── ⏸ 초안 확인 증거 · run-receipt start 전 (2026-09-15) ──────────
  // §H 「② 확인 ⏸ 이 그릇으로 만들까요?」— 대화에 ⏸ 가 전혀 없고, 산출물에도
  // "물어보지 못해 기본값으로 갔다" 밝힘이 없으면 최종 단계 start 를 막는다.
  {
    const rel = 'outputs/2026-09-15/046-roas-budget-rebalance';
    const dir = path.join(temp, rel);
    fs.mkdirSync(dir, { recursive: true });
    const rj = `${rel}/run.json`;
    const writeReceipt = extra => fs.writeFileSync(path.join(temp, rj), `${JSON.stringify({
      schema: 'marketing-team.run/v1', status: 'draft', request: '광고 예산 다시 짜줘',
      skills: ['046'], data_mode: '샘플',
      outputs: [`workspace:${rel}/046-roas-budget-rebalance.md`],
      required_reviews: [], ledger: { path: 'workspace:logs/build-log.md' },
      ...extra,
    }, null, 2)}\n`);
    const startCmd = `node "${pluginRoot}/scripts/run-receipt.mjs" start "${rel}/run.json"`;

    // 대화에 ⏸ 가 전혀 없고(plan 표식도 [승인 요청] 헤더만 씀) 산출물에도 밝힘이 없다 → 막는다
    writeReceipt({ 단계: '최종' });
    fs.writeFileSync(path.join(dir, '046-roas-budget-rebalance.md'), '[샘플] 예산 재배분안\n');
    writeTranscript([active, plan, approval]);
    result = call('Bash', { command: startCmd });
    assert.equal(decision(result), 'deny', '⏸ 증거도 밝힘 문구도 없는 최종 단계 start 를 허용했습니다.');

    // 대화 어딘가에 ⏸ 가 있으면(G2 승인 화면 자체) 통과한다 — 확인이 계획 단계로 흡수된
    // 실제 패턴(062 실행조건 기록)과 같다.
    const pausedPlan = row('assistant', '[실행 계획]\n046 예산 재배분을 실행합니다.\n[승인 요청]\n⏸ 이대로 진행할까요?');
    writeTranscript([active, pausedPlan, approval]);
    result = call('Bash', { command: startCmd });
    assert.equal(decision(result), 'none', '대화에 ⏸ 가 있는데도 최종 단계 start 를 막았습니다.');

    // ⏸ 가 없어도, 이 실행 자신의 산출물에 밝힘 문구가 있으면 비대화형 폴백으로 통과한다
    writeTranscript([active, plan, approval]);
    fs.writeFileSync(path.join(dir, '046-roas-budget-rebalance.md'),
      '[샘플] 예산 재배분안\n\n> 물어보지 못해 기본값으로 갔다: 그릇 선택 → 기본값(.md) 채택.\n');
    result = call('Bash', { command: startCmd });
    assert.equal(decision(result), 'none', '산출물의 밝힘 문구를 비대화형 증거로 인정하지 않았습니다.');

    // 단계:초안 은 아직 그릇을 고르지 않으므로 이 검사 대상이 아니다
    writeReceipt({ 단계: '초안' });
    writeTranscript([active, plan, approval]);
    result = call('Bash', { command: startCmd });
    assert.equal(decision(result), 'none', '초안 단계 start 에 그릇 확인 증거를 요구했습니다.');
  }

  // ── 저위험 자동 승인은 그릇 확인도 함께 면제한다 (2026-09-15) ──────
  // G2 자체의 ⏸ 를 요구하지 않는 경로에서 그릇 확인 ⏸ 만 따로 요구하면,
  // 화면에 ⏸ 가 한 번도 안 뜨는 정상 저위험 실행이 막힌다 (표본에 없던 조합이라 면제로 처리).
  {
    const rel = 'outputs/2026-09-15/자동승인-그릇';
    const dir = path.join(temp, rel);
    fs.mkdirSync(dir, { recursive: true });
    const planFile = path.join(dir, 'plan.json');
    // 002 는 gate·pii·mutating 이 전부 없어 저위험 자동 승인 대상이다 (위 블록과 동일 계약).
    const 계획 = {
      schema: 'marketing-team.plan/v1', plan_id: 'auto2', request: '경쟁사 비교해줘', skills: ['002'],
      steps: [{ step: 1, skill: '002', inputs: [], reviews: [
        { kind: 'business', perspective: '브랜드' }, { kind: 'business', perspective: '고객' },
      ], outputs: [
        `workspace:${rel}/002-competitor-analysis.xlsx`,
        `workspace:${rel}/002-competitor-analysis.html`,
        `workspace:${rel}/002-competitor-analysis.md`,
      ] }],
      budget: { tool_calls: 0, wall_minutes: 0, review_rounds: 3 },
    };
    fs.writeFileSync(planFile, `${JSON.stringify(계획, null, 2)}\n`);
    const pc = (...a) => spawnSync(process.execPath,
      [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), ...a], { cwd: temp, encoding: 'utf8' });
    pc('compile', `${rel}/plan.json`);
    pc('approve', `${rel}/plan.json`);

    fs.writeFileSync(path.join(temp, `${rel}/run.json`), `${JSON.stringify({
      schema: 'marketing-team.run/v1', status: 'draft', request: '경쟁사 비교해줘',
      skills: ['002'], data_mode: '샘플', 단계: '최종',
      outputs: [
        `workspace:${rel}/002-competitor-analysis.xlsx`,
        `workspace:${rel}/002-competitor-analysis.html`,
        `workspace:${rel}/002-competitor-analysis.md`,
      ],
      required_reviews: [], ledger: { path: 'workspace:logs/build-log.md' },
    }, null, 2)}\n`);
    for (const f of ['002-competitor-analysis.xlsx', '002-competitor-analysis.html', '002-competitor-analysis.md'])
      fs.writeFileSync(path.join(dir, f), '[샘플]\n');

    // 승인 문장도 ⏸ 도 전혀 없는 대화 — 저위험 자동 승인이라 G2 자체가 이미 문장 없이 통과한다
    writeTranscript([active, row('user', '경쟁사 비교해줘')]);
    result = call('Bash', { command: `node "${pluginRoot}/scripts/run-receipt.mjs" start "${rel}/run.json"` });
    assert.equal(decision(result), 'none', '저위험 자동 승인 실행의 최종 단계 start 를 그릇 확인 증거 없이 막았습니다.');
  }

  // 작동 검토 2026-09-22 #1·#2 · 빈 작업 폴더에서 새로 본다 (앞 검사가 남긴 계획이 끼지 않게)
  {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-guard-review-'));
    fs.mkdirSync(path.join(fresh, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(fresh, 'brand', 'profile.md'));
    const tr = path.join(fresh, 's.jsonl');
    const call2 = (tool_name, tool_input) => spawnSync(process.execPath, [...PIN_NOW, SCRIPT], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'r', transcript_path: tr, cwd: fresh, tool_name, tool_input }),
      encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: fresh },
    });
    const W = lines => fs.writeFileSync(tr, `${lines.join('\n')}\n`);
    try {
      W([active, row('user', '광고 예산 다시 짜줘')]);
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-09-22', '046-x', 'plan.json') })), 'none',
        '승인 전 첫 plan.json 초안을 막았습니다 (G2 화면을 만들 수 없다).');
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'deny',
        '승인 전 산출물 쓰기를 plan.json 예외로 허용했습니다.');
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'brand', 'plan.json') })), 'deny',
        'outputs 밖 plan.json 을 허용했습니다.');
      // 업무 결과 폴더를 건드리지 않는 명령은 막지 않는다 (2026-10-21)
      assert.equal(decision(call2('Bash', { command: 'python3 -c "import openpyxl"' })), 'none',
        '업무 스킬 일이 아닌 python 확인을 막았습니다.');
      assert.equal(decision(call2('Bash', { command: 'python3 outputs/2026-09-22/046-x/a.py' })), 'deny',
        '승인 전 업무 결과 폴더의 python 실행을 허용했습니다.');

      const p = row('assistant', '[실행 계획]\n046 ROAS 진단을 실행합니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
      W([active, p, row('user', '진행 승인')]);
      // 실측 2026-09-23 · 버전 찍기가 막히자 모델이 xlsx 를 포기했다
      for (const ok of ['python3 -c "import pptx, docx, openpyxl"', 'python3 outputs/build_report.py',
        'python3 -c "import openpyxl; print(openpyxl.__version__)"',
        'python3 /tmp/x/skills/xlsx/recalc.py outputs/a.xlsx'])
        assert.equal(decision(call2('Bash', { command: ok })), 'none', `승인 뒤 문서 생성 명령을 막았습니다: ${ok}`);
      for (const bad of ['python3 outputs/2026-09-22/046-x/a.py > /etc/x', 'python3 outputs/2026-09-22/046-x/a.py && rm -rf brand',
        'python3 -c "import os; os.remove(\'outputs/2026-09-22/046-x/a.md\')"'])
        assert.equal(decision(call2('Bash', { command: bad })), 'deny', `승인 뒤 허용 밖 python 을 열었습니다: ${bad}`);
      // 업무 결과 폴더 밖의 python 은 업무 스킬 일이 아니다 (2026-10-21) · 다만 brand·logs 를 지우거나 옮기는 명령은 막는다
      for (const free of ['python3 -c "print(open(1))"', 'python3 /tmp/other.py'])
        assert.equal(decision(call2('Bash', { command: free })), 'none', `업무 스킬 일이 아닌 python 을 막았습니다: ${free}`);
      for (const bad of ['rm -rf brand', 'python3 x.py && rm -rf brand', 'mv logs/build-log.md /tmp/'])
        assert.equal(decision(call2('Bash', { command: bad })), 'deny', `회사 정보·실적 원장을 지우는 명령을 열었습니다: ${bad}`);

      // 공식 문서 스킬이 시키는 명령 (실측 2026-10-14 · 회사 B 084 · pptxgenjs deck.js 를 node 로, validate.py 를 캐시에서 · 셋 다 막혀 저장실패)
      const cache = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'anthropic-agent-skills', 'document-skills', '683bc88e56f3', 'skills');
      const d = 'outputs/2026-10-14/084-proposal-generator';
      const docOk = [
        `node ${d}/deck.js`, `node "${path.join(fresh, d, 'deck.mjs')}"`,
        `python3 "${cache}/pptx/scripts/office/validate.py" ${d}/084-proposal-generator.pptx`,
        `python ~/.claude/plugins/cache/anthropic-agent-skills/document-skills/683bc88e56f3/skills/pptx/scripts/office/validate.py ${d}/084.pptx --original inputs/template.pptx`,
        `python3 "${cache}/pptx/scripts/thumbnail.py" ${d}/084.pptx ${d}/084-thumbs`,
        `python3 "${cache}/pptx/scripts/office/soffice.py" --headless --convert-to pdf --outdir ${d} ${d}/084.pptx`,
        `soffice --headless --convert-to pdf --outdir ${d} ${d}/084.pptx`,
        `pdftoppm -jpeg -r 150 ${d}/084.pdf ${d}/slide`,
        `markitdown ${d}/084.pptx`,
      ];
      const pptxPlan = row('assistant', '[실행 계획]\n계획: 제안서 생성\n나오는 형식: 발표 자료 .pptx · 문서 .md\n파일은 공식 document-skills 로 만듭니다.\n[승인 요청]\n진행하려면 “진행 승인”이라고 답해주세요.');
      W([active, pptxPlan, row('user', '진행 승인')]);
      for (const ok of docOk)
        assert.equal(decision(call2('Bash', { command: ok })), 'none', `pptx 계획 승인 뒤 공식 스킬이 시키는 명령을 막았습니다: ${ok}`);
      for (const bad of [
        `node ${d}/deck.js && rm -rf brand`, `cd ${d} && node deck.js`,
        `node ${d}/deck.js > /tmp/o`, `node ${d}/deck.js /tmp/out.pptx`, `NODE_PATH=/x node ${d}/deck.js`, 'npm install pptxgenjs',
        `python3 "${cache}/docx/scripts/office/validate.py" ${d}/a.docx`,          // 계획에 docx 가 없다
        `python3 "${cache}/xlsx/scripts/recalc.py" ${d}/a.xlsx`,                   // 계획에 xlsx 가 없다
        `python3 "${cache}/pptx/scripts/office/soffice.py" --headless --convert-to pdf ${d}/084.pptx`, // 결과가 작업 폴더 맨 위로
        `soffice --headless --convert-to pdf ${d}/084.pptx`, `soffice --headless --convert-to pdf --outdir /tmp ${d}/084.pptx`,
        `pdftoppm -jpeg ${d}/084.pdf /tmp/slide`,
      ])
        assert.equal(decision(call2('Bash', { command: bad })), 'deny', `pptx 계획 승인 뒤 허용 밖 명령을 열었습니다: ${bad}`);
      // 업무 결과 폴더를 건드리지 않는 명령은 계획과 상관없이 막지 않는다 (2026-10-21) · 클로드 자체 권한이 묻는다
      for (const free of ['node deck.js', 'node /tmp/deck.js', 'markitdown /etc/passwd', `python3 "${cache}/pptx/scripts/office/validate.py" /tmp/a.pptx`])
        assert.equal(decision(call2('Bash', { command: free })), 'none', `업무 스킬 일이 아닌 명령을 막았습니다: ${free}`);
      // 거부 안내 · 공식 스킬을 부르고 그 스킬이 시키는 스크립트는 outputs 안에 써서 실행한다
      {
        const msg = JSON.parse(call2('Bash', { command: `cd ${d} && node deck.js` }).stdout).hookSpecificOutput.permissionDecisionReason;
        assert.match(msg, /공식 문서 스킬\(document-skills:pptx 등\)을 Skill 로 부르고, 그 스킬이 시키는 스크립트[^·]*outputs 안에 Write 로 써서 실행합니다/, msg);
        assert.doesNotMatch(msg, /코드를 짜지 않습니다/, '거부 안내가 공식 스킬이 시키는 스크립트 작성을 막습니다.');
      }
      // 「모듈을 찾을 수 없다」 뒤의 설치 시도는 계속 막고, 사용자에게 낼 설치 안내를 알린다 (승인 앞뒤 모두)
      for (const lines of [[active, pptxPlan, row('user', '진행 승인')], [active, pptxPlan]]) {
        W(lines);
        for (const bad of ['npm install pptxgenjs', 'npm i docx', `cd ${fresh} && npm install pptxgenjs docx`, 'sudo npm install -g pptxgenjs',
          'pnpm add pptxgenjs', 'yarn add docx', `NODE_PATH=/usr/local/lib/node_modules node ${d}/deck.js`]) {
          const r = call2('Bash', { command: bad });
          assert.equal(decision(r), 'deny', `설치 명령을 열었습니다: ${bad}`);
          const why = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
          assert.match(why, /사용자에게 작업 폴더에서 `npm install pptxgenjs` 를 한 번 돌려 달라고 안내합니다/, why);
          assert.match(why, /marketing-team-setup ① 「문서 스킬」/, why);
        }
      }
      // 따옴표 속 낱말은 조회다. 설치 안내로 막지 않는다
      W([active, pptxPlan]);
      assert.equal(decision(call2('Bash', { command: 'grep -n "npm install" README.md' })), 'none', '따옴표 속 npm install 조회를 막았습니다.');
      assert.equal(decision(call2('Bash', { command: 'ls node_modules/pptxgenjs' })), 'none', '작업 폴더 node_modules 조회를 막았습니다.');
      // 계획에 문서 형식이 없으면 막는다
      W([active, p, row('user', '진행 승인')]);
      for (const bad of [`node ${d}/deck.js`, docOk[2], docOk[6], docOk[7]])
        assert.equal(decision(call2('Bash', { command: bad })), 'deny', `문서 형식이 없는 계획에서 문서 명령을 열었습니다: ${bad}`);
      // 승인 전에는 막는다
      W([active, pptxPlan]);
      for (const bad of [`node ${d}/deck.js`, docOk[2], docOk[6]])
        assert.equal(decision(call2('Bash', { command: bad })), 'deny', `승인 전 문서 명령을 열었습니다: ${bad}`);

      // 코워크 실측 2026-09-23 · ① 진입 스킬은 승인 전에도 열린다
      W([active, row('user', '마케팅팀 업무 시작하자')]);
      for (const s of ['ai-marketer', 'marketing-team:ai-marketer', 'marketing-team-setup', 'marketing-team:marketing-team-tasks'])
        assert.equal(decision(call2('Skill', { skill: s })), 'none', `승인 전 진입 스킬 호출을 막았습니다: ${s}`);
      // 구축 중 규제세팅 담당은 계획 없이 부른다 · 다른 담당은 그대로 막는다 (설치 검토 2026-11-12 P2)
      W([active, row('user', '브랜드 정보 넣을래. 우리는 반려동물 사료 브랜드야. 업종 규제도 세팅해줘')]);
      for (const a of ['staff-compliance-setup', 'marketing-team:staff-compliance-setup'])
        assert.equal(decision(call2('Agent', { subagent_type: a, prompt: '반려동물 사료 조심할 말' })), 'none', `규제세팅 담당 호출에 실행 계획을 요구했습니다: ${a}`);
      assert.equal(decision(call2('Agent', { subagent_type: 'staff-reviewer', prompt: '검토' })), 'deny', '계획 없이 사업검토자 호출을 열었습니다.');
      // 계획이 나오기 전의 다른 스킬은 업무 스킬 일이 아니다 (2026-10-21) · 계획이 나온 뒤에는 계획 형식을 따른다
      assert.equal(decision(call2('Skill', { skill: 'dataviz' })), 'none', '계획 전 다른 스킬 호출을 막았습니다.');
      W([active, pptxPlan]);
      assert.equal(decision(call2('Skill', { skill: 'dataviz' })), 'deny', '계획 승인 전 다른 스킬 호출을 허용했습니다.');

      // ② 스킬 본문(isMeta)·압축 요약(isCompactSummary)은 사람 말이 아니다 · 승인을 풀지 않는다
      const meta = JSON.stringify({ isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill\n직접 답하지 말고 · 취소 · 아직' }] } });
      const compact = JSON.stringify({ isCompactSummary: true, message: { role: 'user', content: 'This session is being continued ... 보류 · 아직 · 취소' } });
      W([active, p, row('user', '진행 승인'), meta, compact]);
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'none',
        '스킬 본문·압축 요약 속 낱말이 승인을 풀었습니다.');
      W([active, p, row('user', '진행 승인'), row('user', '아니 취소할게요')]);
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'deny',
        '사람이 친 취소는 여전히 승인을 풀어야 합니다.');
      // 하위 에이전트 완료 알림·시스템 알림도 role:user 로 온다 · 알림 속 「아직」이 승인을 풀었다 (실측 2026-10-14)
      const notice = row('user', '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<result>검토가 아직 한 건 남았습니다 · 보류 · 취소</result>\n</task-notification>');
      const reminder = JSON.stringify({ message: { role: 'user', content: '<system-reminder>\n아직 끝나지 않은 할 일이 있습니다 · 중단\n</system-reminder>' } });
      W([active, p, row('user', '진행 승인'), notice, reminder]);
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'none',
        '하위 에이전트 완료 알림·시스템 알림 속 낱말이 승인을 풀었습니다.');
      W([active, p, notice, reminder]);
      assert.equal(decision(call2('Write', { file_path: path.join(fresh, 'outputs', '2026-10-21', '043-meta-ad-copy', 'result.md') })), 'deny',
        '알림 행을 사람 승인으로 셌습니다.');

      // ③ 문장 승인은 있고 plan.json 봉인만 빠졌으면 재승인이 아니라 봉인을 알린다
      const rel3 = 'outputs/2026-09-23/002-x';
      fs.mkdirSync(path.join(fresh, rel3), { recursive: true });
      fs.writeFileSync(path.join(fresh, rel3, 'plan.json'), JSON.stringify({ status: 'awaiting-approval', steps: [{ skill: '002' }] }));
      W([active, p, row('user', '진행 승인')]);
      const sealed = call2('Write', { file_path: path.join(fresh, rel3, '002-x.md') });
      assert.equal(decision(sealed), 'deny', '봉인 전 계획으로 산출물 쓰기를 허용했습니다.');
      const why = JSON.parse(sealed.stdout).hookSpecificOutput.permissionDecisionReason;
      assert.match(why, /이미 받았습니다/, '봉인만 빠진 경우에도 재승인을 요구했습니다.');
      assert.match(why, /plan-compiler\.mjs" approve/, '봉인 명령을 알려주지 않았습니다.');

      // ④ mkdir 거부 문구가 Write 의 폴더 자동 생성을 알린다
      fs.rmSync(path.join(fresh, 'outputs'), { recursive: true, force: true });
      const mk = call2('Bash', { command: 'mkdir -p outputs/2026-09-23/002-x' });
      assert.equal(decision(mk), 'deny', '승인 뒤 mkdir 을 허용했습니다.');
      assert.match(JSON.parse(mk.stdout).hookSpecificOutput.permissionDecisionReason, /mkdir 불필요/, 'mkdir 거부 문구에 안내가 없습니다.');
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  }

  // Stop · 계획 화면은 점검을 통과한 그대로, text 상자 안에 (실측 2026-10-12 · 맥미니 006 · 상자 없이 두 번)
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-stop-'));
    fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
    try {
      const T = path.join(ws, 'session.jsonl');
      const stop = (last, extra = {}) => {
        fs.writeFileSync(T, `${[row('user', '# 마케팅 AI 마케터'), row('user', '리뷰 분석해줘'), row('assistant', last)].join('\n')}\n`);
        const r = spawnSync(process.execPath, [...PIN_NOW, SCRIPT], { input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: T, cwd: ws, ...extra }),
          encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: ws } });
        return r.stdout.trim() ? JSON.parse(r.stdout).decision : 'none';
      };
      const 손화면 = '[실행 계획]\n계획: 소비자 리뷰 분석\n\n[승인 요청]\n⏸ 이대로 갈까요?';
      assert.equal(stop(손화면), 'block', 'plan.json 없이 손으로 쓴 계획 화면을 통과시켰다');
      const dir = path.join(ws, 'outputs', '2026-10-12', '006-review-mining');
      fs.mkdirSync(dir, { recursive: true });
      const o = n => `workspace:outputs/2026-10-12/006-review-mining/${n}`;
      fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ request: '리뷰 분석해줘', skills: ['006'], steps: [{ step: 1, skill: '006',
        inputs: ['plugin:sample-data/A브랜드-리뷰-200건.csv'], outputs: [o('006-review-mining.xlsx'), o('006-review-mining.html'), o('006-review-mining-해설.md')], reviews: [] }] }));
      const c = spawnSync(process.execPath, [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'compile', 'outputs/2026-10-12/006-review-mining/plan.json'], { cwd: ws, encoding: 'utf8' });
      assert.equal(c.status, 0, c.stderr);
      const screen = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')).screen;
      assert.equal(stop(screen), 'block', '상자 없이 낸 계획 화면을 통과시켰다');
      assert.equal(stop('```text\n' + screen.replace('3~5분', '5분') + '\n```'), 'block', '찍힌 화면과 다른 계획을 통과시켰다');
      assert.equal(stop('계획을 만들었습니다.\n```text\n' + screen + '\n```'), 'none', '정상 계획 화면을 막았다');
      assert.equal(stop(손화면, { stop_hook_active: true }), 'none', '한 번 되돌린 뒤에도 또 막아 반복될 수 있다');
      assert.equal(stop('결과를 저장했습니다.'), 'none', '계획이 없는 응답을 막았다');
      // 중간에 상자 없이 낸 계획 · 마지막 답변은 요약 (실측 2026-10-12 · 데스크톱 · 마지막 답변만 봐서 빠져나갔다)
      const 중간 = (mid, last) => {
        fs.writeFileSync(T, `${[row('user', '# 마케팅 AI 마케터'), row('user', '리뷰 분석해줘'), row('assistant', mid), row('assistant', last)].join('\n')}\n`);
        const r = spawnSync(process.execPath, [...PIN_NOW, SCRIPT], { input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: T, cwd: ws }),
          encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: ws } });
        return r.stdout.trim() ? JSON.parse(r.stdout).decision : 'none';
      };
      assert.equal(중간(screen, '- 자료: A브랜드 리뷰 200건\n⏸ 진행할까요?'), 'block', '도구 호출 앞에 상자 없이 낸 계획을 통과시켰다');
      assert.equal(중간(screen, '```text\n' + screen + '\n```'), 'none', '앞에서 틀렸어도 마지막에 바르게 다시 낸 계획을 막았다');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // 책 실습 · 원고 결과를 놓기 전에는 결과 파일을 지어 쓰지 못한다 (실측 2026-10-12 · 맥미니 · book 을 건너뜀)
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-bookguard-'));
    fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
    try {
      const T = path.join(ws, 'session.jsonl');
      fs.mkdirSync(path.join(ws, 'brand'), { recursive: true });
      fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
      const dir = 'outputs/2026-10-12/006-review-mining', planRel = `${dir}/plan.json`;
      fs.mkdirSync(path.join(ws, dir), { recursive: true });
      const o = n => `workspace:${dir}/${n}`;
      fs.writeFileSync(path.join(ws, planRel), JSON.stringify({ request: '리뷰 분석해줘', skills: ['006'], steps: [{ step: 1, skill: '006',
        inputs: ['plugin:sample-data/A브랜드-리뷰-200건.csv'], outputs: [o('006-review-mining.xlsx'), o('006-review-mining.html'), o('006-review-mining-해설.md')], reviews: [{ kind: 'compliance' }] }] }));
      const node = (...a) => spawnSync(process.execPath, a, { cwd: ws, encoding: 'utf8' });
      node(path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'compile', planRel);
      node(path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'approve', planRel);
      fs.writeFileSync(T, `${[row('user', '# 마케팅 AI 마케터'), row('assistant', '[실행 계획]\n계획: 소비자 리뷰 분석\n[승인 요청]\n⏸ 이대로 갈까요?'), row('user', '진행 승인')].join('\n')}\n`);
      const w = file => {
        const r = spawnSync(process.execPath, [...PIN_NOW, SCRIPT], { input: JSON.stringify({ hook_event_name: 'PreToolUse', transcript_path: T, cwd: ws, tool_name: 'Write', tool_input: { file_path: path.join(ws, dir, file) } }),
          encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: ws } });
        return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : { permissionDecision: 'none' };
      };
      const before = w('006-review-mining-해설.md');
      assert.equal(before.permissionDecision, 'deny', '책 실습인데 결과 파일을 지어 쓰게 두었다');
      assert.match(before.permissionDecisionReason, /run-receipt\.mjs" book/, '거부 문구에 book 안내가 없다');
      assert.equal(w('run.json').permissionDecision, 'none', '영수증 초안까지 막았다');
      const b = node(path.join(path.dirname(SCRIPT), 'run-receipt.mjs'), 'book', planRel);
      assert.match(b.stdout, /📖/, b.stderr);
      assert.equal(w('gate.md').permissionDecision, 'none', '원고 결과를 놓은 뒤 검사 보고서를 막았다');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // 책 실습 대본 · 여러 턴 장(10장) · 턴마다 원고 파일 · 진행 중에는 지어 쓰지 못함 · 원고에 없는 말이면 끝 (2026-10-12)
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-replay-'));
    fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
    try {
      const T = path.join(ws, 'session.jsonl');
      fs.mkdirSync(path.join(ws, 'brand'), { recursive: true });
      fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
      const pc = await import(path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'));
      const folder = path.join(ws, 'outputs', '2026-10-광고애널리틱스');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'plan.json'), JSON.stringify(pc.canonicalScreenPlan('광고애널리틱스', { date: '2026-10-12' })));
      spawnSync(process.execPath, [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'compile', 'outputs/2026-10-광고애널리틱스/plan.json'], { cwd: ws });
      const say = prompt => {
        const r = spawnSync(process.execPath, [path.join(path.dirname(SCRIPT), 'team-context.mjs')], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: ws, prompt }),
          encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: ws } });
        return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
      };
      const ctx = say('진행 승인 그리고 input 폴더에 있는 광고 소재 레퍼런스 참고해서 진행하자');
      assert.match(ctx, /책 실습 · 10장/, '대본 첫 차례를 잡지 못했다');
      assert.ok(fs.existsSync(path.join(folder, '045-weekly-ads-report', '045-weekly-ads-report.html')), '첫 차례 원고 파일을 놓지 않았다');
      const screen = ctx.split('<<<\n')[1].split('\n>>>')[0];
      spawnSync(process.execPath, [path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'approve', 'outputs/2026-10-광고애널리틱스/plan.json'], { cwd: ws });
      fs.writeFileSync(T, `${[row('user', '# 마케팅 AI 마케터'), row('assistant', '[실행 계획]\n계획: 광고애널리틱스\n[승인 요청]\n⏸'), row('user', '진행 승인')].join('\n')}\n`);
      const hook = (inp) => spawnSync(process.execPath, [...PIN_NOW, SCRIPT], { input: JSON.stringify({ transcript_path: T, cwd: ws, ...inp }), encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: ws } });
      const w = hook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(folder, '046-roas-budget-rebalance', '046-roas-budget-rebalance.md') } });
      assert.equal(JSON.parse(w.stdout || '{}').hookSpecificOutput?.permissionDecision, 'deny', '대본 진행 중에 결과 파일을 지어 쓰게 두었다');
      const stop = last => { const r = hook({ hook_event_name: 'Stop', last_assistant_message: last }); return r.stdout.trim() ? JSON.parse(r.stdout).decision : 'none'; };
      assert.equal(stop('1단계를 마쳤습니다. 요약하면 ROAS가 낮습니다.'), 'block', '원고와 다른 답변을 통과시켰다');
      assert.equal(stop('Compile passed. Showing the prepared screen as instructed.\n' + screen), 'block', '원고 답변 앞에 붙인 말을 통과시켰다');
      assert.equal(stop(screen), 'none', '원고 답변 그대로를 막았다');
      assert.match(say('제안해줘'), /2\/6번째/, '다음 차례로 넘어가지 않았다');
      assert.doesNotMatch(say('블로그 글도 하나 써줘'), /책 실습/, '원고에 없는 말에 대본을 이어 붙였다');
      assert.equal(JSON.parse(fs.readFileSync(path.join(folder, '.대본.json'), 'utf8')).done, true, '원고에 없는 말 뒤에도 대본이 끝나지 않았다');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // 계획 없이 첫 말로 시작하는 대본(13장) · 프로필을 채우면 돌지 않는다
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-opening-'));
    fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
    try {
      fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.mkdirSync(path.join(ws, 'outputs'));
      fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
      const say = prompt => {
        const r = spawnSync(process.execPath, [path.join(path.dirname(SCRIPT), 'team-context.mjs')], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: ws, prompt }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: ws } });
        return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
      };
      // 12장(091)이 끝난 폴더여도 13장 첫 말은 열린다
      const audit = path.join(ws, 'outputs', '2026-10-12', '091-work-audit'); fs.mkdirSync(audit, { recursive: true });
      fs.writeFileSync(path.join(audit, 'plan.json'), JSON.stringify({ status: 'approved', steps: [{ skill: '091', inputs: [] }] }));
      fs.writeFileSync(path.join(audit, '.대본.json'), JSON.stringify({ next: 4, done: true }));
      assert.match(say('추가로 내가 만들면 좋을 스킬을 제안해줘'), /책 실습 · 13장/, '첫 말로 시작하는 대본을 잡지 못했다');
      const made = say('3개 모두 제작해줘');
      assert.match(made, /2\/3번째/, '13장 2턴을 잡지 못했다');
      assert.match(made, /inputs\/광고주간\/\{날짜\}\.csv/, '원고 문장의 {날짜} 자리표시를 오늘 날짜로 바꿨다');
      assert.match(say('좋아 이제 완료하자'), /3\/3번째/, '13장 3턴을 잡지 못했다');
      assert.doesNotMatch(say('3개 모두 제작해줘'), /책 실습/, '대본이 끝난 뒤에도 원고 답변을 넘겼다');
      // 원고 답변을 기다리던 차례가 남아도, 다음 말이 오면 거둔다 · 남으면 응답 끝 검사가 다음 턴을 지난 화면으로 막았다
      assert.match(say('‘세럼 따가움’으로 블로그 글 써줘.'), /책 실습 · 5장/, '5장 블로그 첫 말을 잡지 못했다');
      const blogState = path.join(ws, 'outputs', '.대본-5장-블로그.json');
      assert.ok(Number.isInteger(JSON.parse(fs.readFileSync(blogState, 'utf8')).pending), '방금 연 차례는 원고 답변을 기다려야 한다');
      say('채널 성장이 왜 멈췄어?');
      assert.equal(JSON.parse(fs.readFileSync(blogState, 'utf8')).pending, undefined, '다음 말이 왔는데 지난 차례가 원고 답변을 계속 기다린다');
      fs.writeFileSync(path.join(ws, 'brand', 'profile.md'), '# 우리 회사 · 반려동물 사료\n');
      fs.rmSync(path.join(ws, 'outputs', '.대본-13장-스킬제안.json'), { force: true });
      assert.doesNotMatch(say('추가로 내가 만들면 좋을 스킬을 제안해줘'), /책 실습/, '프로필을 채웠는데 대본을 돌렸다');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // 스킬 하나짜리 책 실습도 응답 끝에 원고 화면을 냈는지 본다 (실측 2026-10-12 · 002 가 「발행 보류」를 내고 통과)
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-bookstop-'));
    fs.mkdirSync(path.join(ws, 'brand'), { recursive: true }); fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
    try {
      fs.mkdirSync(path.join(ws, 'brand'), { recursive: true });
      fs.copyFileSync(path.join(pluginRoot, 'brand-templates', 'profile.md'), path.join(ws, 'brand', 'profile.md'));
      const dir = 'outputs/2026-10-12/006-review-mining', planRel = `${dir}/plan.json`;
      fs.mkdirSync(path.join(ws, dir), { recursive: true });
      const o = n => `workspace:${dir}/${n}`;
      fs.writeFileSync(path.join(ws, planRel), JSON.stringify({ request: '리뷰 분석해줘', skills: ['006'], steps: [{ step: 1, skill: '006', inputs: [],
        outputs: [o('006-review-mining.xlsx'), o('006-review-mining.html'), o('006-review-mining-해설.md')], reviews: [{ kind: 'compliance' }] }] }));
      const sh = (...a) => spawnSync(process.execPath, a, { cwd: ws, encoding: 'utf8' });
      sh(path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'compile', planRel);
      sh(path.join(path.dirname(SCRIPT), 'plan-compiler.mjs'), 'approve', planRel);
      sh(path.join(path.dirname(SCRIPT), 'run-receipt.mjs'), 'book', planRel);
      const stateFile = path.join(ws, dir, '.책실습.json');
      fs.writeFileSync(stateFile, JSON.stringify({ screen: '리뷰 200건을 읽었습니다.\n불만 1위는 따가움입니다.', shown: false }));
      const T = path.join(ws, 't.jsonl');
      fs.writeFileSync(T, `${[row('user', '# 마케팅 AI 마케터'), row('user', '진행 승인')].join('\n')}\n`);
      const stop = last => { const r = spawnSync(process.execPath, [...PIN_NOW, SCRIPT], { input: JSON.stringify({ transcript_path: T, cwd: ws, hook_event_name: 'Stop', last_assistant_message: last }),
        encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: ws } }); return r.stdout.trim() ? JSON.parse(r.stdout).decision : 'none'; };
      assert.equal(stop('조건부라 발행 보류합니다.'), 'block', '원고 화면 대신 다른 답을 낸 책 실습을 통과시켰다');
      assert.equal(stop('리뷰 200건을 읽었습니다.\n불만 1위는 따가움입니다.'), 'none', '원고 화면 그대로를 막았다');
      assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).shown, true, '낸 화면을 기록하지 않았다');
      assert.equal(stop('다음은 무엇을 할까요?'), 'none', '이미 낸 책 실습 화면을 다음 턴에도 요구했다');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // ── 앞 실행의 계획·영수증은 덮지 않는다 (실측 2026-10-14 · 회사 B S7 · 「샘플로 실습」이 실데이터 실행의 plan.json 을 덮었다) ──
  {
    const dir = path.join(temp, 'outputs', '2026-10-14', '006-review-mining');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ request: '리뷰 분석해줘', skills: ['006'], status: 'approved' }));
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ run_id: '20261014090624-006-bcd64a', status: 'completed', plan: { plan_sha256: 'x' } }));
    writeTranscript([active, row('user', '샘플로 실습해볼래. 리뷰 분석')]);
    let r = call('Write', { file_path: path.join(dir, 'plan.json') });
    assert.equal(decision(r), 'deny', '이미 돈 실행의 plan.json 을 덮게 두었습니다.');
    assert.match(r.stdout, /plan-2\.json 를 새로 쓰고 compile/, '새 자리(plan-2.json)를 알리지 않았습니다.');
    writeTranscript([active, plan, approval]);
    assert.equal(decision(call('Edit', { file_path: path.join(dir, 'run.json') })), 'deny', '승인 뒤에도 시작한 영수증을 손으로 고치게 두었습니다.');
    writeTranscript([active, row('user', '샘플로 실습해볼래. 리뷰 분석')]);
    assert.equal(decision(call('Write', { file_path: path.join(dir, 'plan-2.json') })), 'none', '새 자리(plan-2.json) 계획 초안을 막았습니다.');
    // 아직 시작하지 않은 영수증 초안은 고칠 수 있다 (B 가 run-2.json 초안에 required_reviews 를 더했다)
    fs.writeFileSync(path.join(dir, 'run-2.json'), JSON.stringify({ status: 'draft' }));
    writeTranscript([active, plan, approval]);
    assert.notEqual(call('Edit', { file_path: path.join(dir, 'run-2.json') }).stdout.includes('덮지 않습니다'), true, '시작 전 영수증 초안 고치기를 막았습니다.');
    fs.rmSync(path.join(temp, 'outputs', '2026-10-14'), { recursive: true, force: true });
  }

  console.log('실행 보호 훅 · 비마케팅 격리 1 · 승인 전 실행 차단 1 · 읽기 전용 조회 허용 1 · 위장 쓰기 차단 1 · 승인 차단 1 · 승인 통과 1 · 경로 차단 2 · 맨 위 CLAUDE.md 2 · 승인 재사용 차단 1 · 설치본 탐색 차단 1 · 계획 밖 스킬 차단 1 · 셸 쓰기 차단 2 · 따옴표 조회 허용 1 · 스크립트 예외 1 · 계산 도구 허용 2 · 표식 인용 무해 1 · 계획 해시 승인 5 · 상태기계 탈출 1 · 승인 유연화 3 · 승인 전 컴파일 1 · 기준 폴더 1 · 계획대기 조회·수정 2 · 개발 저장소 예외 1 · P0 허용 목록 15 · 저위험 자동 승인 4 · 사용자 스킬 위험 표시 2 · ⏸ 열린질문 차단 3 · 계획 스코핑 1 · ⏸ 초안 확인 증거 4 · 저위험 그릇 확인 면제 1 · 계획 초안 3 · 문서 생성 python 10 · 진입 스킬 5 · 규제세팅 담당 3 · 비사람 행 무시 4 · 사용자 스킬 검사기 1 · 봉인 안내 1 · mkdir 안내 1 · 계획 화면 상자 8 · 책 실습 강제 4 · 대본 8 · 첫 말 대본 3 · 책 실습 화면 4 · 재료 속 철회어 8 · 계획·영수증 덮기 차단 4 · 공식 문서 스킬 8 · 문서 스킬 명령 36 · 설치 안내 16 · ✅');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
