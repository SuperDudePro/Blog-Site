export const MAX_COMMENT_BODY_LENGTH = 2000;
export const MAX_DISPLAY_NAME_LENGTH = 60;
export const MAX_REASON_LENGTH = 300;
export const VERIFY_HASH_PARAM = 'comment_verify';

export type SiteId = 'ood' | 'le';

export type CommentStatus = 'pending' | 'approved' | 'rejected' | 'hidden';

export type ApiErrorCode =
  | 'aborted'
  | 'network_error'
  | 'service_unavailable'
  | 'rate_limited'
  | 'unauthorized'
  | 'csrf_invalid'
  | 'origin_rejected'
  | 'invalid_token'
  | 'post_not_allowed'
  | 'parent_not_allowed'
  | 'validation_error'
  | 'conflict'
  | 'unknown_error';

export type ApiFailure = {
  ok: false;
  code: ApiErrorCode;
  error: string;
};

export type ApiResult<T extends Record<string, unknown>> =
  | ({ ok: true } & T)
  | ApiFailure;

export interface PublicComment {
  id: string;
  parentId: string | null;
  author: string;
  body: string;
  createdAt: string;
}

export interface OwnComment {
  id: string;
  parentId: string | null;
  body: string;
  status: CommentStatus;
  createdAt: string;
}

export interface SessionUser {
  id: string;
  displayName: string;
}

export interface ExportedCommentRecord {
  id: string;
  post: string;
  parentId: string | null;
  author: string;
  body: string;
  status: CommentStatus;
  createdAt: string;
}

export interface PrivacyExportPayload {
  exportedAt: string;
  user: SessionUser;
  comments: ExportedCommentRecord[];
  reports: { id: string; post: string; reason: string; createdAt: string }[];
}

/* Moderation contracts: executed strictly via injected verified owner callbacks */

export type ModerationQueueFilter = 'pending' | 'reported';
export type ModerationDecision = 'approve' | 'reject' | 'hide';

export interface ModerationReportSummary {
  id: string;
  reason: string;
  createdAt: string;
}

export interface ModerationQueueItem {
  id: string;
  site: SiteId;
  post: string;
  parentId: string | null;
  author: string;
  body: string;
  status: CommentStatus;
  createdAt: string;
  reportCount: number;
  reports: ModerationReportSummary[];
}

export interface ModerationTransport {
  listQueue(params: {
    filter: ModerationQueueFilter;
    site?: SiteId | 'all';
    cursor: string | null;
    limit: number;
    signal?: AbortSignal;
  }): Promise<
    ApiResult<{
      items: ModerationQueueItem[];
      nextCursor: string | null;
    }>
  >;

  decide(params: {
    site: SiteId;
    post: string;
    commentId: string;
    decision: ModerationDecision;
    expectedStatus: CommentStatus;
    reason: string;
    idempotencyKey: string;
    signal?: AbortSignal;
  }): Promise<
    ApiResult<{
      id: string;
      status: CommentStatus;
      auditId: string;
    }>
  >;
}
