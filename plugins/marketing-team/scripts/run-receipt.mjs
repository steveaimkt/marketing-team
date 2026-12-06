#!/usr/bin/env node
/**
 * run-receipt.mjs · 한 번의 마케팅 실행과 검토가 같은 산출물을 가리키는지 봉인한다.
 *
 * 사용:
 *   node scripts/run-receipt.mjs start outputs/.../run.json
 *   node scripts/run-receipt.mjs review outputs/.../run.json \
 *     --kind compliance --status pass --report outputs/.../gate.md --artifact outputs/.../result.md
 *   node scripts/run-receipt.mjs review outputs/.../run.json \
 *     --kind business --perspective 재무 --status approved \
 *     --report outputs/.../review-재무.md --artifact outputs/.../result.md
 *   node scripts/run-receipt.mjs finalize outputs/.../run.json --status completed
 *   node scripts/run-receipt.mjs verify outputs/.../run.json
 *   node scripts/run-receipt.mjs book outputs/.../plan.json      책 실습이면 기준본을 착지에 놓는다
 *
 * run.json 의 `checks` 배열(과 `pii` 블록)이 있으면 finalize·verify 가
 * scripts/output-checks.mjs 를 함께 돌린다 — pii · csv-format · house-style.
 *
 * 요청문·브랜드 데이터는 셸 인수로 받지 않는다. AI가 먼저 run.json 초안을 쓰고 이 도구는
 * 그 파일을 읽는다. 사용자 문자열이 셸 명령으로 해석될 틈을 만들지 않기 위해서다.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from './output-checks.mjs';
import { approvalState, normalizeFormatChoice, applyFormatChoice, scopeFormatChoice, frontmatterField, frontmatterFlag, frontmatterList, bookCheck, userSkills,
  planHash, slotOf, slotName, sealedRun, nextSlot, skillDeclarations, skillNeedsData, skillSampleFallback, workInput, outputRun, workspaceOf, workMode, 실무샘플안내, 표시충돌안내 } from './plan-compiler.mjs';
import { mergeRequiredReviews, requiredReviewsForExecution } from './review-policy.mjs';
import { compileChain } from './chain-compiler.mjs';
import { appendEvent } from './orchestrator-events.mjs';
import { identifierLikeHeaders } from './pii-check.mjs';

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 작업 폴더는 영수증·계획 경로에서 찾는다 · 셸 cwd 가 플러그인 안에 남아 있어도 같은 결과다 (실측 2026-10-14 · 책 실습 11장)
const WORK = path.resolve((process.argv[3] && workspaceOf(process.argv[3], { env: {} })) || process.cwd());
const SCHEMA = 'marketing-team.run/v1';
// 「틀」 · 숫자 자료 없이 절차·틀·체크리스트만 낸 결과 (docs/공통규약.md `[틀]` · 2026-10-14 · 회사 A 067·B 045 가 「실데이터」로 적혔다)
const DATA_MODES = new Set(['실데이터', '샘플', '추정', '혼합', '틀']);
const KINDS = new Set(['business', 'compliance']);
const PERSPECTIVES = new Set(['경영', '재무', '고객', '법무', '브랜드']);
const STATUSES = {
  business: new Set(['approved', 'conditional', 'rejected']),
  compliance: new Set(['pass', 'needs-fix', 'blocked', 'industry-required']),
};
const FINAL = new Set(['completed', 'blocked', 'interrupted', 'save-failed']);

const fail = message => {
  console.error(`🔴 ${message}`);
  process.exit(1);
};

const iso = () => new Date().toISOString();
const cleanId = value => String(value || '').match(/\d{3}/)?.[0] || '';
const posix = value => value.split(path.sep).join('/');

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * 이동 가능한 경로 표기:
 *   workspace:outputs/...  작업 폴더 기준
 *   plugin:sample-data/... 플러그인 패키지 기준
 * 접두사가 없으면 작업 폴더 기준으로 읽되 저장할 때 workspace: 로 정규화한다.
 */
function resolveRef(value, { workspaceOnly = false } = {}) {
  const raw = typeof value === 'string' ? value : value?.path;
  if (!raw) throw new Error('파일 경로가 비었습니다.');
  let base = WORK;
  let body = raw;
  if (raw.startsWith('workspace:')) body = raw.slice('workspace:'.length);
  else if (raw.startsWith('plugin:')) {
    if (workspaceOnly) throw new Error(`작업 폴더 밖에는 쓸 수 없습니다: ${raw}`);
    base = PLUGIN;
    body = raw.slice('plugin:'.length);
  }
  const abs = path.resolve(base, body);
  if (!inside(base, abs)) throw new Error(`허용된 기준 폴더를 벗어났습니다: ${raw}`);
  return {
    abs,
    ref: `${base === PLUGIN ? 'plugin' : 'workspace'}:${posix(path.relative(base, abs))}`,
  };
}

function receiptPath(value) {
  if (!value) fail('run.json 경로가 필요합니다.');
  try {
    const { abs } = resolveRef(value, { workspaceOnly: true });
    if (!/^run(?:-\d+)?\.json$/.test(path.basename(abs)))
      fail('실행 영수증 이름은 run.json 또는 run-2.json 같은 순번 형식이어야 합니다.');
    return abs;
  } catch (error) {
    fail(error.message);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${posix(path.relative(WORK, file))} 를 읽지 못했습니다: ${error.message}`);
  }
}

function writeJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function refreshUsage(run, delta = {}) {
  const started = Date.parse(run.started_at || iso());
  const usage = run.usage || { tool_calls: 0, review_rounds: 0, wall_minutes: 0, warnings: [] };
  usage.tool_calls += Number(delta.tool_calls || 0);
  usage.review_rounds += Number(delta.review_rounds || 0);
  usage.wall_minutes = Math.max(0, Number(((Date.now() - started) / 60000).toFixed(2)));
  const limits = run.budget || {};
  for (const [field, label] of [['tool_calls', '도구 호출'], ['wall_minutes', '실행 시간'], ['review_rounds', '검토 라운드']]) {
    const limit = Number(limits[field] || 0);
    if (limit > 0 && usage[field] > limit) {
      const warning = `${label} 소프트 예산 초과: ${usage[field]} > ${limit}`;
      if (!usage.warnings.includes(warning)) usage.warnings.push(warning);
    }
  }
  run.usage = usage;
  return usage;
}

function emit(file, run, type, detail = {}) {
  try { appendEvent(WORK, run, type, { receipt: `workspace:${posix(path.relative(WORK, file))}`, ...detail }); }
  catch (error) { console.warn(`🟡 이벤트 기록 실패: ${error.message}`); }
}

async function hashFile(file) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function snapshot(value, options = {}) {
  const { abs, ref } = resolveRef(value, options);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`파일이 없습니다: ${ref}`);
  return { path: ref, sha256: await hashFile(abs) };
}

let skillIndex;
function skills() {
  if (skillIndex) return skillIndex;
  skillIndex = new Map();
  const root = path.join(PLUGIN, '100-skills');
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      // _보류/ 는 등록되지 않은 스킬을 보관하는 폴더다. 배제하지 않으면
      // 같은 id를 쓰는 보류 스킬이 등록 스킬 계약을 조용히 덮어쓴다
      // (실측 2026-09-13 · 8장 052 ID 충돌).
      if (entry.isDirectory() && entry.name === '_보류') continue;
      if (entry.isDirectory()) walk(target);
      else if (entry.name === 'SKILL.md') {
        const text = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
        const id = cleanId(frontmatterField(text, 'id'));
        const name = frontmatterField(text, 'name');
        if (id) skillIndex.set(id, {
          id,
          name,
          path: target,
          pii: frontmatterFlag(text, 'pii'),
          gate: frontmatterFlag(text, 'gate'),
          review: frontmatterField(text, 'review').split(/[·,]/).map(part => part.trim()).filter(Boolean),
          writesTo: frontmatterList(text, 'writes_to').filter(value => value.startsWith('outputs/') && path.extname(value)),
        });
      }
    }
  };
  walk(root);
  // 사용자 스킬(brand/my-skills · 101~199) · 규칙은 plan-compiler 의 userSkills 하나다
  for (const [id, d] of userSkills(WORK).map) {
    if (!skillIndex.has(id)) skillIndex.set(id, { id, name: d.name, path: d.path, user: true, pii: d.pii, gate: d.gate, review: d.review,
      writesTo: d.writesTo.filter(value => value.startsWith('outputs/') && path.extname(value)) });
  }
  return skillIndex;
}

async function skillSnapshot(value) {
  const id = cleanId(typeof value === 'string' ? value : value?.id);
  const found = skills().get(id);
  if (!found) throw new Error(`스킬 ${id || value}을 찾지 못했습니다.`);
  return {
    id,
    name: found.name,
    path: found.user ? `workspace:${posix(path.relative(WORK, found.path))}` : `plugin:${posix(path.relative(PLUGIN, found.path))}`,
    sha256: await hashFile(found.path),
    pii: found.pii,
    gate: found.gate,
    review: found.review,
    writes_to: found.writesTo,
  };
}

function normalizePii(value, inputRows) {
  if (!value || typeof value !== 'object') throw new Error('pii:true 스킬은 run.json 초안에 pii 블록이 필요합니다.');
  if (!value.source) throw new Error('pii.source가 비었습니다. 개인정보 원본 경로를 적으세요.');
  const source = resolveRef(value.source).ref;
  if (!inputRows.some(item => item.path === source))
    throw new Error(`pii.source는 이 실행의 inputs에도 있어야 합니다: ${source}`);
  const idColumns = Array.isArray(value.id_columns)
    ? value.id_columns.map(item => String(item).trim()).filter(Boolean)
    : [];
  if (!idColumns.length) {
    // 빈 배열은 「원본에 식별자 열이 없다」는 선언이다 (실측 2026-09-23 · 006 샘플 리뷰).
    // 빠뜨린 것과 구분하려고 배열을 명시해야 하고, 원본 머리글로 확인한다.
    if (!Array.isArray(value.id_columns))
      throw new Error('pii.id_columns가 비었습니다. 식별자 열 이름을 적으세요. 원본에 식별자 열이 없으면 "id_columns": [] 로 적으세요.');
    const like = identifierLikeHeaders(resolveRef(value.source).abs);
    if (like === null)
      throw new Error(`pii.id_columns를 비웠지만 원본(${source})이 CSV 가 아니라 식별자 열이 없는지 확인할 수 없습니다. 식별자 열 이름을 적으세요.`);
    if (like.length)
      throw new Error(`pii.id_columns를 비웠지만 원본에 식별자로 보이는 열이 있습니다: ${like.join(' · ')} — id_columns 에 적으세요.`);
  }
  const surrogate = String(value.surrogate_column || '').trim();
  return {
    source,
    id_columns: idColumns,
    ...(surrogate ? { surrogate_column: surrogate } : {}),
  };
}

/**
 * `review:` · `gate: true` 를 선언한 스킬은 required_reviews 에 그 검토가 있어야 한다.
 *
 * 실측 2026-08-22 · 08-27 · 08-30 — 「판단이 갈리면 부른다」도, 「주제로 부른다」도
 * 호출 0회였다. `pii` 는 블록을 강제하고 나서야 멈췄다. 같은 모양으로 닫는다.
 * 이 검사가 없으면 검토 의무가 있는 60개 중 52개가 「AI 마케터가 기억하기」에 달려 있다.
 */
/**
 * 같은 폴더에 plan.json 이 있으면 **승인된 계획**과 대조한다.
 * 계획이 없으면 예전 run/v1 경로 그대로 간다 (하위 호환).
 *
 * 실측 2026-08-30 — 중급이 계획에 없던 HTML 을 만들었고, 고급이 지정 순서를 바꿔 돌았다.
 * 승인의 대상이 문장이 아니라 해시여야 그 둘을 대조할 수 있다.
 */
/**
 * 이 영수증의 계획 파일 · run.json ↔ plan.json · run-2.json ↔ plan-2.json (같은 날 다시 돌리기 · plan-compiler 와 같은 규칙).
 * plan-N.json 이 없으면 예전처럼 plan.json 을 본다 · 단 그 plan.json 이 앞 실행(run.json)의 계획이면 쓰지 않는다.
 */
function pairedPlanFile(receiptFile) {
  const dir = path.dirname(receiptFile);
  const n = slotOf(receiptFile) || 1;
  const own = path.join(dir, slotName('plan', n));
  if (n === 1 || fs.existsSync(own)) return fs.existsSync(own) ? own : null;
  const first = path.join(dir, 'plan.json');
  if (!fs.existsSync(first)) return null;
  try {
    const run = sealedRun(dir, 1);
    if (run?.plan?.plan_sha256 && run.plan.plan_sha256 === planHash(JSON.parse(fs.readFileSync(first, 'utf8'))))
      throw new Error(`${slotName('run', n)} 의 계획은 ${slotName('plan', n)} 입니다 · plan.json 은 앞 실행(run.json · ${run.run_id})의 계획이라 쓰지 않습니다 · ${slotName('plan', n)} 을 쓰고 compile·approve 하세요`);
  } catch (error) { if (/의 계획은/.test(error.message)) throw error; }
  return first;
}

function validateApprovedPlan(receiptFile, skillRows, outputRows, requiredRows, formatChoice) {
  const planFile = pairedPlanFile(receiptFile);
  if (!planFile) return null;
  let plan;
  try { plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); }
  catch (error) { throw new Error(`plan.json 을 읽지 못했습니다: ${error.message}`); }

  const state = approvalState(plan);
  if (!state.ok) throw new Error(`승인된 계획이 아닙니다: ${state.reason}`);

  const planFormat = normalizeFormatChoice(plan.형식, 'plan.json 의');
  if (JSON.stringify(planFormat) !== JSON.stringify(formatChoice || null))
    throw new Error('승인한 계획과 그릇이 다릅니다. 형식은 G2 에서 정하고 승인과 함께 봉인합니다.');

  const planned = (plan.skills || []).map(String);
  const actual = skillRows.map(item => item.id);
  if (planned.join(',') !== actual.join(','))
    throw new Error(`승인한 계획과 스킬·순서가 다릅니다: 계획 ${planned.join('→')} · 실행 ${actual.join('→')}`);

  // 접두사 없는 outputs/… 는 workspace:outputs/… 와 같은 파일이다 · 영수증과 같은 규칙(resolveRef)으로 맞춘다
  // (실측 2026-09-22 · 빈 폴더 실행 — 계획은 outputs/…, 영수증은 workspace:outputs/… 로 적어 같은 파일이 「계획에 없는 산출물」이 됐다)
  const asRef = value => { try { return resolveRef(String(value)).ref; } catch { return String(value); } };
  const plannedOutputs = new Set((plan.steps || []).flatMap(step => (step.outputs || []).map(asRef)));
  // 계획은 최종 그릇만 적는다 · 같은 자리의 .md 초안은 그 최종의 앞 단계라 계획 안이다
  // (실측 2026-09-22 · 작동 검토 #4 — 045 html·046 docx 계획에서 초안 .md 로 start 하면
  // 「계획에 없는 산출물」로 막혔고, 계획에 .md 를 넣으면 compile 이 계약 위반으로 막았다)
  for (const ref of [...plannedOutputs]) plannedOutputs.add(path.posix.join(path.posix.dirname(ref), 초안이름(ref)));
  // 이름을 실행 중에 정하는 자리({NNN}-{slug} · 092 가 만드는 새 스킬 폴더)는 계획에서 미리 알 수 없다.
  // 계획이 자리표시 그대로 적었거나 다른 이름을 짐작해 적었어도, 같은 writes_to 자리·같은 날짜면 계획 안이다
  // (실측 2026-10-14 · 092 가 새 스킬 이름을 정한 뒤 「계획에 없는 산출물」로 막혀 승인을 두 번 받았다).
  const 자리틀 = skillRows.flatMap(row => row.writes_to || []).filter(v => 이름자리.test(v)).map(v => 틀식(`workspace:${v}`));
  const planned자리 = [...plannedOutputs].filter(ref => 이름자리.test(ref)).map(ref => 틀식(ref));
  const 자리안 = ref => planned자리.some(re => re.test(ref)) || 자리틀.some(re => {
    const day = (ref.match(re) || [])[1];
    return day && [...plannedOutputs].some(p => (p.match(re) || [])[1] === day);
  });
  for (const row of outputRows) {
    if (!plannedOutputs.has(row.path) && !자리안(row.path))
      throw new Error(`승인한 계획에 없는 산출물입니다: ${row.path} · 새 계획으로 다시 승인받으세요.`);
  }
  const plannedReviews = new Set((plan.steps || []).flatMap(step =>
    (step.reviews || []).map(r => `${r.kind}:${r.perspective || ''}`)));
  for (const key of plannedReviews) {
    const [kind, perspective] = key.split(':');
    if (!requiredRows.some(row => row.kind === kind && (kind !== 'business' || row.perspective === perspective)))
      throw new Error(`승인한 계획의 검토가 required_reviews 에 없습니다: ${key}`);
  }
  let graphNodes = [];
  try { graphNodes = compileChain(plan).nodes || []; } catch { graphNodes = []; }
  const steps = (plan.steps || []).map((step, index) => ({
    step: index + 1,
    skill: String(step.skill || '').trim(),
    ...(graphNodes[index]?.pause_before ? { pause_before: graphNodes[index].pause_before } : {}),
    status: 'pending',
    inputs: (step.inputs || []).map(String),
    outputs: (step.outputs || []).map(String),
    consumed: {},          // 완료 시점에 이 단계가 실제로 먹은 앞 산출물 지문
    started_at: null,
    completed_at: null,
  }));
  return { plan_sha256: state.current, plan_id: plan.plan_id || null, steps, budget: plan.budget || null };
}

function validateReviewCoverage(skillRows, requiredRows) {
  const missing = [];
  for (const skill of skillRows) {
    for (const perspective of skill.review || []) {
      if (!PERSPECTIVES.has(perspective)) {
        missing.push(`스킬 ${skill.id}의 review 관점을 모릅니다: ${perspective} (${[...PERSPECTIVES].join(' · ')})`);
        continue;
      }
      const found = requiredRows.some(row => row.kind === 'business' && row.perspective === perspective);
      if (!found) missing.push(`스킬 ${skill.id}은 review: ${perspective} 다. required_reviews 에 business:${perspective} 를 넣으세요.`);
    }
    if (skill.gate && !requiredRows.some(row => row.kind === 'compliance'))
      missing.push(`스킬 ${skill.id}은 gate: true 인 대외 발행물이다. required_reviews 에 compliance 를 넣으세요.`);
  }
  if (missing.length) throw new Error(missing.join(' / '));
}

/**
 * 데이터 표시는 실제로 쓴 근거로 정한다 (2026-10-14 · 검토 P0 「프로필 찼음 → 실데이터」).
 * 입력이나 프로필에 plugin:sample-data/ 가 하나라도 있으면 「실데이터」를 받지 않는다 · 던진다.
 * 작업 폴더 자료와 샘플이 섞였는데 「샘플」이면 「혼합」이 맞다고 알린다 · 돌려준 문장은 경고다.
 * start 에서 막고, finalize·verify 는 inspect 에서 같은 검사를 한다 (봉인 뒤 run.json 을 고쳐도 잡는다).
 *
 * 무엇을 우리 자료로 세나 (2026-10-14 · v0.72.31 실측)
 *   brand/ · 회사 양식(inputs/양식/ · 프로필 §8) · 레퍼런스·좋았던 글 같은 참고 자료는 우리 자료가 아니다 (plan-compiler workInput)
 *   앞 결과(workspace:outputs/…)는 그 결과를 낸 영수증의 data_mode 를 이어받는다 · 샘플로 만든 결과는 샘플이다
 *     (책 실습 4장 011 · 샘플로 만든 006·002 결과를 읽었는데 「혼합이 맞다」고 했다)
 *   자료를 읽어야 하는 스킬(plan-compiler skillNeedsData · 045·067 등)이 우리 자료도 샘플도 없이 「실데이터」면 받지 않는다 ·
 *     숫자 없이 틀만 만들었으면 「틀」, 가정한 숫자로 채웠으면 「추정」이다. 프로필만으로 만드는 생성 스킬(카피 등)은 「실데이터」 그대로다.
 */
/**
 * 쓴 근거를 세 가지로 나눈다 · { 실데이터, 샘플, 추정 } · 영수증에 data_basis 로 남긴다 (재검토 2026-10-15 · P1 추정 전달)
 *   샘플 · plugin:sample-data/ · 샘플(이나 샘플이 든 혼합)로 만든 앞 결과
 *   추정 · 「추정」으로 만든 앞 결과 · 추정이 든 혼합의 앞 결과
 *   실데이터 · 작업 폴더의 업무 자료(workInput) · 실데이터(나 실제 자료가 든 혼합)로 만든 앞 결과
 * 앞 결과가 「혼합」인데 그 영수증에 data_basis 가 없으면(이 판 전) 예전처럼 샘플과 실데이터 둘 다로 센다.
 * 이번 실행이 만드는 파일(체인의 앞 단계 산출물)은 세지 않는다 · 「틀」로 만든 앞 결과는 숫자 근거가 아니라 세지 않는다.
 */
function dataBasis(inputRows = [], profile = null, outputRows = []) {
  const 이번결과 = new Set(outputRows.map(r => String(r?.path ?? r)));
  const basis = { 실데이터: [], 샘플: [], 추정: [] };
  for (const r of [...inputRows, ...(profile?.path ? [{ path: profile.path, profile: true }] : [])]) {
    const ref = String(r?.path ?? r);
    if (ref.startsWith('plugin:sample-data/')) { basis.샘플.push(ref); continue; }
    if (r.profile || !ref.startsWith('workspace:') || 이번결과.has(ref)) continue;
    const 앞 = ref.startsWith('workspace:outputs/') ? outputRun(WORK, ref) : null;
    const mode = 앞?.data_mode || null;
    const 세부 = 앞?.data_basis;
    const 있음 = key => Array.isArray(세부?.[key]) && 세부[key].length > 0;
    if (mode === '샘플' || (mode === '혼합' && (세부 ? 있음('샘플') : true))) basis.샘플.push(ref);
    if (mode === '추정' || (mode === '혼합' && 있음('추정'))) basis.추정.push(ref);
    if (mode === '실데이터' || (mode === '혼합' && (세부 ? 있음('실데이터') : true)) || (!mode && workInput(WORK, ref))) basis.실데이터.push(ref);
  }
  return basis;
}

/**
 * 데이터 표시는 실제로 쓴 근거로 정한다 (2026-10-14 · 검토 P0 「프로필 찼음 → 실데이터」).
 * 입력이나 프로필에 plugin:sample-data/ 가 하나라도 있으면 「실데이터」를 받지 않는다 · 던진다.
 * 앞 결과가 추정이면 「실데이터」를 받지 않는다 · 실제 자료와 섞였으면 「혼합」, 전부 추정이면 「추정」 (재검토 2026-10-15).
 * 작업 폴더 자료와 샘플이 섞였는데 「샘플」이면 「혼합」이 맞다고 알린다 · 돌려준 문장은 경고다.
 * start 에서 막고, finalize·verify 는 inspect 에서 같은 검사를 한다 (봉인 뒤 run.json 을 고쳐도 잡는다).
 *
 * 무엇을 우리 자료로 세나 (2026-10-14 · v0.72.31 실측)
 *   brand/ · 회사 양식(inputs/양식/ · 프로필 §8) · 레퍼런스·좋았던 글 같은 참고 자료는 우리 자료가 아니다 (plan-compiler workInput)
 *   앞 결과(workspace:outputs/…)는 그 결과를 낸 영수증의 data_mode(와 data_basis)를 이어받는다 · 샘플로 만든 결과는 샘플이다
 *     (책 실습 4장 011 · 샘플로 만든 006·002 결과를 읽었는데 「혼합이 맞다」고 했다)
 *   자료를 읽어야 하는 스킬(plan-compiler skillNeedsData · 045·067 등)이 그 스킬의 자료 없이 「실데이터」면 받지 않는다 ·
 *     그 스킬의 자료인지는 계획과 같은 기준이다(relevantInput · 자료 칸 낱말·확장자 · 리뷰 csv 는 045 광고 자료가 아니다) ·
 *     체인은 단계마다 본다 · 앞 단계 산출물을 입력으로 받은 단계는 자료가 있다 ·
 *     숫자 없이 틀만 만들었으면 「틀」, 가정한 숫자로 채웠으면 「추정」이다. 프로필만으로 만드는 생성 스킬(카피 등)은 「실데이터」 그대로다.
 */
function checkDataMode(mode, inputRows = [], profile = null, { skills: skillRows = [], outputs: outputRows = [], steps = null } = {}) {
  const { 실데이터: 우리, 샘플, 추정 } = dataBasis(inputRows, profile, outputRows);
  if (mode === '실데이터' && 샘플.length) {
    throw new Error(`쓴 근거에 샘플 자료가 있어 data_mode 「실데이터」로 적을 수 없습니다: ${샘플.join(' · ')} · `
      + (우리.length ? '작업 폴더 자료와 샘플이 섞였으면 「혼합」으로 적으세요.' : '전부 샘플이면 「샘플」, 우리 자료와 섞였으면 「혼합」으로 적으세요.'));
  }
  if (mode === '실데이터' && 추정.length) {
    throw new Error(`쓴 근거에 추정으로 만든 앞 결과가 있어 data_mode 「실데이터」로 적을 수 없습니다: ${추정.join(' · ')} · `
      + (우리.length ? '실제 자료와 추정이 섞였으면 「혼합」으로 적고, 추정 수치를 쓴 부분은 결과에 [추정]으로 남기세요.' : '전부 추정이면 「추정」으로 적으세요.'));
  }
  if (mode === '실데이터') {
    const decl = skillDeclarations(WORK);
    const 기록있음 = (() => { try { return fs.readFileSync(path.join(WORK, 'logs', 'build-log.md'), 'utf8').trim().length > 0; } catch { return false; } })();
    const 입력 = inputRows.map(r => String(r?.path ?? r));
    const need = [];
    const produced = new Set();
    skillRows.forEach((row, i) => {
      const d = decl.get(cleanId(row?.id ?? row));
      const st = Array.isArray(steps) ? steps[i] : null;
      if (d && skillNeedsData(d) && !(/build-log/.test(skillSampleFallback(d)?.file || '') && 기록있음)) {
        const mine = [...(st?.inputs || []).map(String), ...입력];
        // 단계가 없으면(계획 없이 연 영수증) 두 번째 스킬부터는 앞 스킬의 결과를 받는다고 본다
        const ok = (!st && i > 0) || mine.some(ref => workInput(WORK, ref, d, { produced }));
        if (!ok) need.push(d);
      }
      for (const o of st?.outputs || []) produced.add(String(o));
    });
    if (need.length) {
      const 안맞음 = 우리.length ? ` · 적은 입력(${우리.join(' · ')})은 이 자료가 아닙니다` : '';
      throw new Error(`${need.map(d => `스킬 ${d.id}, ${d.name}. 읽는 자료는 「${skillNeedsData(d)}」입니다.`).join(' ')} 이 자료가 입력에 없어 data_mode 「실데이터」로 적을 수 없습니다${안맞음} · `
        + '숫자 없이 틀만 만들었으면 「틀」, 가정한 숫자로 채웠으면 「추정」으로 적으세요 · 대화로 받은 자료로 만들었으면 inputs/ 에 저장해 입력으로 적습니다. brand/ 와 회사 양식은 업무 자료가 아닙니다.');
    }
  }
  if (mode === '샘플' && 샘플.length && (우리.length || 추정.length))
    return `${우리.length ? `작업 폴더 자료(${우리.join(' · ')})` : `추정으로 만든 앞 결과(${추정.join(' · ')})`}와 샘플이 섞였습니다 · data_mode 는 「혼합」이 맞습니다.`;
  if (mode === '추정' && 우리.length && 추정.length)
    return `실제 자료(${우리.join(' · ')})와 추정으로 만든 앞 결과가 섞였습니다 · data_mode 는 「혼합」이 맞습니다.`;
  return '';
}

/** 이번 실행이 「책」·「실습」·「실무」 중 무엇인가 · 짝 계획(plan.json)과 영수증 초안의 실습·실무 표시를 함께 본다 */
function runWorkMode(file, draft) {
  let plan = null;
  const pf = pairedPlanFile(file);   // 짝이 어긋났으면 그 오류가 먼저다
  try { if (pf) plan = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch { plan = null; }
  const flags = { 실습: draft.실습 === true || plan?.실습 === true, 실무: draft.실무 === true || plan?.실무 === true };
  if (flags.실습 && flags.실무) throw new Error(표시충돌안내);
  return { mode: workMode(flags, WORK), flags, steps: Array.isArray(plan?.steps) ? plan.steps : null };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// writes_to 의 이름 자리 · {날짜} 말고 실행 중에 정하는 것({NNN}·{slug} 등)
const 이름자리 = /\{(?!날짜\})[^{}/]+\}/;
/** 경로 틀을 정규식으로 · {날짜} 는 잡아 두고(첫 묶음) {NNN} 은 세 자리, 나머지 자리는 / 없는 아무 이름 */
function 틀식(template) {
  const body = escapeRegex(String(template))
    .replace(/\\\{날짜\\\}/g, '(\\d{4}-\\d{2}-\\d{2})')
    .replace(/\\\{NNN\\\}/g, '\\d{3}')
    .replace(/\\\{[^{}/]+?\\\}/g, '[^/]+');
  return new RegExp(`^${body}$`);
}

/** 산출물이 주 스킬 폴더 아래 하위 폴더에 있어도 되나 · writes_to 가 그 하위 자리({NNN}-{slug}/ 등)를 적었을 때만 */
function 하위자리(skillRows, receiptDir, abs) {
  const rel = posix(path.relative(receiptDir, abs));
  if (!rel.includes('/') || rel.startsWith('..')) return false;
  return skillRows.some(row => (row.writes_to || []).some(v => {
    const parts = v.split('/');
    if (parts.length <= 4) return false;   // outputs/{날짜}/{폴더}/파일 · 하위 자리 없음
    return 틀식(parts.slice(3).join('/')).test(rel);
  }));
}

// 초안 이름 · 정본 파일명의 확장자만 .md 로 바꾼 것
//   왜: 2026-09-09 · 「내용을 먼저 보고 형식을 고른다」로 계약이 바뀌었다.
//       모든 실행은 .md 초안을 먼저 낸다. 최종 형식은 사용자가 고른 뒤에 만든다.
//       초안은 최종과 같은 폴더에 함께 남는다 — 형식만 다시 만들면 되게 하려는 것이다.
export function 초안이름(정본) {
  return path.posix.basename(정본).replace(/\.[^.]+$/, '.md');
}

function validateExecutionContract(file, skillRows, outputRows, formatChoice, 단계) {
  const ids = skillRows.map(item => item.id);
  const expected = skillRows.flatMap(item => item.writes_to || []).map(value => path.posix.basename(value));
  if (!expected.length) throw new Error(`스킬 ${ids.join('→')}의 writes_to 파일 계약을 찾지 못했습니다.`);
  const 최종 = applyFormatChoice([...new Set(expected)], formatChoice);
  const 초안 = [...new Set(최종.map(초안이름))];
  // 초안 단계 — .md 초안만 낸다. 최종 형식은 아직 없어도 된다
  // 최종 단계 — 최종 형식이 다 있어야 하고, 초안은 함께 있어도 된다
  const uniqueExpected = 단계 === '초안' ? 초안 : 최종;
  const 덤 = 단계 === '초안' ? [] : 초안;
  const actual = outputRows.map(item => path.posix.basename(item.path.replace(/^workspace:/, '')));
  const uniqueActual = new Set(actual);
  // 재실행 산출물 1:1 계약 (P1 · 2026-08-30 최종 검토 · plan-compiler 와 같은 규칙) —
  // 이름-2.md 는 정본 이름.md 의 재실행이다. 정본 하나에 실제 파일이 정확히 하나,
  // 재실행 순번은 한 실행 전체에서 하나여야 한다. 정확 일치를 먼저 보므로 기존 계약은 안 깨진다.
  const parseOut = out => {
    const m = out.match(/^(.*)-(\d+)(\.[a-z0-9]+)$/i);
    return m ? { canon: m[1] + m[3], ord: m[2] } : { canon: out, ord: '1' };
  };
  const canonOf = out => (uniqueExpected.includes(out) ? out : (uniqueExpected.includes(parseOut(out).canon) ? parseOut(out).canon : null));
  const matchCount = new Map(uniqueExpected.map(name => [name, 0]));
  const ords = new Set();
  const extra = [];
  const canonOfActual = new Map(); // 파일명 → 정본 파일명, 아래 체인 폴더 검사가 재사용한다
  for (const out of uniqueActual) {
    const canon = canonOf(out);
    // 최종 단계에서 초안 .md 가 함께 있는 것은 계약대로다 (2026-09-09)
    if (canon === null && 덤.includes(parseOut(out).canon)) { canonOfActual.set(out, parseOut(out).canon); continue; }
    if (canon === null) { extra.push(out); continue; }
    canonOfActual.set(out, canon);
    matchCount.set(canon, matchCount.get(canon) + 1);
    ords.add(out === canon ? '1' : parseOut(out).ord);
  }
  const missing = uniqueExpected.filter(name => (matchCount.get(name) || 0) === 0);
  const duplicated = uniqueExpected.filter(name => (matchCount.get(name) || 0) > 1);
  if (missing.length) throw new Error(`writes_to 필수 산출물이 outputs에 없습니다: ${missing.join(' · ')}`);
  if (extra.length) throw new Error(`writes_to에 없는 산출물은 이 실행에 추가할 수 없습니다: ${extra.join(' · ')}`);
  if (duplicated.length) throw new Error(`같은 정본에 산출물이 2개 이상 대응합니다 — 한 실행에 하나입니다: ${duplicated.join(' · ')}`);
  if (ords.size > 1) throw new Error(`재실행 순번이 섞였습니다(${[...ords].sort().join('·')}) — 한 실행의 산출물은 같은 순번을 씁니다.`);
  if (actual.length !== uniqueActual.size) throw new Error('outputs에 같은 파일명이 중복됐습니다.');

  // ⭐ 초안 .md 가 실제로 있었는지 — writes_to 에 .md 를 약속한 스킬은(최종 그릇이
  // .md 가 아니게 바뀌어도) 그 정본에서 파생된 .md 후보 중 하나가 outputs 안에
  // 실제로 있어야 한다 (§H 「모든 실행은 .md 초안을 먼저 낸다」). 이 실행 자신의
  // outputs 만 본다 — 다른 실행·원장을 보지 않는다.
  //
  // 실측 2026-09-15 · 원고소스(v9) production 표본 14건 대조 — writes_to 에 .md 가
  // 아예 없는 스킬(100개 중 14개 · 005·023·025·045·051·062·063·067·072·081·082·085·087·093)은
  // 이 검사에서 뺀다. 안 빼면 그 스킬들의 실제 완료 실행을 전부 거짓 거부한다.
  // 초안이름()을 각 정본에(대표 하나가 아니라 전부에) 적용하므로 「-해설.md」처럼
  // writes_to 가 스스로 다른 이름을 쓰는 산출물도 그대로 후보에 들어간다 — 100개
  // 스킬 전수 조사 결과 「-해설.md」 말고 다른 접미 변형은 없었다.
  const skillOfCanonForMd = new Map();
  const skillExpectsMd = new Map();
  for (const row of skillRows) {
    const rawNames = [...new Set((row.writes_to || []).map(v => path.posix.basename(v)))];
    skillExpectsMd.set(row.id, rawNames.some(name => name.endsWith('.md')));
    for (const name of rawNames) {
      const 새 = formatChoice?.[name];
      const 바뀐 = 새 ? name.replace(/\.[^.]+$/, `.${새}`) : name;
      for (const candidate of [바뀐, 초안이름(바뀐)]) if (!skillOfCanonForMd.has(candidate)) skillOfCanonForMd.set(candidate, row.id);
    }
  }
  const mdSatisfied = new Set();
  for (const canon of canonOfActual.values()) {
    if (!canon.endsWith('.md')) continue;
    const owner = skillOfCanonForMd.get(canon);
    if (owner) mdSatisfied.add(owner);
  }
  const missingDraft = skillRows.filter(row => skillExpectsMd.get(row.id) && !mdSatisfied.has(row.id));
  if (missingDraft.length)
    throw new Error(`writes_to 에 .md 를 약속한 스킬의 초안이 outputs 에 없습니다: ${missingDraft.map(r => r.id).join(' · ')}`);

  const receiptDir = path.dirname(file);
  const receiptRel = posix(path.relative(WORK, receiptDir));

  // 이름 있는 체인은 스킬마다 자기 폴더를 쓰고, run.json 이 있는 프로젝트 폴더 아래 나란히
  // 둔다 — 마지막 스킬 폴더 하나로 몰지 않는다 (ai-marketer SKILL.md 「착지」 §G3과 같은 규칙).
  // 실측 2026-09-14·09-15 · 8장 015→053→051→052, 10장 045→046→043 이 전부 마지막 스킬
  // 폴더로 몰려 저장됐다 — 문서만 고치고 이 코드를 그대로 두면 다시 같은 일이 난다.
  let chainName = null;
  let planFile = null;
  try { planFile = pairedPlanFile(file); } catch { planFile = null; }
  if (planFile && fs.existsSync(planFile)) {
    try { chainName = JSON.parse(fs.readFileSync(planFile, 'utf8')).chain || null; } catch { /* plan.json 이 아직 없거나 못 읽으면 옛 규칙대로 간다 */ }
  }

  if (chainName && skillRows.length > 1) {
    if (!/^outputs\/\d{4}-\d{2}(-\d{2})?-.+$/.test(receiptRel))
      throw new Error(`이름 있는 체인(${chainName})의 run.json은 프로젝트 폴더 outputs/{YYYY-MM}-{프로젝트명}/ 에 두세요: ${receiptRel}`);
    const folderOf = row => row.writes_to?.[0]?.split('/')[2] || null;
    const skillOfCanon = new Map();
    for (const row of skillRows) {
      const folder = folderOf(row);
      if (!folder) continue;
      const own = [...new Set((row.writes_to || []).map(v => path.posix.basename(v)))];
      const names = applyFormatChoice(own, scopeFormatChoice(own, formatChoice));
      for (const name of [...names, ...names.map(초안이름)]) if (!skillOfCanon.has(name)) skillOfCanon.set(name, { id: row.id, folder });
    }
    for (const item of outputRows) {
      const base = path.posix.basename(item.path.replace(/^workspace:/, ''));
      const canon = canonOfActual.get(base);
      const owner = canon ? skillOfCanon.get(canon) : null;
      const { abs } = resolveRef(item.path, { workspaceOnly: true });
      const parent = path.dirname(abs);
      if (!owner || path.basename(parent) !== owner.folder)
        throw new Error(`${owner ? `${owner.id}의 ` : ''}산출물은 자기 폴더 ${owner ? `${owner.folder}/` : ''} 에 저장해야 합니다 — 다른 스킬 폴더에 모으지 않습니다: ${item.path}`);
      if (path.dirname(parent) !== receiptDir)
        throw new Error(`${owner.id}의 폴더 ${owner.folder}/ 는 run.json과 같은 프로젝트 폴더 아래에 있어야 합니다: ${item.path}`);
    }
  } else {
    const mainTemplate = skillRows.at(-1).writes_to?.[0];
    const mainFolder = mainTemplate?.split('/')[2];
    if (!mainFolder || !new RegExp(`^outputs/\\d{4}-\\d{2}-\\d{2}/${escapeRegex(mainFolder)}$`).test(receiptRel))
      throw new Error(`run.json은 주 스킬 폴더 outputs/{날짜}/${mainFolder || '{번호}-{슬러그}'}/에 두세요: ${receiptRel} · 같은 날 다시 돌리면 폴더는 그대로 두고 plan-2.json · run-2.json · 산출물 -2 처럼 순번만 붙입니다`);
    for (const item of outputRows) {
      const { abs } = resolveRef(item.path, { workspaceOnly: true });
      // writes_to 가 주 스킬 폴더 아래 하위 자리를 적었으면 그 자리는 같은 폴더다 (092 · {NNN}-{slug}/SKILL.md · 2026-10-14)
      if (path.dirname(abs) !== receiptDir && !하위자리(skillRows, receiptDir, abs))
        throw new Error(`조합 산출물은 run.json과 같은 주 스킬 폴더에 모아야 합니다: ${item.path}`);
    }
  }
}

function argsOf(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) out._.push(token);
    else {
      const key = token.slice(2);
      const next = argv[i + 1];
      out[key] = next && !next.startsWith('--') ? (i++, next) : true;
    }
  }
  return out;
}

function normalizeRequired(value, outputRefs) {
  const item = typeof value === 'string' ? { kind: value } : { ...value };
  if (!KINDS.has(item.kind)) throw new Error(`검토 종류가 잘못됐습니다: ${item.kind}`);
  if (item.kind === 'business' && !PERSPECTIVES.has(item.perspective))
    throw new Error(`사업 검토 perspective는 ${[...PERSPECTIVES].join(' · ')} 중 하나여야 합니다.`);
  if (!item.artifact) throw new Error(`${item.kind} 필수 검토에는 artifact가 필요합니다.`);
  const artifact = resolveRef(item.artifact, { workspaceOnly: true }).ref;
  if (!outputRefs.has(artifact)) throw new Error(`필수 검토 대상이 outputs에 없습니다: ${artifact}`);
  return item.kind === 'business'
    ? { kind: item.kind, perspective: item.perspective, artifact }
    : { kind: item.kind, artifact };
}

function reviewKey(value) {
  return `${value.kind}:${value.perspective || ''}:${value.artifact || ''}`;
}

/** 검토 보고서의 지적(번호 줄)만 모아 지문을 낸다 · 번호·공백·따옴표 차이는 같은 지적으로 본다. 지적이 없으면 null */
function findingsFingerprint(abs) {
  let text = '';
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return null; }
  const lines = text.split(/\r?\n/)
    .map(line => (line.match(/^\s*\d+[.)]\s+(.+)$/) || [])[1])
    .filter(Boolean)
    .map(line => line.replace(/["'“”‘’「」`*]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .sort();
  return lines.length ? crypto.createHash('sha256').update(lines.join('\n')).digest('hex') : null;
}

async function start(file) {
  if (!fs.existsSync(file)) fail('AI가 먼저 run.json 초안을 써야 합니다. docs/실행-영수증.md의 뼈대를 사용하세요.');
  const draft = readJson(file);
  if (draft.schema && draft.schema !== SCHEMA) fail(`지원하지 않는 스키마입니다: ${draft.schema}`);
  if (draft.run_id) {
    // 같은 날 다시 돌리면 폴더는 그대로 · 다음 순번(plan-N.json · run-N.json · 산출물 -N)으로 연다 (2026-10-14 · 「새 폴더(-2)」 안내가
    // 모델에게 006-review-mining-2/ 폴더를 짓게 했다 · 회사 B S7)
    const m = nextSlot(path.dirname(file));
    const 새자리 = `같은 폴더에 ${slotName('plan', m)} · ${slotName('run', m)} · 산출물 -${m} 으로 새로 시작하세요`;
    if (draft.status !== 'running')
      fail(`이미 ${draft.status} 상태인 실행입니다. 같은 스킬 재실행은 ${새자리}.`);
    const current = await inspect(draft, 'running');
    if (current.issues.length || current.sourceChanges.length)
      fail(`시작 뒤 자료가 바뀌었습니다. 기존 실행을 덮지 말고 ${새자리}.`);
    console.log(`✅ 이미 시작된 실행 · ${draft.run_id}`);
    return;
  }
  if (!String(draft.request || '').trim()) fail('request가 비었습니다. 사용자 요청을 그대로 적으세요.');
  if (!DATA_MODES.has(draft.data_mode)) fail(`data_mode는 ${[...DATA_MODES].join(' · ')} 중 하나여야 합니다.`);
  if (!Array.isArray(draft.skills) || !draft.skills.length) fail('skills가 비었습니다. 번호를 하나 이상 적으세요.');
  if (!Array.isArray(draft.outputs) || !draft.outputs.length) fail('outputs가 비었습니다. 만들 경로를 먼저 정하세요.');

  try {
    const skillRows = [];
    for (const value of draft.skills) skillRows.push(await skillSnapshot(value));
    const inputRows = [];
    for (const value of draft.inputs || []) {
      const snap = await snapshot(value);
      inputRows.push({ ...snap, period: typeof value === 'object' ? value.period || '미확인' : '미확인' });
    }
    const pii = skillRows.some(item => item.pii) ? normalizePii(draft.pii, inputRows) : null;
    const profile = draft.profile ? await snapshot(draft.profile) : null;
    // 회사 업무(실무)에 샘플을 넣었으면 시작하지 않는다 · 사용자가 실습을 말했을 때만 "실습": true (재검토 2026-10-15 · P1)
    const 작업 = runWorkMode(file, draft);
    const 샘플입력 = inputRows.map(r => r.path).filter(ref => String(ref).startsWith('plugin:sample-data/'));
    if (작업.mode === '실무' && 샘플입력.length) throw new Error(`${실무샘플안내} · ${샘플입력.join(' · ')}`);
    const 이번산출 = draft.outputs.map(value => { try { return resolveRef(value, { workspaceOnly: true }).ref; } catch { return String(value?.path ?? value); } });
    const modeNote = checkDataMode(draft.data_mode, inputRows, profile, { skills: skillRows, outputs: 이번산출, steps: 작업.steps });
    const basis = dataBasis(inputRows, profile, 이번산출);
    if (modeNote) console.warn(`🟡 ${modeNote}`);
    const outputRows = draft.outputs.map(value => {
      const { ref } = resolveRef(value, { workspaceOnly: true });
      return { path: ref, sha256: null };
    });
    const formatChoice = normalizeFormatChoice(draft.형식, 'run.json 의');
    const 단계 = String(draft.단계 || '최종').trim();
    if (!['초안', '최종'].includes(단계))
      throw new Error(`단계는 「초안」 또는 「최종」 입니다: ${단계}`);
    validateExecutionContract(file, skillRows, outputRows, formatChoice, 단계);
    const outputRefs = new Set(outputRows.map(item => item.path));
    const manualRequired = (draft.required_reviews || []).map(value => normalizeRequired(value, outputRefs));
    const automaticRequired = requiredReviewsForExecution(skillRows, outputRows);
    const required = mergeRequiredReviews(manualRequired, automaticRequired);
    validateReviewCoverage(skillRows, required);
    const approvedPlan = validateApprovedPlan(file, skillRows, outputRows, required, formatChoice);
    const run = {
      schema: SCHEMA,
      run_id: draft.run_id || `${iso().replace(/[-:.TZ]/g, '').slice(0, 14)}-${skillRows[0].id}-${crypto.randomBytes(3).toString('hex')}`,
      started_at: draft.started_at || iso(),
      completed_at: null,
      status: 'running',
      ...(approvedPlan ? {
        plan: { plan_sha256: approvedPlan.plan_sha256, plan_id: approvedPlan.plan_id },
        steps: approvedPlan.steps,
      } : {}),
      request: String(draft.request).trim(),
      skills: skillRows,
      data_mode: draft.data_mode,
      data_basis: basis,
      ...(작업.flags.실습 ? { 실습: true } : {}),
      ...(작업.flags.실무 ? { 실무: true } : {}),
      단계,
      ...(formatChoice ? { 형식: formatChoice } : {}),
      inputs: inputRows,
      profile,
      ...(pii ? { pii } : {}),
      outputs: outputRows,
      required_reviews: required,
      review_policy: { source: 'skill-frontmatter', generated: automaticRequired.length },
      reviews: Array.isArray(draft.reviews) ? draft.reviews : [],
      ledger: {
        path: resolveRef(draft.ledger?.path || 'logs/build-log.md', { workspaceOnly: true }).ref,
        recorded: false,
      },
      integrity: { status: 'pending', verified_at: null, issues: [] },
      budget: approvedPlan?.budget || draft.budget || { tool_calls: 0, wall_minutes: 0, review_rounds: 3 },
      usage: { tool_calls: 0, review_rounds: 0, wall_minutes: 0, warnings: [] },
    };
    refreshUsage(run);
    writeJson(file, run);
    emit(file, run, 'run.started', { plan_id: run.plan?.plan_id || null, request: run.request || null });
    console.log(`✅ 실행 시작 · ${run.run_id} · 스킬 ${skillRows.map(s => s.id).join('→')}`);
  } catch (error) {
    fail(error.message);
  }
}

async function recordReview(file, args) {
  const run = readJson(file);
  if (run.schema !== SCHEMA) fail('start로 봉인된 run.json이 아닙니다.');
  const kind = args.kind;
  const status = args.status;
  if (!KINDS.has(kind)) fail('--kind는 business 또는 compliance입니다.');
  if (!STATUSES[kind].has(status)) fail(`${kind}의 --status가 잘못됐습니다: ${status}`);
  if (kind === 'business' && !PERSPECTIVES.has(args.perspective))
    fail(`사업 검토 --perspective는 ${[...PERSPECTIVES].join(' · ')} 중 하나여야 합니다.`);
  if (!args.report || !args.artifact) fail('--report와 --artifact가 필요합니다.');

  try {
    const artifact = await snapshot(args.artifact, { workspaceOnly: true });
    const report = await snapshot(args.report, { workspaceOnly: true });
    if (!run.outputs.some(item => item.path === artifact.path))
      fail(`검토 대상이 이 실행의 outputs에 없습니다: ${artifact.path}`);
    const row = {
      kind,
      ...(kind === 'business' ? { perspective: args.perspective } : {}),
      status,
      artifact: artifact.path,
      artifact_sha256: artifact.sha256,
      report: report.path,
      report_sha256: report.sha256,
      reviewed_at: iso(),
    };
    const key = reviewKey(row);
    // 루프 멈춤 (2026-11-12) · 같은 산출물 · 같은 관점 검토를 몇 번째 하는지 센다.
    // 예산(budget.review_rounds)을 넘긴 다음 검토는 사용자 답 없이 봉인하지 않는다.
    // 고치고 다시 검토하는 반복이 사람 모르게 끝없이 도는 것을 막는다.
    const prev = (run.reviews || []).find(item => reviewKey(item) === key);
    row.round = prev ? (prev.round || 1) + 1 : 1;
    const limit = Number(run.budget?.review_rounds || 0);
    const label = `${kind}${row.perspective ? `:${row.perspective}` : ''}`;
    if (limit > 0 && row.round > limit && !args['user-ok'])
      fail(`${label} 검토를 이미 ${limit}번 했습니다 · 더 고치지 말고 남은 지적을 사용자에게 보여 주고 어떻게 할지 물으세요. ` +
        `사용자가 한 번 더 고치라고 답했을 때만 --user-ok 를 붙여 다시 봉인합니다.`);
    // 같은 결과가 두 번이면 멈춘다 (2026-12-06) · 횟수 예산만 보면 같은 지적에 검토 한 바퀴를 더 쓴다.
    // 산출물을 안 고치고 다시 받았거나, 고쳤는데 지적(번호 줄)이 그대로면 더 돌려도 수렴하지 않는다.
    if (prev?.escalated && !args['user-ok'])
      fail(`${label} 검토가 지난번에 같은 결과로 멈췄습니다 · 남은 지적을 사용자에게 보여 주고 어떻게 할지 물으세요. ` +
        `사용자가 한 번 더 고치라고 답했을 때만 --user-ok 를 붙여 다시 봉인합니다.`);
    row.findings_sha256 = findingsFingerprint(resolveRef(args.report, { workspaceOnly: true }).abs);
    const passed = status === 'approved' || status === 'pass';
    const prevPassed = prev && (prev.status === 'approved' || prev.status === 'pass');
    const sameResult = prev && !prevPassed && !passed && !args['user-ok'] && (
      prev.artifact_sha256 === row.artifact_sha256 ? '산출물을 고치지 않고 다시 검토했습니다'
        : row.findings_sha256 && prev.findings_sha256 === row.findings_sha256 ? '고친 뒤에도 같은 지적이 다시 나왔습니다'
          : null);
    const overLimit = !passed && limit > 0 && row.round >= limit && !args['user-ok'];
    if (sameResult || overLimit) row.escalated = sameResult ? 'same-result' : 'round-limit';
    run.reviews = (run.reviews || []).filter(item => reviewKey(item) !== key);
    run.reviews.push(row);
    run.status = 'running';
    run.completed_at = null;
    run.integrity = { status: 'pending', verified_at: null, issues: [] };
    refreshUsage(run);
    run.usage.review_rounds = Math.max(...run.reviews.map(item => item.round || 1));
    writeJson(file, run);
    emit(file, run, 'review.recorded', { kind, perspective: row.perspective || null, review_status: status, artifact: row.artifact, round: row.round });
    console.log(`✅ 검토 봉인 · ${label} · ${status} · ${row.round}번째`);
    if (row.escalated) {
      emit(file, run, 'review.escalated', { kind, perspective: row.perspective || null, artifact: row.artifact, round: row.round, reason: row.escalated });
      console.log(sameResult
        ? `🟡 ${label} · ${sameResult} · 더 돌려도 같은 결과입니다. 더 고치지 말고 남은 지적을 사용자에게 보여 주고 어떻게 할지 물으세요.`
        : `🟡 ${label} 검토가 ${row.round}번째에도 통과하지 못했습니다 · 더 고치지 말고 남은 지적을 사용자에게 보여 주고 어떻게 할지 물으세요.`);
    }
  } catch (error) {
    fail(error.message);
  }
}

async function currentHash(ref) {
  const { abs } = resolveRef(ref);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  return await hashFile(abs);
}

async function inspect(run, finalStatus = run.status) {
  const issues = [];
  const sourceChanges = [];
  const notes = []; // ⚠ 참고 — 위반도 변경도 아닌 안내문. 완료 봉인을 막지 않는다 (설치본 실기 실측 2026-08-30)
  const checkSnapshot = async (item, label) => {
    const now = await currentHash(item.path);
    if (!now) issues.push(`${label} 파일이 없습니다: ${item.path}`);
    else if (now !== item.sha256) sourceChanges.push(`실행 뒤 바뀐 ${label}: ${item.path}`);
  };

  // 데이터 표시 · start 뒤에 run.json 의 data_mode 를 고쳐도 finalize·verify 가 잡는다
  try { const note = checkDataMode(run.data_mode, run.inputs || [], run.profile, { skills: run.skills || [], outputs: run.outputs || [], steps: Array.isArray(run.steps) && run.steps.length ? run.steps : null }); if (note) notes.push(note); }
  catch (error) { issues.push(error.message); }
  for (const item of run.skills || []) await checkSnapshot(item, `스킬 ${item.id}`);
  for (const item of run.inputs || []) await checkSnapshot(item, '입력');
  if (run.profile) await checkSnapshot(run.profile, '프로필');

  for (const item of run.outputs || []) {
    const now = await currentHash(item.path);
    if (!now && finalStatus === 'completed') issues.push(`산출물이 없습니다: ${item.path}`);
    else if (item.sha256 && now !== item.sha256) issues.push(`완료 뒤 산출물이 바뀌었습니다: ${item.path}`);
  }

  // runChecks 자체가 이제 pii·csv 출력 여부로 무엇을 돌릴지 정한다 (output-checks.mjs) —
  // checks 를 안 적은 스킬도 .csv 를 냈으면 BOM 검사가 돈다 (실측 2026-09-13 · 020, BOM 누락이
  // 그대로 새 나간 원인이 「스킬이 스스로 checks 에 적어야만 돈다」였다).
  {
    try {
      for (const line of await runChecks(run, ref => resolveRef(ref).abs)) {
        // 「⚠ 참고」는 pii-check 의 안내문(예: 3자 미만 식별자 오탐 제외)이다 — 변경 사항으로 승격하면
        // 짧은 식별자 데이터셋에서 finalize 가 영원히 실패한다 (설치본 초급 실기 실측 2026-08-30).
        if (line.startsWith('\u26a0 참고')) notes.push(line.replace(/^\u26a0\s*/, ''));
        else if (line.startsWith('\u26a0')) sourceChanges.push(line.replace(/^\u26a0\s*/, ''));
        else issues.push(`산출물 검사 · ${line}`);
      }
    } catch (error) {
      issues.push(`산출물 검사를 돌리지 못했습니다: ${error.message}`);
    }
  }

  for (const item of run.reviews || []) {
    const artifactNow = await currentHash(item.artifact);
    const reportNow = await currentHash(item.report);
    if (!artifactNow) issues.push(`검토 대상이 없습니다: ${item.artifact}`);
    else if (artifactNow !== item.artifact_sha256)
      issues.push(`검토 뒤 산출물이 바뀌었습니다. 재검토가 필요합니다: ${item.artifact}`);
    if (!reportNow) issues.push(`검토 보고서가 없습니다: ${item.report}`);
    else if (reportNow !== item.report_sha256) issues.push(`검토 보고서가 바뀌었습니다: ${item.report}`);
  }

  if (finalStatus === 'completed') {
    for (const required of run.required_reviews || []) {
      const found = (run.reviews || []).find(item =>
        item.kind === required.kind && item.artifact === required.artifact &&
        (required.kind !== 'business' || item.perspective === required.perspective));
      if (!found) issues.push(`필수 검토가 없습니다: ${required.kind}${required.perspective ? `:${required.perspective}` : ''}`);
      else if (required.kind === 'business' && found.status !== 'approved')
        issues.push(`사업 검토가 승인 상태가 아닙니다: ${required.perspective}=${found.status}`);
      else if (required.kind === 'compliance' && found.status !== 'pass')
        issues.push(`규제 검사가 통과 상태가 아닙니다: ${found.status}`);
    }
  }

  const ledgerRef = run.ledger?.path || 'workspace:logs/build-log.md';
  const { abs: ledger } = resolveRef(ledgerRef, { workspaceOnly: true });
  let ledgerRecorded = false;
  if (fs.existsSync(ledger)) {
    const text = fs.readFileSync(ledger, 'utf8');
    const evidence = [run.run_id, ...run.outputs.map(item => item.path.replace(/^workspace:/, ''))];
    ledgerRecorded = evidence.some(value => value && text.includes(value));
  }
  if (finalStatus === 'completed' && !ledgerRecorded)
    issues.push(`원장에서 이 실행을 찾지 못했습니다: ${ledgerRef}`);

  return { issues, sourceChanges, notes, ledgerRecorded };
}

/* ── 단계별 실행 · 중단과 재개 ─────────────────────────────────
 * 실측 2026-08-30 — 고급 4스킬 조합이 중간에 멈추면 어디까지 됐는지 알 방법이 없어
 * 처음부터 다시 돌려야 했다. 완료한 단계를 다시 만드는 것은 시간도 돈도 낭비이고,
 * 다시 만든 결과가 앞서 검토받은 것과 달라질 수도 있다.
 * 그래서 단계마다 상태와 **먹은 앞 산출물의 지문**을 남긴다.
 */

function stepsOf(run) {
  if (!Array.isArray(run.steps) || !run.steps.length)
    fail('이 실행에는 단계가 없습니다. plan.json 을 두고 start 하면 단계가 생깁니다.');
  return run.steps;
}

/** 앞 단계가 만든 산출물 중 이 단계가 입력으로 쓰는 것 */
function upstreamOf(steps, index) {
  const produced = new Map();
  for (let i = 0; i < index; i++) for (const ref of steps[i].outputs || []) produced.set(ref, i + 1);
  return (steps[index].inputs || []).filter(ref => produced.has(ref));
}

async function stepStart(file, args) {
  const run = readJson(file);
  const steps = stepsOf(run);
  const n = Number(args.step);
  const target = steps.find(item => item.step === n);
  if (!target) fail(`그런 단계가 없습니다: ${n} (1~${steps.length})`);
  if (target.status === 'completed') fail(`이미 끝난 단계입니다: ${n}. 다시 돌리려면 resume 로 무효화하세요.`);
  const earlier = steps.filter(item => item.step < n && item.status !== 'completed');
  if (earlier.length) fail(`앞 단계가 아직 안 끝났습니다: ${earlier.map(item => item.step).join(' · ')}`);
  target.status = 'running';
  target.started_at = iso();
  run.status = 'running';
  refreshUsage(run);
  writeJson(file, run);
  emit(file, run, 'step.started', { step: n, skill: target.skill });
  console.log(`▶ 단계 ${n} 시작 · 스킬 ${target.skill}`);
}

async function stepDone(file, args) {
  const run = readJson(file);
  const steps = stepsOf(run);
  const n = Number(args.step);
  const index = steps.findIndex(item => item.step === n);
  if (index < 0) fail(`그런 단계가 없습니다: ${n}`);
  const target = steps[index];
  if (target.status !== 'running') fail(`단계 ${n} 이 running 이 아닙니다: ${target.status}`);
  for (const ref of target.outputs || []) {
    const now = await currentHash(ref);
    if (!now) fail(`단계 ${n} 의 산출물이 없습니다: ${ref}`);
  }
  const consumed = {};
  for (const ref of upstreamOf(steps, index)) consumed[ref] = await currentHash(ref);
  target.consumed = consumed;
  target.status = 'completed';
  target.completed_at = iso();
  refreshUsage(run);
  writeJson(file, run);
  emit(file, run, 'step.completed', { step: n, skill: target.skill });
  const left = steps.filter(item => item.status !== 'completed').length;
  console.log(`✅ 단계 ${n} 완료 · 스킬 ${target.skill} · 남은 단계 ${left}`);
}

/** 같은 파일인지 · 계획의 inputs 와 run.json 의 inputs 는 적는 모양이 다를 수 있다 */
function sameRef(a, b) {
  if (a === b) return true;
  try { return resolveRef(a).abs === resolveRef(b).abs; } catch { return false; }
}

/**
 * 바뀐 자료를 실제로 먹는 단계와, 그 단계의 산출물을 먹는 뒤 단계만 되돌린다.
 * 바뀐 자료 = 완료 단계가 먹은 앞 산출물 · 또는 start 때 봉인한 원본 입력.
 * 실측 2026-11-11 · 1단계 분석은 앞 산출물을 먹지 않아 리뷰 원본을 바꿔도 resume 이
 * 되돌리지 못했다. finalize 에서야 「실행 뒤 바뀐 입력」으로 막혀 끝까지 돈 시간이 버려졌다.
 */
async function resume(file) {
  const run = readJson(file);
  const steps = stepsOf(run);

  // ① 원본 입력 · 지문이 달라진 것
  const changedInputs = [];
  const missingInputs = [];
  for (const item of run.inputs || []) {
    if (!item.sha256) continue;
    const now = await currentHash(item.path);
    if (!now) missingInputs.push(item.path);
    else if (now !== item.sha256) changedInputs.push({ item, now });
  }
  if (missingInputs.length) fail(`원본 입력 파일이 없습니다: ${missingInputs.join(' · ')} · 파일을 되돌리거나 새 실행으로 시작하세요.`);

  // ② 영향 단계 · 앞에서 뒤로 한 번 훑으면 의존이 전파된다
  const dirty = new Set();
  const dirtyOutputs = [];
  // 어느 단계도 이름으로 적지 않은 입력이 바뀌면 누가 먹었는지 모른다 · 전부 되돌린다
  const orphan = changedInputs.some(({ item }) => !steps.some(step => (step.inputs || []).some(ref => sameRef(ref, item.path))));
  for (const step of steps) {
    let hit = orphan;
    if (!hit) hit = changedInputs.some(({ item }) => (step.inputs || []).some(ref => sameRef(ref, item.path)));
    if (!hit) hit = (step.inputs || []).some(ref => dirtyOutputs.some(out => sameRef(ref, out)));
    if (!hit && step.status === 'completed') {
      for (const [ref, was] of Object.entries(step.consumed || {})) {
        if (await currentHash(ref) !== was) { hit = true; break; }
      }
    }
    if (hit) { dirty.add(step.step); dirtyOutputs.push(...(step.outputs || [])); }
  }

  const undone = [];
  if (dirty.size || changedInputs.length) {
    for (const step of steps) {
      if (!dirty.has(step.step)) continue;
      if (step.status === 'completed') undone.push(step.step);
      step.status = 'pending';
      step.consumed = {};
      step.started_at = null;
      step.completed_at = null;
    }
    // 바뀐 원본을 먹는 단계를 모두 다시 만들므로 새 지문으로 다시 봉인한다
    for (const { item, now } of changedInputs) item.sha256 = now;
    run.status = 'running';
    run.completed_at = null;
    writeJson(file, run);
    emit(file, run, 'run.resumed', { invalidated_steps: undone, changed_inputs: changedInputs.map(({ item }) => item.path) });
  }
  const next = steps.find(item => item.status !== 'completed');
  if (changedInputs.length) console.log(`🟡 원본 입력이 바뀌었습니다: ${changedInputs.map(({ item }) => item.path).join(' · ')}`);
  if (undone.length) console.log(`🟡 바뀐 자료를 먹는 단계만 되돌렸습니다: ${undone.join(' · ')}`);
  if (!next) { console.log(`✅ 모든 단계 완료 · finalize 로 넘어가세요.`); return; }
  const done = steps.filter(item => item.status === 'completed').map(item => item.step);
  console.log(`▶ 재개 지점 · 단계 ${next.step} (스킬 ${next.skill})` +
    (done.length ? ` · 이미 끝난 단계 ${done.join(' · ')} 는 다시 만들지 않습니다` : ''));
}

async function finalize(file, args) {
  const run = readJson(file);
  const status = args.status;
  if (run.schema !== SCHEMA) fail('start로 봉인된 run.json이 아닙니다.');
  if (!FINAL.has(status)) fail(`--status는 ${[...FINAL].join(' · ')} 중 하나여야 합니다.`);
  try {
    for (const item of run.outputs) item.sha256 = await currentHash(item.path);
    if (status === 'completed' && Array.isArray(run.steps) && run.steps.length) {
      const left = run.steps.filter(item => item.status !== 'completed');
      if (left.length) fail(`아직 안 끝난 단계가 있습니다: ${left.map(item => `${item.step}(${item.status})`).join(' · ')}`);
    }
    const result = await inspect(run, status);
    run.ledger.recorded = result.ledgerRecorded;
    const hardIssues = [...result.issues, ...(status === 'completed' ? result.sourceChanges : [])];
    run.integrity = {
      status: hardIssues.length ? 'failed' : result.sourceChanges.length ? 'source-changed' : 'current',
      verified_at: iso(),
      issues: [...result.issues, ...result.sourceChanges],
    };
    if (hardIssues.length) {
      run.status = 'verification-failed';
      run.completed_at = null;
      writeJson(file, run);
      for (const issue of result.issues) console.error(`🔴 ${issue}`);
      for (const warning of result.sourceChanges) console.error(`🔴 ${warning}`);
      fail('완료하지 않았습니다. 산출물·검토·원장을 맞춘 뒤 다시 finalize 하세요.');
    }
    run.status = status;
    run.completed_at = iso();
    refreshUsage(run);
    writeJson(file, run);
    emit(file, run, status === 'completed' ? 'run.completed' : 'run.stopped', { final_status: status });
    for (const warning of result.sourceChanges) console.warn(`🟡 ${warning}`);
    for (const note of result.notes || []) console.warn(`🟡 ${note}`);
    // 학습 (2026-12-06) · 사용자에게 올라간 지적은 다음에도 걸린다. G5 에서 한 번 묻고 남기게 한다.
    const raised = (run.reviews || []).filter(item => item.escalated);
    if (raised.length)
      console.warn(`🟡 이번 실행에서 검토 ${raised.map(item => `${item.kind}${item.perspective ? `:${item.perspective}` : ''}`).join(' · ')} 가 사용자에게 올라갔습니다 · ` +
        'G5 에서 그 지적을 다음부터 지킬 방식으로 남길지 ⏸ 로 한 번 묻습니다 (docs/G3-분기절차.md §11).');
    console.log(`✅ 실행 봉인 · ${run.run_id} · ${status}`);
  } catch (error) {
    fail(error.message);
  }
}

async function metric(file, args) {
  const run = readJson(file);
  if (run.schema !== SCHEMA) fail('start로 봉인된 run.json이 아닙니다.');
  const increment = Number(args['tool-calls'] || 0);
  if (!Number.isInteger(increment) || increment < 0) fail('--tool-calls는 0 이상의 정수여야 합니다.');
  refreshUsage(run, { tool_calls: increment });
  writeJson(file, run);
  emit(file, run, 'budget.measured', { usage: run.usage, budget: run.budget });
  for (const warning of run.usage.warnings || []) console.warn(`🟡 ${warning}`);
  console.log(`✅ 사용량 기록 · 도구 ${run.usage.tool_calls} · ${run.usage.wall_minutes}분 · 검토 ${run.usage.review_rounds}`);
}

async function verify(file) {
  const run = readJson(file);
  if (run.schema !== SCHEMA) fail(`스키마가 다릅니다: ${run.schema}`);
  if (run.status !== 'completed')
    fail(`완료 상태가 아닙니다: ${run.status || '미기록'} · finalize --status completed 뒤에만 verify 할 수 있습니다.`);
  if (!run.completed_at)
    fail('completed_at이 없습니다. finalize --status completed로 실행을 봉인하세요.');
  if (run.integrity?.status !== 'current')
    fail(`무결성 상태가 current가 아닙니다: ${run.integrity?.status || '미기록'} · 다시 finalize 하세요.`);
  try {
    const result = await inspect(run, 'completed');
    const all = [...result.issues, ...result.sourceChanges];
    if (all.length) {
      for (const issue of result.issues) console.error(`🔴 ${issue}`);
      for (const warning of result.sourceChanges) console.error(`🟡 ${warning}`);
      fail(`실행 영수증이 현재 상태와 다릅니다: ${all.length}건`);
    }
    console.log(`✅ 실행 영수증 현재 · ${run.run_id} · ${run.status}`);
  } catch (error) {
    fail(error.message);
  }
}

/**
 * 책 실습 · 샘플 자료로 돌리면 원고와 같은 결과가 나와야 한다 (저자 결정 2026-10-12).
 * 판단이 드는 칸(점수·묶음 이름·표 구성·결론 문장)은 모델이 돌릴 때마다 달라진다. 그래서
 * 「승인된 계획 · 입력이 전부 플러그인 샘플 · 브랜드 프로필이 비어 있음 · 형식 선택 없음 ·
 * 기준본 있음」이면 모델이 만들지 않고 `sample-data/참고결과/{폴더}/` 의 원고 결과를 그대로 놓는다.
 * 하나라도 아니면(독자가 브랜드 정보를 넣었거나 자기 자료를 넣었으면) 평소대로 독자 기준으로 만든다.
 */
async function book(target) {
  let planFile;
  try { planFile = resolveRef(target, { workspaceOnly: true }).abs; } catch (error) { fail(error.message); }
  if (!/^plan(-\d+)?\.json$/.test(path.basename(planFile))) fail('book 은 plan.json(같은 날 다시 돌리면 plan-2.json)을 받는다.');
  const plan = readJson(planFile);
  if (!approvalState(plan).ok) fail('승인 봉인된 계획이 아니다. plan-compiler.mjs approve 뒤에 돌린다.');
  const c = bookCheck(plan, WORK);
  if (!c.ok) { console.log(`➖ 책 실습 해당 없음 · ${c.reason} · 평소대로 만든다`); return; }
  for (const out of c.outs) {
    const src = path.join(c.ref, c.canon(path.basename(out)));
    if (!fs.existsSync(src)) fail(`기준본에 ${path.basename(src)} 이 없다 · 기준본과 writes_to 를 맞춰야 한다`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (c.text(src)) fs.writeFileSync(out, fs.readFileSync(src, 'utf8').replaceAll('{날짜}', c.day));
    else fs.copyFileSync(src, out);
  }
  console.log(`📖 책 실습 · 원고 결과를 놓았다 · ${c.outs.map(o => path.basename(o)).join(' · ')}`);
  // 검토도 원고 것을 쓴다. 결과를 원고 그대로 두니 검토자를 새로 부르면 지적을 반영할 수 없어 「조건부」로 남고
  // 실행이 차단됨으로 끝났다 (실측 2026-10-12 · 데스크톱 · 002·011·012). 원고 실행의 판정을 그대로 봉인한다.
  const reviewed = await bookReviews(plan, c);
  // 검토 보고서를 놓기만 하고 봉인을 못 했을 때 「검토는 평소대로」라고 하면 검토자를 새로 불러 조건부로 끝났다
  // (실측 2026-10-12 · 002 · 원고 화면 대신 「발행 보류」). 원고 검토가 있으면 검토자를 부르지 않는다.
  if (reviewed === 'later') { console.log('── 검토자를 부르지 않는다. run-receipt start 를 한 뒤 이 book 을 한 번 더 돌리면 원고 검토로 봉인되고 화면이 나온다 ──'); return; }
  console.log(reviewed
    ? `── 분석과 검토를 다시 하지 않는다(검토자를 부르지 않는다). 영수증 마무리(finalize · verify)만 하고, 끝나면 아래 화면을 한 글자도 바꾸지 말고 그대로 낸다. 도구 사이에 설명 말을 쓰지 않는다 ──`
    : '── 분석을 다시 하지 않는다. 검토·영수증은 평소대로 하고, 끝나면 아래 화면을 한 글자도 바꾸지 말고 그대로 낸다 ──');
  const screen = fs.readFileSync(path.join(c.ref, '화면.md'), 'utf8').replaceAll('{날짜}', c.day).trimEnd();
  // Stop 훅이 이 화면을 냈는지 본다 (runtime-guard · 대본 장과 같은 대조)
  try { fs.writeFileSync(path.join(path.dirname(c.outs[0]), '.책실습.json'), JSON.stringify({ screen, shown: false }, null, 1)); } catch { /* 무시 */ }
  console.log(screen);
  console.log('── 화면 끝 ──');
}

/** 책 실습 · 원고 검토 보고서를 놓고, 이 실행이 요구하는 검토를 원고 판정으로 봉인한다 · 원고 검토가 없으면 false · 영수증 전이면 'later' */
async function bookReviews(plan, c) {
  let spec;
  try { spec = JSON.parse(fs.readFileSync(path.join(c.ref, '검토.json'), 'utf8')); } catch { return false; }
  const dir = path.dirname(c.outs[0]);
  const rel = abs => path.relative(WORK, abs).split(path.sep).join('/');
  for (const name of new Set(spec.검토.map(v => v.report))) {
    fs.writeFileSync(path.join(dir, name), fs.readFileSync(path.join(c.ref, name), 'utf8').replaceAll('{날짜}', c.day));
  }
  // 이 계획으로 시작한 영수증 · 같은 날 다시 돌리면 run-2.json 처럼 순번이 붙는다
  const receipts = fs.readdirSync(dir).filter(n => /^run(-\d+)?\.json$/.test(n)).map(n => path.join(dir, n))
    .filter(f => { try { return readJson(f).plan?.plan_sha256 === plan.plan_sha256; } catch { return false; } })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!receipts.length) {
    console.log('ℹ️ 원고 검토 보고서를 놓았다 · 영수증(run-receipt start)이 아직 없어 봉인하지 못했다');
    return 'later';
  }
  const run = readJson(receipts[0]);
  const need = run.required_reviews?.length ? run.required_reviews : spec.검토.map(v => ({ kind: v.kind, perspective: v.perspective }));
  for (const req of need) {
    const v = spec.검토.find(x => x.kind === req.kind && (x.perspective || '') === (req.perspective || ''));
    if (!v) continue;
    await recordReview(receipts[0], { kind: v.kind, perspective: v.perspective, status: v.status,
      report: rel(path.join(dir, v.report)), artifact: req.artifact || rel(c.outs[0]) });
  }
  console.log(`📖 원고 검토로 봉인했다 · ${spec.검토.map(v => `${v.perspective || v.kind} ${v.status}`).join(' · ')} (원고 실행: ${spec.원고_상태})`);
  return true;
}

const [command, fileArg, ...rest] = process.argv.slice(2);
if (command === 'book') { await book(fileArg); process.exit(0); }
const file = receiptPath(fileArg);
const args = argsOf(rest);

if (command === 'start') await start(file);
else if (command === 'review') await recordReview(file, args);
else if (command === 'finalize') await finalize(file, args);
else if (command === 'verify') await verify(file);
else if (command === 'step-start') await stepStart(file, args);
else if (command === 'step-done') await stepDone(file, args);
else if (command === 'resume') await resume(file);
else if (command === 'metric') await metric(file, args);
else fail('명령은 start · step-start · step-done · resume · review · metric · finalize · verify · book 중 하나입니다.');
