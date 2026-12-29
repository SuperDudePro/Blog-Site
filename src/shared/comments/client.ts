import {createPost,readSession,fetchExport,loadOwn,createEraser,type EraseOutcome} from './clientContract';
import {
  MAX_COMMENT_BODY_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_REASON_LENGTH,
  VERIFY_HASH_PARAM,
  type ApiErrorCode,
  type ApiFailure,
  type ApiResult,
  type OwnComment,
  type PrivacyExportPayload,
  type PublicComment,
  type SessionUser,
} from './types';

const SAFE_ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  aborted: 'Request cancelled.',
  network_error: 'Network connection failed. Your draft is preserved and you can retry.',
  service_unavailable: 'Comments are temporarily unavailable. Please try again shortly.',
  rate_limited: 'Too many requests right now. Please wait a moment before trying again.',
  unauthorized: 'Your session expired. Please sign in again.',
  csrf_invalid: 'Security token expired. Your session was refreshed—please retry.',
  origin_rejected: 'Request origin could not be verified.',
  invalid_token: 'This sign-in link has expired or was already used. Request a new link.',
  post_not_allowed: 'Comments are not open on this page.',
  parent_not_allowed: 'Replies can only be added to top-level approved comments on this article.',
  validation_error: 'Please check your input and try again.',
  conflict: 'This action was already processed.',
  unknown_error: 'Unable to complete that request. Please try again.',
};

const KNOWN_CODES = new Set<string>(Object.keys(SAFE_ERROR_MESSAGES));
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{16,512}$/;

// Ephemeral in-memory slot so React 19 StrictMode double-effects do not lose the scrubbed URL hash.
// Never written to localStorage, sessionStorage, cookies, or console logs.
let ephemeralVerificationToken: string | null = null;

export function claimVerificationTokenFromHash(): string | null {
  if (typeof window === 'undefined') return null;
  if (ephemeralVerificationToken) return ephemeralVerificationToken;

  const rawHash = window.location.hash;
  if (!rawHash || rawHash.length < 2) return null;

  const fragmentBody = rawHash.slice(1);
  // Only intercept dedicated verification fragments; preserve normal article anchor hashes.
  const params = new URLSearchParams(fragmentBody);
  const candidate = params.get(VERIFY_HASH_PARAM);
  if (!candidate || !TOKEN_PATTERN.test(candidate)) {
    return null;
  }

  ephemeralVerificationToken = candidate;
  const cleanUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(null, '', cleanUrl);
  return ephemeralVerificationToken;
}

export function clearEphemeralVerificationToken(): void {
  ephemeralVerificationToken = null;
}

export function sanitizePlainText(
  input: string,
  maxLength: number,
  options: { allowNewlines?: boolean } = {}
): string {
  const normalized = input.replace(/\r\n?/g, '\n');
  // Strip C0/C1 control characters except \n (when permitted) and \t -> space.
  const stripped = normalized
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  const formatted = options.allowNewlines ? stripped : stripped.replace(/\n+/g, ' ');
  return formatted.slice(0, maxLength);
}

export function validateCommentBody(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = sanitizePlainText(raw, MAX_COMMENT_BODY_LENGTH + 1, { allowNewlines: true });
  const trimmed = cleaned.trim();
  if (!trimmed) {
    return { ok: false, error: 'Write a comment before submitting.' };
  }
  if (cleaned.length > MAX_COMMENT_BODY_LENGTH) {
    return { ok: false, error: `Comments must be ${MAX_COMMENT_BODY_LENGTH} characters or fewer.` };
  }
  return { ok: true, value: trimmed };
}

export function validateDisplayName(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = sanitizePlainText(raw, MAX_DISPLAY_NAME_LENGTH + 1, { allowNewlines: false }).trim();
  if (!cleaned) {
    return { ok: false, error: 'Enter a display name to continue.' };
  }
  if (cleaned.length > MAX_DISPLAY_NAME_LENGTH) {
    return { ok: false, error: `Display names must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.` };
  }
  return { ok: true, value: cleaned };
}

export function validateReason(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = sanitizePlainText(raw, MAX_REASON_LENGTH + 1, { allowNewlines: false }).trim();
  if (!cleaned) {
    return { ok: false, error: 'Provide a concise reason.' };
  }
  if (cleaned.length > MAX_REASON_LENGTH) {
    return { ok: false, error: `Reason must be ${MAX_REASON_LENGTH} characters or fewer.` };
  }
  return { ok: true, value: cleaned };
}

export function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeFailure(rawCode: unknown, status?: number): ApiFailure {
  if (typeof rawCode === 'string' && KNOWN_CODES.has(rawCode)) {
    const code = rawCode as ApiErrorCode;
    return { ok: false, code, error: SAFE_ERROR_MESSAGES[code] };
  }
  if (status === 429) {
    return { ok: false, code: 'rate_limited', error: SAFE_ERROR_MESSAGES.rate_limited };
  }
  if (status === 401) {
    return { ok: false, code: 'unauthorized', error: SAFE_ERROR_MESSAGES.unauthorized };
  }
  if (status === 403) {
    return { ok: false, code: 'csrf_invalid', error: SAFE_ERROR_MESSAGES.csrf_invalid };
  }
  if (status && status >= 500) {
    return { ok: false, code: 'service_unavailable', error: SAFE_ERROR_MESSAGES.service_unavailable };
  }
  return { ok: false, code: 'unknown_error', error: SAFE_ERROR_MESSAGES.unknown_error };
}

export interface CommentsClient {
  listApproved(params: {
    post: string;
    cursor?: string | null;
    signal?: AbortSignal;
  }): Promise<ApiResult<{ comments: PublicComment[]; nextCursor: string | null }>>;

  getSession(signal?: AbortSignal): Promise<ApiResult<{ user: SessionUser | null; csrf: string | null }>>;

  requestSignIn(params: { email: string; signal?: AbortSignal }): Promise<ApiResult<Record<string, never>>>;

  verifySignIn(params: {
    token: string;
    displayName: string;
    signal?: AbortSignal;
  }): Promise<ApiResult<{ user: SessionUser; csrf: string }>>;

  signOut(params: { csrf: string; signal?: AbortSignal }): Promise<ApiResult<Record<string, never>>>;

  createComment(params: {
    csrf: string;
    post: string;
    parentId: string | null;
    body: string;
    idempotencyKey: string;
    signal?: AbortSignal;
  }): Promise<ApiResult<{ id: string; status: 'pending' }>>;

  reportComment(params: {
    csrf: string;
    post: string;
    id: string;
    reason: string;
    idempotencyKey: string;
    signal?: AbortSignal;
  }): Promise<ApiResult<Record<string, never>>>;

  listOwn(params: {
    csrf: string;
    post: string;
    cursor?: string | null;
    signal?: AbortSignal;
  }): Promise<ApiResult<{ comments: OwnComment[]; nextCursor: string | null }>>;

  deleteOwn(params: {
    csrf: string;
    post: string;
    id: string;
    idempotencyKey: string;
    signal?: AbortSignal;
  }): Promise<ApiResult<Record<string, never>>>;

  eraseOwn(csrf: string, typed: string): Promise<EraseOutcome>;

  exportOwnData(params: {
    csrf: string;
    signal?: AbortSignal;
  }): Promise<ApiResult<{ exportData: PrivacyExportPayload }>>;
}

export function createCommentsClient(endpoint = '/api/comments'): CommentsClient {
  if (endpoint !== '/api/comments') throw new Error('Unexpected comments endpoint');
  const post = createPost();
  const erase = createEraser(post, () => {});
  async function parseResponse<T extends Record<string, unknown>>(res: Response): Promise<ApiResult<T>> {
    let data: Record<string, unknown> | null = null;
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      return normalizeFailure(undefined, res.status);
    }

    if (!res.ok || !data || typeof data !== 'object' || data.ok !== true) {
      return normalizeFailure(data?.code, res.status);
    }

    return data as { ok: true } & T;
  }

  async function safeFetch<T extends Record<string, unknown>>(
    url: string,
    init: RequestInit
  ): Promise<ApiResult<T>> {
    try {
      const res = await fetch(url, init);
      return await parseResponse<T>(res);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, code: 'aborted', error: SAFE_ERROR_MESSAGES.aborted };
      }
      if (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError') {
        return { ok: false, code: 'aborted', error: SAFE_ERROR_MESSAGES.aborted };
      }
      return { ok: false, code: 'network_error', error: SAFE_ERROR_MESSAGES.network_error };
    }
  }

  function postAction<T extends Record<string, unknown>>(
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<ApiResult<T>> {
    // Strictly never attach client tenant, site, or role claims.
    return safeFetch<T>(endpoint, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }

  return {
    async listApproved({ post, cursor, signal }) {
      const qs = new URLSearchParams({ post });
      if (cursor) qs.set('cursor', cursor);
      // GET strictly omits session credentials and private data.
      const res = await safeFetch<{ comments: PublicComment[]; nextCursor: string | null }>(
        `${endpoint}?${qs.toString()}`,
        {
          method: 'GET',
          cache: 'no-store',
          redirect: 'error',
          credentials: 'omit',
          headers: { Accept: 'application/json' },
          ...(signal ? { signal } : {}),
        }
      );
      // Anonymous public reads have no comment session to expire. A hosting/auth
      // gate can reject the request independently of the site's comment service.
      if (!res.ok) return res.code === 'unauthorized' || res.code === 'csrf_invalid'
        ? normalizeFailure('service_unavailable') : res;
      if (!Array.isArray(res.comments) || !res.comments.every(c => c && typeof c.id === 'string' && (c.parentId === null || typeof c.parentId === 'string') && typeof c.author === 'string' && typeof c.body === 'string' && typeof c.createdAt === 'string') || !(res.nextCursor === null || typeof res.nextCursor === 'string')) return normalizeFailure(undefined);
      return { ok: true, comments: res.comments, nextCursor: res.nextCursor };
    },

    getSession(signal) {
      return readSession(post, signal);
    },

    async requestSignIn({ email, signal }) {
      const result = await postAction<Record<string, never>>({ action: 'signin', email: email.trim() }, signal);
      // Requesting the initial email does not require an existing reader session.
      return !result.ok && (result.code === 'unauthorized' || result.code === 'csrf_invalid')
        ? normalizeFailure('service_unavailable') : result;
    },

    verifySignIn({ token, displayName, signal }) {
      return postAction<{ user: SessionUser; csrf: string }>(
        { action: 'verify', token, displayName },
        signal
      );
    },

    signOut({ csrf, signal }) {
      return postAction<Record<string, never>>({ action: 'signout', csrf }, signal);
    },

    async createComment({ csrf, post, parentId, body, idempotencyKey, signal }) {
      const result = await postAction<{ id: string; status: 'pending' }>({ action: 'create', csrf, post, parentId, body, idempotencyKey }, signal);
      if (result.ok && (typeof result.id !== 'string' || result.status !== 'pending')) return normalizeFailure(undefined);
      return result;
    },

    reportComment({ csrf, post, id, reason, idempotencyKey, signal }) {
      return postAction<Record<string, never>>(
        { action: 'report', csrf, post, id, reason, idempotencyKey },
        signal
      );
    },

    listOwn({ csrf, post: slug, cursor, signal }) {
      return loadOwn(post, csrf, slug, cursor ?? null, signal);
    },

    deleteOwn({ csrf, post, id, idempotencyKey, signal }) {
      return postAction<Record<string, never>>(
        { action: 'delete', csrf, post, id, idempotencyKey },
        signal
      );
    },

    eraseOwn(csrf, typed) { return erase(csrf, typed); },
    async exportOwnData({ csrf, signal }) {
      const res = await fetchExport(post, csrf, signal);
      if (!res.ok) return res;
      const { exportedAt, user, comments, reports } = res;
      return { ok: true, exportData: { exportedAt, user, comments, reports } };
    },
  };
}
