import type {
  ApiErrorCode, ApiFailure, ApiResult, CommentStatus, ModerationDecision, ModerationQueueItem,
  ModerationTransport, OwnComment, PrivacyExportPayload, SessionUser,
} from './types';

type Fields = Record<string, unknown>;
type SignedIn = { user: SessionUser; csrf: string };
type OwnPage = { comments: OwnComment[]; nextCursor: string | null };
type Receipt = { id: string; status: CommentStatus; auditId: string };
export type Session = { user: SessionUser | null; csrf: string | null };
export type ExportFields = { [K in keyof PrivacyExportPayload]: PrivacyExportPayload[K] };

// Sends one request and resolves to the parsed reply. It never throws and never retries.
export type PostAction = (payload: Fields, signal?: AbortSignal) => Promise<unknown>;

export const LOGIN_PATH = '/comments-login/';

export const ERASE_PHRASE = 'ERASE';

const MAX_OWN_PAGES = 6; // The server keeps at most 128 comments per user, 25 to a page.
const CODES: ReadonlySet<string> = new Set<ApiErrorCode>([
  'aborted', 'network_error', 'service_unavailable', 'rate_limited', 'unauthorized', 'csrf_invalid',
  'origin_rejected', 'invalid_token', 'post_not_allowed', 'parent_not_allowed', 'validation_error',
  'conflict', 'unknown_error',
]);
// After these, the server may or may not have acted.
const UNCERTAIN: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'aborted', 'network_error', 'service_unavailable', 'unknown_error',
]);
const STATUSES: ReadonlySet<string> = new Set<CommentStatus>(['pending', 'approved', 'rejected', 'hidden']);
const RESULTS: Record<ModerationDecision, CommentStatus> = { approve: 'approved', reject: 'rejected', hide: 'hidden' };
const MALFORMED: ApiFailure = { ok: false, code: 'unknown_error', error: 'The server sent an unexpected reply.' };


const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const every = (v: unknown, check: (item: unknown) => boolean) => Array.isArray(v) && v.every((item) => check(item));
const isTime = (v: unknown) => {
  const time = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === v;
};
const isUser = (v: unknown) => isObject(v) && isText(v.id) && isText(v.displayName);
const isOwn = (v: unknown) =>
  isObject(v) && isText(v.id) && (v.parentId === null || isText(v.parentId)) && isText(v.body) &&
  isText(v.status) && STATUSES.has(v.status) && isTime(v.createdAt);
const isExported = (v: unknown) => isOwn(v) && isObject(v) && isText(v.post) && isText(v.author);
const isReport = (v: unknown) =>
  isObject(v) && isText(v.id) && isText(v.post) && isText(v.reason) && isTime(v.createdAt);

// A success that fails its check becomes a failure. Missing values are never filled in.

function read<T extends Fields>(reply: unknown, valid: (v: Fields) => boolean): ApiResult<T> {
  if (!isObject(reply)) return MALFORMED;
  if (reply.ok === true && valid(reply)) return reply as unknown as { ok: true } & T;
  if (reply.ok === false && isText(reply.code) && CODES.has(reply.code) && typeof reply.error === 'string') {
    return { ok: false, code: reply.code as ApiErrorCode, error: reply.error };
  }
  return MALFORMED;
}

export function createPost(fetchImpl: typeof fetch = (...args) => fetch(...args)): PostAction {
  return async (payload, signal) => {
    let response: Response;
    try {
      // Leave mode unset. With mode "same-origin" and a no-referrer page, browsers send
      // "Origin: null", which the server refuses.
      response = await fetchImpl('/api/comments', {

        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      });
    } catch {
      return signal?.aborted
        ? { ok: false, code: 'aborted', error: 'The request was cancelled.' }
        : { ok: false, code: 'network_error', error: 'Could not reach the server.' };
    }
    const value = await response.json().catch(() => null);
    if (!response.ok && isObject(value) && value.ok === true) return MALFORMED;
    return value;
  };
}


export async function readSession(post: PostAction, signal?: AbortSignal): Promise<ApiResult<Session>> {
  return read<Session>(await post({ action: 'session' }, signal), (v) =>
    (v.user === null && v.csrf === null) || (isUser(v.user) && isText(v.csrf)));
}

export async function fetchExport(post: PostAction, csrf: string, signal?: AbortSignal): Promise<ApiResult<ExportFields>> {
  return read<ExportFields>(await post({ action: 'export', csrf }, signal), (v) =>
    isTime(v.exportedAt) && isUser(v.user) && every(v.comments, isExported) && every(v.reports, isReport));
}

export function exportFile({ exportedAt, user, comments, reports }: ExportFields): { name: string; text: string } {
  return {
    name: `comments-export-${exportedAt.slice(0, 10)}.json`,
    text: JSON.stringify({ exportedAt, user, comments, reports }, null, 2),
  };

}

// Deleted comments leave gaps, so a page can be empty and still have a next cursor.
export async function loadOwn(
  post: PostAction, csrf: string, slug: string, start: string | null, signal?: AbortSignal,
): Promise<ApiResult<OwnPage>> {
  const seen = new Set([start]);
  let cursor = start;
  for (let page = 1; ; page += 1) {
    const result = read<OwnPage>(await post({ action: 'own', csrf, post: slug, cursor }, signal), (v) =>
      every(v.comments, isOwn) && (v.nextCursor === null || isText(v.nextCursor)));
    if (!result.ok || result.comments.length || result.nextCursor === null) return result;
    if (seen.has(result.nextCursor)) return MALFORMED;
    if (page === MAX_OWN_PAGES) return result;
    cursor = result.nextCursor;
    seen.add(cursor);

  }
}

// Show "no comments yet" only for "empty". Keep the load-more button for "more".
export function ownView(count: number, nextCursor: string | null): 'empty' | 'more' | 'complete' {
  if (nextCursor !== null) return 'more';
  return count ? 'complete' : 'empty';
}

export function createDecider(
  transport: Pick<ModerationTransport, 'decide'>, newKey: () => string = () => crypto.randomUUID(),
) {
  const keys = new Map<string, string>();
  return async (
    item: Pick<ModerationQueueItem, 'site' | 'post' | 'id' | 'status'>,
    decision: ModerationDecision, reason: string, signal?: AbortSignal,

  ): Promise<ApiResult<Receipt>> => {
    const request = {
      site: item.site, post: item.post, commentId: item.id, decision,
      expectedStatus: item.status, reason: reason.trim(),
    };
    const slot = JSON.stringify(request);
    const idempotencyKey = keys.get(slot) ?? newKey();
    keys.set(slot, idempotencyKey);
    const reply = await transport.decide({ ...request, idempotencyKey, ...(signal ? { signal } : {}) });
    const result = read<Receipt>(reply, (v) =>
      v.id === item.id && v.status === RESULTS[decision] && isText(v.auditId));
    // Keep the key while the outcome is unknown, so a manual retry returns the same receipt.
    // Drop it otherwise, or repeating this decision later would replay the old receipt.
    if (result.ok || !UNCERTAIN.has(result.code)) keys.delete(slot);
    return result;
  };

}

export type EraseOutcome =
  | { state: 'erased' }
  | { state: 'busy' }
  | { state: 'not_confirmed' }
  | { state: 'refused'; failure: ApiFailure }
  | { state: 'unconfirmed'; session: 'ended' | 'active' | 'unknown' };

export function createEraser(post: PostAction, resetSession: () => void) {
  let busy = false;
  return async (csrf: string, typed: string): Promise<EraseOutcome> => {
    if (busy) return { state: 'busy' };
    if (typed !== ERASE_PHRASE) return { state: 'not_confirmed' };
    busy = true;
    try {

      const result = read<Fields>(await post({ action: 'erase', csrf }), () => true);
      if (!result.ok && !UNCERTAIN.has(result.code)) {
        if (result.code === 'unauthorized') resetSession();
        return { state: 'refused', failure: result };
      }
      // Never send the erase again. Read the session once to see what happened.
      const after = await readSession(post);
      const session = !after.ok ? 'unknown' : after.user === null ? 'ended' : 'active';
      if (session === 'ended' || (result.ok && session === 'unknown')) resetSession();
      return result.ok && session !== 'active' ? { state: 'erased' } : { state: 'unconfirmed', session };
    } finally {
      busy = false;
    }
  };
}


export function eraseMessage(outcome: EraseOutcome): string {
  switch (outcome.state) {
    case 'erased': return 'Your comment account and comments have been erased.';
    case 'busy': return 'The erase request is still running.';
    case 'not_confirmed': return `Type ${ERASE_PHRASE} to confirm.`;
    case 'refused': return outcome.failure.error;
    case 'unconfirmed':
      if (outcome.session === 'ended') return 'Your session ended, but the erase was not confirmed. Sign in again to check.';
      if (outcome.session === 'active') return 'The erase was not confirmed, and you are still signed in.';
      return 'The erase was not confirmed. Reload the page to check before trying again.';
  }
}

type LoginWindow = {
  location: Pick<Location, 'pathname' | 'search' | 'hash'>;
  history: Pick<History, 'state' | 'replaceState'>;

};

// Works only on the login route. It removes the fragment and sends nothing.
export function takeLoginToken({ location, history }: LoginWindow, param: string): string | null {
  const { pathname, search, hash } = location;
  if (pathname !== LOGIN_PATH && `${pathname}/` !== LOGIN_PATH) return null;
  if (hash) history.replaceState(history.state, '', pathname + search);
  const [name, token = '', ...rest] = hash.slice(1).split('=');
  return name === param && !rest.length && /^[a-f0-9]{64}\.[\w-]{43}$/.test(token) ? token : null;
}

export type LoginOutcome =
  | ({ state: 'signed_in' } & SignedIn)
  | { state: 'expired' }
  | { state: 'retry'; failure: ApiFailure };


export async function confirmLogin(post: PostAction, token: string, displayName: string): Promise<LoginOutcome> {
  const result = read<SignedIn>(await post({ action: 'verify', token, displayName: displayName.trim() }), (v) =>
    isUser(v.user) && isText(v.csrf));
  if (result.ok) return { state: 'signed_in', user: result.user, csrf: result.csrf };
  return result.code === 'invalid_token' ? { state: 'expired' } : { state: 'retry', failure: result };
}
