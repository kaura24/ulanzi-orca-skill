'use strict';

/**
 * Orca CLI 어댑터 (Ulanzi 프로토타입)
 *
 * createOrcaAdapter({ orcaPath, worktree, runId, teamTabId, coordinatorHandle,
 *                     coordinatorApprovalEnabled = false, runCommand })
 *   -> { getSnapshot, openPanel, approve }
 *
 * 안전 원칙
 * - CLI 명령은 항상 파일 + 인자 배열로만 실행한다(셸 문자열 조합 금지).
 * - 승인 데이터는 현재 Run의 Orca 런타임이 만든 예약 보고(msg_stop_…,
 *   payload.approval.v === 1)만 사용하고, 출처가 하나라도 어긋나면 버린다.
 * - 승인 호출은 명시 설정(coordinatorApprovalEnabled === true)과 조율자
 *   식별자(coordinatorHandle)가 모두 있을 때만 허용한다. 기본값은 차단이다.
 * - 키 입력을 대신 보내는 경로는 이 파일에 없다. 승인은 오직
 *   `orchestration approve`(해당 쌍 1건)로만 전달한다.
 * - 패널의 실제 working/done 상태는 `worktree ps --agent-wait --json`의
 *   에이전트 행에서만 가져온다. 수신함의 과거 worker_done 보고로 현재
 *   상태를 추정하지 않는다(과거 완료가 지금 작업 중인 에이전트를 덮었다).
 */

const { execFile } = require('node:child_process');

const TEAM_KEYS = ['codex', 'claude', 'deepseek', 'hydrogen', 'mimo'];
const APPROVAL_REPORT_PREFIX = 'msg_stop_';
const ALLOWED_ACTIONS = new Set(['allow', 'deny']);
const APPROVAL_STATES = new Set(['open', 'answered', 'expired']);
const DEFAULT_APPROVE_REASON = 'Ulanzi 키패드에서 승인';

/**
 * 기본 실행기: execFile에 인자 배열을 그대로 넘긴다(셸 미사용).
 * 테스트에서는 runCommand(file, args)로 대체한다.
 */
function defaultRunCommand(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

function toEpochMs(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

/** runCommand 결과(문자열, Buffer, {stdout}, 이미 파싱된 객체)를 JSON으로 바꾼다. */
function parseJsonOutput(raw, label) {
  if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw) && typeof raw.stdout !== 'string') {
    return raw;
  }
  let text = raw;
  if (Buffer.isBuffer(text)) text = text.toString('utf8');
  else if (raw && typeof raw === 'object' && typeof raw.stdout === 'string') text = raw.stdout;
  if (typeof text !== 'string') {
    throw new Error(`${label}: CLI 출력을 읽을 수 없습니다`);
  }
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    // JSON 앞뒤에 다른 출력이 섞인 경우에도 첫 객체를 시도한다.
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch (inner) {
        /* fall through */
      }
    }
    throw new Error(`${label}: JSON 파싱 실패`);
  }
}

function unwrapResult(doc) {
  if (doc && typeof doc === 'object' && doc.result && typeof doc.result === 'object') {
    return doc.result;
  }
  return doc;
}

function messagePayload(message) {
  const payload = message && message.payload;
  if (payload && typeof payload === 'object') return payload;
  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
      return null;
    }
  }
  return null;
}

/**
 * 터미널 목록에서 다섯 역할 키를 찾는다.
 *
 * 실제 작업/완료 상태 확인 근거(Orca 1.4.273에서 확인):
 * - `terminal list --json`의 각 터미널은 handle/tabId/leafId/worktreeId/
 *   agentIdentity/connected/orphaned/lastOutputAt/preview만 준다. 현재 턴·
 *   대기·완료 필드는 없으므로 이 목록만으로 working/done을 판정하지 않는다.
 * - `worktree ps --agent-wait --json`의 에이전트 행은 `paneKey`가
 *   `<tabId>:<leafId>`이고, `activity.listed === true`일 때 `activity.status`가
 *   사이드바에 보이는 실제 상태다. 그다음으로 `state`를 사용한다.
 *   (실측: MiMo·Antigravity가 working, Codex·Claude 패널이 done)
 * - 그래서 터미널의 tabId:leafId를 원본 팀 작업 트리의 agent.paneKey와
 *   정확히 1:1로 연결하고, 0건·복수건·조회 오류는 unknown으로 둔다.
 * - 수신함의 worker_done/heartbeat는 승인 보고 판정에만 쓰고, 과거 완료
 *   보고로 현재 상태를 done으로 추정하지 않는다.
 */
function roleFor(terminal) {
  const identity = String((terminal && terminal.agentIdentity) || '').toLowerCase();
  if (identity.startsWith('mimo')) return 'mimo';
  if (identity.startsWith('codex')) return 'codex';
  if (identity.startsWith('claude')) return 'claude';
  if (identity.startsWith('opencode')) return 'deepseek';
  if (identity.startsWith('antigravity') || identity.startsWith('hydrogen')) return 'hydrogen';

  // agentIdentity가 없는 구버전 런타임만 패널 제목으로 보완한다.
  const pane = String((terminal && terminal.paneTitle) || '').toLowerCase();
  if (pane.includes('mimo')) return 'mimo';
  if (pane.includes('codex')) return 'codex';
  if (pane.includes('claude')) return 'claude';
  if (pane.includes('opencode') || pane.includes('deepseek')) return 'deepseek';
  if (pane.includes('antigravity') || pane.includes('hydrogen')) return 'hydrogen';
  return null;
}

const UNKNOWN_STATUS = 'unknown';

/**
 * worktree ps의 activity.status → 패널 상태.
 * Orca의 에이전트 상태 어휘(working/done/blocked/waiting/rest)를
 * CONTRACT의 다섯 표시 상태로 옮긴다.
 */
const ACTIVITY_STATUS_MAP = new Map([
  ['working', 'working'],
  ['done', 'done'],
  ['idle', 'idle'],
  ['rest', 'idle'],
  ['blocked', 'needs-input'],
  ['waiting', 'needs-input'],
  ['needs-input', 'needs-input'],
  ['needs-you', 'needs-input'],
]);

const AGENT_STATE_MAP = new Map([
  ['working', 'working'],
  ['done', 'done'],
  ['idle', 'idle'],
  ['rest', 'idle'],
  ['blocked', 'needs-input'],
  ['waiting', 'needs-input'],
]);

/** activity.status(listed:true)를 우선 사용하고, 없으면 agent.state를 사용한다. */
function statusFromAgent(agent) {
  const activity = agent && agent.activity;
  if (activity && activity.listed === true) {
    const mapped = ACTIVITY_STATUS_MAP.get(String(activity.status));
    if (mapped) return mapped;
  }
  const mappedState = AGENT_STATE_MAP.get(String(agent && agent.state));
  return mappedState || UNKNOWN_STATUS;
}

/**
 * 원본 팀 작업 트리의 해당 에이전트 상태를 찾는다.
 * 터미널의 worktreeId(없으면 worktreePath)로 작업 트리를 좁히고,
 * `<tabId>:<leafId>` === agent.paneKey인 행이 정확히 1개일 때만 상태를 쓴다.
 */
function normalizeWait(wait, handle) {
  if (!wait || typeof wait !== 'object') return null;
  if (typeof wait.source !== 'string' || !wait.source) return null;
  const since = wait.since;
  if (!Number.isSafeInteger(since) || since <= 0) return null;
  return {
    source: wait.source,
    reason: typeof wait.reason === 'string' ? wait.reason : undefined,
    since,
    handle,
  };
}

function agentInfoFromWorktrees(worktrees, terminal) {
  if (!Array.isArray(worktrees)) return { status: UNKNOWN_STATUS, wait: null };
  if (!terminal) return { status: UNKNOWN_STATUS, wait: null };
  const tabId = typeof terminal.tabId === 'string' ? terminal.tabId : '';
  const leafId = typeof terminal.leafId === 'string' ? terminal.leafId : '';
  if (!tabId || !leafId) return { status: UNKNOWN_STATUS, wait: null };
  const paneKey = `${tabId}:${leafId}`;

  let scoped = worktrees.filter((entry) => entry && typeof entry === 'object');
  if (typeof terminal.worktreeId === 'string' && terminal.worktreeId) {
    scoped = scoped.filter((entry) => entry.worktreeId === terminal.worktreeId);
  } else if (typeof terminal.worktreePath === 'string' && terminal.worktreePath) {
    scoped = scoped.filter((entry) => entry.path === terminal.worktreePath);
  }
  if (scoped.length === 0) return { status: UNKNOWN_STATUS, wait: null };

  const agents = [];
  for (const worktree of scoped) {
    if (!Array.isArray(worktree.agents)) continue;
    for (const agent of worktree.agents) {
      if (agent && agent.paneKey === paneKey) agents.push(agent);
    }
  }
  if (agents.length !== 1) return { status: UNKNOWN_STATUS, wait: null };
  return {
    status: statusFromAgent(agents[0]),
    wait: normalizeWait(agents[0].agentWait, terminal.handle),
  };
}

function statusFromWorktrees(worktrees, terminal) {
  return agentInfoFromWorktrees(worktrees, terminal).status;
}

function createOrcaAdapter({
  orcaPath = 'orca',
  worktree,
  runId,
  teamTabId,
  coordinatorHandle,
  coordinatorApprovalEnabled = false,
  runCommand,
} = {}) {
  if (typeof orcaPath !== 'string' || !orcaPath) {
    throw new TypeError('createOrcaAdapter requires orcaPath');
  }
  if (typeof runId !== 'string' || !runId) {
    throw new TypeError('createOrcaAdapter requires runId');
  }
  if (typeof teamTabId !== 'string' || !teamTabId) {
    throw new TypeError('createOrcaAdapter requires teamTabId');
  }

  const execute = typeof runCommand === 'function' ? runCommand : defaultRunCommand;
  // Ulanzi 플러그인은 Orca 설정(orchestrationCoordinatorApprovalsEnabled)을
  // 매 조회/승인 시점에 다시 읽는다. 함수가 아니면 기존 boolean 동작 그대로다.
  function approvalEnabledNow() {
    const flag =
      typeof coordinatorApprovalEnabled === 'function'
        ? coordinatorApprovalEnabled()
        : coordinatorApprovalEnabled;
    return (
      flag === true &&
      typeof coordinatorHandle === 'string' &&
      coordinatorHandle.trim() !== ''
    );
  }

  /** 최근 스냅샷에서 확인된, 이 탭의 고유 개발팀 핸들(openPanel 허용 목록). */
  let liveHandles = new Set();
  /** 승인 호출 중복 방지(같은 쌍 동시 호출 차단). */
  const approving = new Set();

  async function invoke(args) {
    return execute(orcaPath, args);
  }

  function teamTerminals(terminals) {
    const byRole = new Map();
    for (const terminal of terminals) {
      if (!terminal || typeof terminal.handle !== 'string' || !terminal.handle) continue;
      if (terminal.tabId !== teamTabId) continue;
      if (terminal.connected === false || terminal.orphaned === true) continue;
      const role = roleFor(terminal);
      if (!role) continue;
      if (!byRole.has(role)) byRole.set(role, []);
      byRole.get(role).push(terminal);
    }
    return byRole;
  }

  /**
   * 승인 보고 1건을 검증한다. 런타임이 만든 msg_stop_… 보고이고,
   * 현재 Run·현재 Run의 워커 handle·payload와 approval의 식별자가 모두
   * 일치할 때만 인정한다. 하나라도 다르면 null(승인 후보 아님).
   */
  function verifiedApprovalReport(message, teamHandleSet) {
    if (!message || typeof message !== 'object') return null;
    if (typeof message.id !== 'string' || !message.id.startsWith(APPROVAL_REPORT_PREFIX)) return null;
    if (message.run_id !== runId) return null;

    const payload = messagePayload(message);
    if (!payload) return null;
    const approval = payload.approval;
    if (!approval || typeof approval !== 'object') return null;
    if (approval.v !== 1) return null;

    if (typeof approval.approvalId !== 'string' || !approval.approvalId) return null;
    const worker = approval.worker;
    if (!worker || typeof worker !== 'object') return null;
    if (typeof worker.handle !== 'string' || !worker.handle) return null;
    if (typeof worker.dispatchId !== 'string' || !worker.dispatchId) return null;
    if (typeof worker.taskId !== 'string' || !worker.taskId) return null;

    // payload와 approval.worker, 메시지 발신자가 같은 요청을 가리켜야 한다.
    if (payload.dispatchId !== worker.dispatchId) return null;
    if (payload.taskId !== worker.taskId) return null;
    if (payload.handle !== worker.handle) return null;
    if (message.from_handle !== worker.handle) return null;

    // 이 어댑터가 실제로 보여 주는 팀의 워커만 대상이다.
    if (!teamHandleSet.has(worker.handle)) return null;

    if (!APPROVAL_STATES.has(approval.state)) return null;
    if (!Array.isArray(approval.allowedActions)) return null;
    if (!approval.allowedActions.every((action) => ALLOWED_ACTIONS.has(action))) return null;
    if (!approval.summary || typeof approval.summary.title !== 'string' || !approval.summary.title) {
      return null;
    }

    let expiresAt;
    if (approval.expiresAt != null) {
      const ms = toEpochMs(approval.expiresAt);
      // 만료 시각을 해석할 수 없으면 안전하게 승인 후보에서 제외한다.
      if (ms == null) return null;
      expiresAt = ms;
    }

    return {
      key: `${worker.dispatchId}\u0000${approval.approvalId}`,
      order: [
        Number.isFinite(Number(message.sequence)) ? Number(message.sequence) : -1,
        toEpochMs(message.created_at) || 0,
      ],
      expiresAt,
      approval,
    };
  }

  /** worker.dispatchId + approvalId 별로 가장 최근 보고를 고른다(answered/expired가 open을 덮음). */
  function latestReports(messages, teamHandleSet) {
    const latest = new Map();
    for (const message of messages) {
      const report = verifiedApprovalReport(message, teamHandleSet);
      if (!report) continue;
      const previous = latest.get(report.key);
      if (!previous) {
        latest.set(report.key, report);
        continue;
      }
      const a = report.order;
      const b = previous.order;
      if (a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1])) latest.set(report.key, report);
    }
    return [...latest.values()];
  }

  function approvalCandidate(report) {
    const approval = report.approval;
    const summary = { title: approval.summary.title };
    if (approval.summary.detail != null) summary.detail = approval.summary.detail;
    const candidate = {
      worker: {
        handle: approval.worker.handle,
        dispatchId: approval.worker.dispatchId,
      },
      approvalId: approval.approvalId,
      state: 'open',
      allowedActions: approval.allowedActions.slice(),
      summary,
    };
    if (approval.personOnly === true) candidate.personOnly = true;
    if (report.expiresAt != null) candidate.expiresAt = report.expiresAt;
    return candidate;
  }

  async function getSnapshot() {
    const listArgs = ['terminal', 'list', '--environment', 'local'];
    if (worktree != null && worktree !== '') listArgs.push('--worktree', String(worktree));
    listArgs.push('--json');

    const inboxArgs = [
      'orchestration',
      'inbox',
      '--environment',
      'local',
      '--run',
      runId,
      '--full',
      '--json',
    ];

    // 상태는 worktree ps에서만 가져온다. 이 조회가 실패하면 패널은
    // 온라인으로 두되 상태만 unknown으로 남긴다(과거 inbox로 추정하지 않음).
    const statusPromise = (async () => {
      try {
        const doc = await invoke(['worktree', 'ps', '--agent-wait', '--json']);
        const root = unwrapResult(parseJsonOutput(doc, 'worktree ps'));
        return Array.isArray(root && root.worktrees) ? root.worktrees : null;
      } catch (error) {
        return null;
      }
    })();

    const [terminalDoc, inboxDoc, worktrees] = await Promise.all([
      invoke(listArgs),
      invoke(inboxArgs),
      statusPromise,
    ]);

    const terminalRoot = unwrapResult(parseJsonOutput(terminalDoc, 'terminal list'));
    const terminals = Array.isArray(terminalRoot && terminalRoot.terminals)
      ? terminalRoot.terminals
      : null;
    if (!terminals) throw new Error('terminal list: terminals 배열이 없습니다');

    const inboxRoot = unwrapResult(parseJsonOutput(inboxDoc, 'orchestration inbox'));
    const messages = Array.isArray(inboxRoot && inboxRoot.messages) ? inboxRoot.messages : null;
    if (!messages) throw new Error('orchestration inbox: messages 배열이 없습니다');

    const byRole = teamTerminals(terminals);

    // 고유하게 확인된 역할만 패널/승인 대상으로 삼는다. 중복이면 오프라인.
    const unique = new Map();
    for (const [role, list] of byRole) {
      if (list.length === 1) unique.set(role, list[0]);
    }
    liveHandles = new Set([...unique.values()].map((terminal) => terminal.handle));

    // 승인 보고는 open/answered/expired 중 가장 최근 상태를 따르고,
    // open인 쌍만 후보로 남긴다.
    const reports = latestReports(messages, liveHandles);
    const candidates = [];
    for (const report of reports) {
      if (report.approval.state !== 'open') continue;
      candidates.push(approvalCandidate(report));
    }
    candidates.sort((left, right) => (right.expiresAt || 0) - (left.expiresAt || 0));

    const panels = TEAM_KEYS.map((key) => {
      const terminal = unique.get(key);
      if (!terminal) return { key, handle: null, status: 'offline' };
      const info = agentInfoFromWorktrees(worktrees, terminal);
      return {
        key,
        handle: terminal.handle,
        status: info.status,
        wait: info.wait,
      };
    });

    return {
      panels,
      approvals: candidates,
      canApprove: approvalEnabledNow(),
    };
  }

  /**
   * 최근 스냅샷에서 확인된 이 개발팀 핸들만 UI로 전환한다.
   * 임의 핸들이나 다른 탭의 터미널은 열지 않는다.
   */
  async function openPanel(handle) {
    if (typeof handle !== 'string' || !liveHandles.has(handle)) {
      return { ok: false, code: 'not-team-handle' };
    }
    try {
      const reply = await invoke(['terminal', 'switch', '--environment', 'local', '--terminal', handle, '--json']);
      const focus = unwrapResult(parseJsonOutput(reply, 'terminal switch'))?.focus;
      if (focus?.handle !== handle || focus.tabId !== teamTabId || focus.navigated !== true) {
        return { ok: false, code: 'focus-not-confirmed', handle };
      }
      return { ok: true, handle, navigated: true };
    } catch (error) {
      return { ok: false, code: 'command-failed', handle, error };
    }
  }

  /**
   * 해당 Run의 최신 검증된 open + allow 요청 한 쌍만 승인한다.
   * 기본 설정에서는 어떤 CLI도 실행하지 않고 즉시 거부한다.
   */
  async function approve({ dispatchId, approvalId, reason } = {}) {
    if (!approvalEnabledNow()) {
      return { ok: false, code: 'approval-disabled' };
    }
    if (typeof dispatchId !== 'string' || !dispatchId) {
      return { ok: false, code: 'invalid-request' };
    }
    if (typeof approvalId !== 'string' || !approvalId) {
      return { ok: false, code: 'invalid-request' };
    }
    const token = `${dispatchId}\u0000${approvalId}`;
    if (approving.has(token)) {
      return { ok: false, code: 'in-flight' };
    }
    approving.add(token);
    try {
      // 승인 직전에 같은 Run의 수신함을 다시 읽어 최신 상태로 재검증한다.
      const snapshot = await getSnapshot();
      const candidate = snapshot.approvals.find(
        (approval) =>
          approval.worker.dispatchId === dispatchId && approval.approvalId === approvalId,
      );
      if (
        !candidate ||
        candidate.state !== 'open' ||
        !candidate.allowedActions.includes('allow') ||
        candidate.personOnly === true
      ) {
        return { ok: false, code: 'not-approvable' };
      }

      const args = [
        'orchestration',
        'approve',
        '--dispatch',
        dispatchId,
        '--prompt',
        approvalId,
        '--reason',
        typeof reason === 'string' && reason ? reason : DEFAULT_APPROVE_REASON,
        '--from',
        coordinatorHandle,
      ];
      try {
        const raw = await invoke(args);
        return {
          ok: true,
          dispatchId,
          approvalId,
          result: parseJsonOutput(raw, 'orchestration approve'),
        };
      } catch (error) {
        // 응답이 불명확해도 어댑터는 스스로 재전송하지 않는다.
        return { ok: false, code: 'command-failed', dispatchId, approvalId, error };
      }
    } finally {
      approving.delete(token);
    }
  }

  return { getSnapshot, openPanel, approve };
}

module.exports = { createOrcaAdapter };
