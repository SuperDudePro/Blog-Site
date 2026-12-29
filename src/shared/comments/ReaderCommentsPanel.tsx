import {ERASE_PHRASE,eraseMessage} from './clientContract';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  createCommentsClient,
  createIdempotencyKey,
  sanitizePlainText,
  validateCommentBody,
  validateReason,
  type CommentsClient,
} from './client';
import {
  MAX_COMMENT_BODY_LENGTH,
  MAX_REASON_LENGTH,
  type OwnComment,
  type PublicComment,
  type SessionUser,
} from './types';

export interface ReaderCommentsPanelProps {
  /** Canonical published article slug from static allowlist manifest */
  post: string;
  /** Fails closed when false (e.g., draft or unlisted page) */
  allowlisted?: boolean;
  /** Same-origin endpoint; defaults to /api/comments */
  endpoint?: string;
  /** Optional injected client for deterministic tests */
  client?: CommentsClient;
}

interface ThreadedItems {
  topLevel: Array<
    | { kind: 'root'; comment: PublicComment; replies: PublicComment[] }
    | { kind: 'orphan-reply'; comment: PublicComment }
  >;
}

function buildBoundedThreads(comments: PublicComment[]): ThreadedItems {
  const byId = new Map<string, PublicComment>();
  for (const c of comments) {
    if (!byId.has(c.id)) byId.set(c.id, c);
  }

  const repliesByRoot = new Map<string, PublicComment[]>();
  const orphanIds = new Set<string>();

  for (const c of comments) {
    if (c.parentId === null) continue;
    const parent = byId.get(c.parentId);
    // Depth bounded strictly to 2: replies attach only to loaded depth-1 parents.
    if (parent && parent.parentId === null) {
      const bucket = repliesByRoot.get(parent.id) ?? [];
      bucket.push(c);
      repliesByRoot.set(parent.id, bucket);
    } else {
      orphanIds.add(c.id);
    }
  }

  const topLevel: ThreadedItems['topLevel'] = [];
  const seen = new Set<string>();

  for (const c of comments) {
    if (seen.has(c.id)) continue;
    if (c.parentId === null) {
      seen.add(c.id);
      const replies = repliesByRoot.get(c.id) ?? [];
      for (const r of replies) seen.add(r.id);
      topLevel.push({ kind: 'root', comment: c, replies });
    } else if (orphanIds.has(c.id)) {
      seen.add(c.id);
      topLevel.push({ kind: 'orphan-reply', comment: c });
    }
  }

  return { topLevel };
}

function formatDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(parsed));
  } catch {
    return iso.slice(0, 10);
  }
}

export function ReaderCommentsPanel({
  post,
  allowlisted = true,
  endpoint = '/api/comments',
  client: injectedClient,
}: ReaderCommentsPanelProps): React.ReactElement | null {
  const cleanPost = post.trim();
  const baseId = useId();

  const api = useMemo(
    () => injectedClient ?? createCommentsClient(endpoint),
    [injectedClient, endpoint]
  );

  // Public approved comments
  const [hydrated, setHydrated] = useState(false);
  const [comments, setComments] = useState<PublicComment[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [listReady, setListReady] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);

  // Session & CSRF (held strictly in React state; cookie is HttpOnly __Host-comment_session)
  const [user, setUser] = useState<SessionUser | null>(null);
  const [csrf, setCsrf] = useState<string | null>(null);

  // Email sign-in flow
  const [showSignIn, setShowSignIn] = useState(false);
  const [signInEmail, setSignInEmail] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [signInSent, setSignInSent] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const signInAbortRef = useRef<AbortController | null>(null);

  // Top-level composer
  const [composerBody, setComposerBody] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const composerIdemRef = useRef<string | null>(null);
  const composerAbortRef = useRef<AbortController | null>(null);

  // Inline depth-2 reply composer (only for depth-1 root comments)
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const replyIdemRef = useRef<string | null>(null);
  const replyAbortRef = useRef<AbortController | null>(null);

  // Inline report disclosure
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const reportIdemRef = useRef<string | null>(null);
  const reportAbortRef = useRef<AbortController | null>(null);

  // Own submissions on this post
  const [ownComments, setOwnComments] = useState<OwnComment[]>([]);
  const [ownNextCursor, setOwnNextCursor] = useState<string | null>(null);
  const [loadingOwn, setLoadingOwn] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteIdemMapRef = useRef(new Map<string, string>());
  const deleteAbortRef = useRef<AbortController | null>(null);

  // Account actions (export / signout / status notices)
  const [accountBusy, setAccountBusy] = useState<'export' | 'signout' | 'erase' | null>(null);
  const [eraseOpen, setEraseOpen] = useState(false);
  const [eraseTyped, setEraseTyped] = useState('');
  const eraseLock = useRef(false);
  const [eraseLocked, setEraseLocked] = useState(false);
  const [globalStatus, setGlobalStatus] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const refreshSession = useCallback(async (): Promise<{ user: SessionUser | null; csrf: string | null }> => {
    const res = await api.getSession();
    if (res.ok) {
      setUser(res.user);
      setCsrf(res.csrf);
      return { user: res.user, csrf: res.csrf };
    }
    setUser(null); setCsrf(null); setOwnComments([]); setOwnNextCursor(null);
    return { user: null, csrf: null };
  }, [api]);

  const fetchApprovedPage = useCallback(
    async (cursor: string | null, append: boolean) => {
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      setLoadingList(true);
      setListReady(false);
      setListError(null);

      const res = await api.listApproved({
        post: cleanPost,
        cursor,
        signal: controller.signal,
      });

      setLoadingList(false);
      if (!res.ok) {
        if (res.code !== 'aborted') setListError(res.error);
        return;
      }

      setComments((prev) => {
        if (!append) return res.comments;
        const existing = new Set(prev.map((c) => c.id));
        return [...prev, ...res.comments.filter((c) => !existing.has(c.id))];
      });
      setNextCursor(res.nextCursor);
      setListReady(true);
    },
    [api, cleanPost]
  );

  const fetchOwnPage = useCallback(
    async (activeCsrf: string, cursor: string | null, append: boolean) => {
      setLoadingOwn(true);
      const res = await api.listOwn({ csrf: activeCsrf, post: cleanPost, cursor });
      setLoadingOwn(false);
      if (!res.ok) { setGlobalError(res.error); return; }

      setOwnComments((prev) => {
        if (!append) return res.comments;
        const existing = new Set(prev.map((c) => c.id));
        return [...prev, ...res.comments.filter((c) => !existing.has(c.id))];
      });
      setOwnNextCursor(res.nextCursor);
    },
    [api, cleanPost]
  );

  // Client-only hydration effect: zero network activity during Astro SSR.
  useEffect(() => {
    if (!allowlisted || !cleanPost) return;
    setHydrated(true);

    void fetchApprovedPage(null, false);
    void (async () => {
      const sess = await refreshSession();
      if (sess.user && sess.csrf) {
        await fetchOwnPage(sess.csrf, null, false);
      }
    })();

    return () => {
      listAbortRef.current?.abort();
      signInAbortRef.current?.abort();
      composerAbortRef.current?.abort();
      replyAbortRef.current?.abort();
      reportAbortRef.current?.abort();
      deleteAbortRef.current?.abort();
    };
  }, [allowlisted, cleanPost, fetchApprovedPage, fetchOwnPage, refreshSession]);

  const threads = useMemo(() => buildBoundedThreads(comments), [comments]);
  if (!allowlisted || !cleanPost) return null;

  async function handleRequestSignIn(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = signInEmail.trim();
    if (!email || !email.includes('@') || email.length > 254) {
      setSignInError('Enter a valid email address.');
      return;
    }

    signInAbortRef.current?.abort();
    const controller = new AbortController();
    signInAbortRef.current = controller;
    setSigningIn(true);
    setSignInError(null);

    const res = await api.requestSignIn({ email, signal: controller.signal });
    setSigningIn(false);
    if (!res.ok) {
      if (res.code !== 'aborted') setSignInError(res.error);
      return;
    }
    setSignInSent(true);
    setSignInEmail('');
  }

  async function submitNewComment(parentId: string | null) {
    if (!csrf || !user) {
      setShowSignIn(true);
      return;
    }

    const isReply = parentId !== null;
    const rawText = isReply ? replyBody : composerBody;
    const validated = validateCommentBody(rawText);
    if (!validated.ok) {
      if (isReply) setReplyError(validated.error);
      else setComposerError(validated.error);
      return;
    }

    const idemRef = isReply ? replyIdemRef : composerIdemRef;
    if (!idemRef.current) {
      idemRef.current = createIdempotencyKey();
    }

    const abortRef = isReply ? replyAbortRef : composerAbortRef;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (isReply) {
      setSubmittingReply(true);
      setReplyError(null);
    } else {
      setSubmittingComment(true);
      setComposerError(null);
      setComposerNotice(null);
    }

    const res = await api.createComment({
      csrf,
      post: cleanPost,
      parentId,
      body: validated.value,
      idempotencyKey: idemRef.current,
      signal: controller.signal,
    });

    if (isReply) setSubmittingReply(false);
    else setSubmittingComment(false);

    if (!res.ok) {
      if (res.code === 'aborted') return;
      if (res.code === 'csrf_invalid' || res.code === 'unauthorized') {
        await refreshSession();
      }
      if (isReply) setReplyError(res.error);
      else setComposerError(res.error);
      return;
    }

    // Rotate idempotency key only after confirmed delivery.
    idemRef.current = null;
    const optimisticOwn: OwnComment = {
      id: res.id,
      parentId,
      body: validated.value,
      status: res.status,
      createdAt: new Date().toISOString(),
    };
    setOwnComments((prev) => [optimisticOwn, ...prev.filter((item) => item.id !== res.id)]);

    if (isReply) {
      setReplyBody('');
      setReplyTargetId(null);
      setGlobalStatus('Reply submitted and awaiting moderation.');
    } else {
      setComposerBody('');
      setComposerNotice('Comment submitted and awaiting moderation.');
    }
  }

  async function submitReport(commentId: string) {
    if (!csrf || !user) {
      setShowSignIn(true);
      return;
    }

    const checked = validateReason(reportReason);
    if (!checked.ok) {
      setReportError(checked.error);
      return;
    }

    if (!reportIdemRef.current) {
      reportIdemRef.current = createIdempotencyKey();
    }

    reportAbortRef.current?.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;
    setSubmittingReport(true);
    setReportError(null);

    const res = await api.reportComment({
      csrf,
      post: cleanPost,
      id: commentId,
      reason: checked.value,
      idempotencyKey: reportIdemRef.current,
      signal: controller.signal,
    });

    setSubmittingReport(false);
    if (!res.ok) {
      if (res.code === 'aborted') return;
      if (res.code === 'csrf_invalid' || res.code === 'unauthorized') {
        await refreshSession();
      }
      setReportError(res.error);
      return;
    }

    reportIdemRef.current = null;
    setReportReason('');
    setReportTargetId(null);
    setGlobalStatus('Report received for moderator review.');
  }

  async function handleDeleteOwn(commentId: string) {
    if (!csrf) return;
    let idemKey = deleteIdemMapRef.current.get(commentId);
    if (!idemKey) {
      idemKey = createIdempotencyKey();
      deleteIdemMapRef.current.set(commentId, idemKey);
    }

    deleteAbortRef.current?.abort();
    const controller = new AbortController();
    deleteAbortRef.current = controller;
    setDeletingId(commentId);
    setGlobalError(null);

    const res = await api.deleteOwn({
      csrf,
      post: cleanPost,
      id: commentId,
      idempotencyKey: idemKey,
      signal: controller.signal,
    });

    setDeletingId(null);
    if (!res.ok) {
      if (res.code === 'aborted') return;
      setGlobalError(res.error);
      return;
    }

    deleteIdemMapRef.current.delete(commentId);
    setConfirmDeleteId(null);
    setOwnComments((prev) => prev.filter((c) => c.id !== commentId));
    setComments((prev) => prev.filter((c) => c.id !== commentId));
    setGlobalStatus('Your comment was deleted.');
  }

  async function handleExportData() {
    if (!csrf) return;
    setAccountBusy('export');
    setGlobalError(null);
    const res = await api.exportOwnData({ csrf });
    setAccountBusy(null);

    if (!res.ok) {
      setGlobalError(res.error);
      return;
    }

    const json = JSON.stringify(res.exportData, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `comments-export-${res.exportData.exportedAt.slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    setGlobalStatus('Your comment archive was downloaded.');
  }

  async function handleSignOut() {
    if (!csrf) return;
    setAccountBusy('signout');
    setGlobalError(null);
    const res = await api.signOut({ csrf });
    setAccountBusy(null);

    if (!res.ok) {
      setGlobalError(res.error);
      return;
    }

    setUser(null);
    setCsrf(null);
    setOwnComments([]);
    setOwnNextCursor(null);
    setReplyTargetId(null);
    setReportTargetId(null);
    setComposerBody('');
    composerIdemRef.current = null;
    replyIdemRef.current = null;
    reportIdemRef.current = null;
    setGlobalStatus('Signed out.');
  }

  async function handleErase() {
    if (!csrf || eraseTyped !== ERASE_PHRASE || eraseLock.current || accountBusy) return;
    eraseLock.current = true;
    setEraseLocked(true); setAccountBusy('erase'); setGlobalError(null);
    const outcome = await api.eraseOwn(csrf, eraseTyped);
    setEraseTyped(''); setEraseOpen(false); setAccountBusy(null);
    if (outcome.state === 'erased' || (outcome.state === 'unconfirmed' && outcome.session === 'ended') || (outcome.state === 'refused' && outcome.failure.code === 'unauthorized')) {
      setUser(null); setCsrf(null); setOwnComments([]); setOwnNextCursor(null);
      setReplyTargetId(null); setReplyBody(''); setComposerBody(''); setReportTargetId(null); setReportReason('');
      composerIdemRef.current = null; replyIdemRef.current = null; reportIdemRef.current = null; deleteIdemMapRef.current.clear();
      await fetchApprovedPage(null, false);
    }
    if (outcome.state === 'erased') setGlobalStatus(eraseMessage(outcome));
    else setGlobalError(eraseMessage(outcome));
  }

  function renderReportDrawer(comment: PublicComment) {
    if (reportTargetId !== comment.id) return null;
    const reasonFieldId = `${baseId}-report-${comment.id}`;
    return (
      <form
        className="sc-inline-drawer"
        aria-label={`Report comment by ${comment.author}`}
        onSubmit={(e) => {
          e.preventDefault();
          void submitReport(comment.id);
        }}
      >
        <div className="sc-field">
          <label className="sc-label" htmlFor={reasonFieldId}>
            Reason for reporting
          </label>
          <input
            id={reasonFieldId}
            className="sc-input"
            type="text"
            maxLength={MAX_REASON_LENGTH}
            value={reportReason}
            onChange={(e) =>
              setReportReason(sanitizePlainText(e.target.value, MAX_REASON_LENGTH))
            }
            required
            autoFocus
          />
        </div>
        {reportError && (
          <div className="sc-alert" role="alert">
            <span>{reportError}</span>
            <button
              type="button"
              className="sc-btn"
              onClick={() => void submitReport(comment.id)}
              disabled={submittingReport}
            >
              Retry
            </button>
          </div>
        )}
        <div className="sc-form-footer">
          <span className="sc-counter">
            {reportReason.length}/{MAX_REASON_LENGTH}
          </span>
          <div className="sc-actions">
            {submittingReport && (
              <button
                type="button"
                className="sc-btn"
                onClick={() => {
                  reportAbortRef.current?.abort();
                  setSubmittingReport(false);
                }}
              >
                Cancel request
              </button>
            )}
            <button
              type="button"
              className="sc-btn"
              onClick={() => {
                reportAbortRef.current?.abort();
                reportIdemRef.current = null;
                setReportTargetId(null);
                setReportReason('');
                setReportError(null);
              }}
            >
              Close
            </button>
            <button type="submit" className="sc-btn sc-btn-primary" disabled={submittingReport}>
              {submittingReport ? 'Sending…' : 'Submit report'}
            </button>
          </div>
        </div>
      </form>
    );
  }

  return (
    <section className="sc-root" data-comment-post={cleanPost} aria-labelledby={`${baseId}-heading`}>
      <header className="sc-header">
        <h2 id={`${baseId}-heading`} className="sc-heading">
          Reader Comments
        </h2>
        {user && csrf ? (
          <div className="sc-account-bar">
            <span>Signed in as {user.displayName}</span>
            <button
              type="button"
              className="sc-btn-link"
              onClick={() => void handleExportData()}
              disabled={accountBusy !== null}
            >
              {accountBusy === 'export' ? 'Preparing export…' : 'Export my data'}
            </button>
            <button
              type="button"
              className="sc-btn-link"
              onClick={() => void handleSignOut()}
              disabled={accountBusy !== null}
            >
              {accountBusy === 'signout' ? 'Signing out…' : 'Sign out'}
            </button>
            <button type="button" className="sc-btn-link" disabled={accountBusy !== null || eraseLocked} onClick={() => setEraseOpen(true)}>Erase my comment account</button>
          </div>
        ) : (
          hydrated && listReady && !listError &&
          (
            <button
              type="button"
              className="sc-btn"
              aria-expanded={showSignIn}
              onClick={() => {
                setShowSignIn((prev) => !prev);
                setSignInSent(false);
                setSignInError(null);
              }}
            >
              Sign in to comment
            </button>
          )
        )}
      </header>

      {eraseOpen && user && csrf && (
        <form className="sc-card" onSubmit={(e) => {e.preventDefault(); void handleErase();}}>
          <p>This removes your comment account and its comments. Type ERASE to confirm.</p>
          <label htmlFor={`${baseId}-erase`}>Confirmation</label>
          <input id={`${baseId}-erase`} value={eraseTyped} onChange={(e) => setEraseTyped(e.target.value)} autoComplete="off" />
          <button type="button" className="sc-btn" onClick={() => {setEraseOpen(false);setEraseTyped('');}}>Cancel</button>
          <button type="submit" className="sc-btn sc-btn-danger" disabled={eraseTyped !== ERASE_PHRASE || eraseLocked || accountBusy !== null}>Erase account</button>
        </form>
      )}
      {globalStatus && (
        <div className="sc-status" role="status" aria-live="polite">
          <span>{globalStatus}</span>
          <button type="button" className="sc-btn-link" onClick={() => setGlobalStatus(null)}>
            Dismiss
          </button>
        </div>
      )}

      {globalError && (
        <div className="sc-alert" role="alert">
          <span>{globalError}</span>
          <button type="button" className="sc-btn-link" onClick={() => setGlobalError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Passwordless email challenge */}
      {!user && listReady && !listError && showSignIn && (
        <div className="sc-card">
          {signInSent ? (
            <div role="status" aria-live="polite">
              <p style={{ margin: '0 0 0.75rem' }}>
                If that email address can receive messages, a single-use sign-in link has been sent.
              </p>
              <button
                type="button"
                className="sc-btn"
                onClick={() => {
                  setSignInSent(false);
                  setShowSignIn(false);
                }}
              >
                Close
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleRequestSignIn(e)}>
              <div className="sc-field">
                <label className="sc-label" htmlFor={`${baseId}-signin-email`}>
                  Email address for single-use sign-in link
                </label>
                <input
                  id={`${baseId}-signin-email`}
                  className="sc-input"
                  type="email"
                  value={signInEmail}
                  onChange={(e) => setSignInEmail(e.target.value)}
                  required
                  autoComplete="email"
                />
              </div>
              {signInError && (
                <div className="sc-alert" role="alert">
                  <span>{signInError}</span>
                </div>
              )}
              <div className="sc-actions">
                <button
                  type="button"
                  className="sc-btn"
                  onClick={() => {
                    signInAbortRef.current?.abort();
                    setSigningIn(false);
                    setShowSignIn(false);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="sc-btn sc-btn-primary" disabled={signingIn}>
                  {signingIn ? 'Sending…' : signInError ? 'Retry link' : 'Send sign-in link'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Top-level comment composer */}
      {user && csrf && (
        <form
          className="sc-card"
          onSubmit={(e) => {
            e.preventDefault();
            void submitNewComment(null);
          }}
        >
          <div className="sc-field">
            <label className="sc-label" htmlFor={`${baseId}-composer`}>
              Add a comment
            </label>
            <textarea
              id={`${baseId}-composer`}
              className="sc-textarea"
              maxLength={MAX_COMMENT_BODY_LENGTH}
              value={composerBody}
              onChange={(e) => {
                setComposerBody(
                  sanitizePlainText(e.target.value, MAX_COMMENT_BODY_LENGTH, { allowNewlines: true })
                );
              }}
              required
            />
          </div>
          {composerNotice && (
            <div className="sc-status" role="status" aria-live="polite">
              <span>{composerNotice}</span>
            </div>
          )}
          {composerError && (
            <div className="sc-alert" role="alert">
              <span>{composerError}</span>
              <button
                type="button"
                className="sc-btn"
                onClick={() => void submitNewComment(null)}
                disabled={submittingComment}
              >
                Retry
              </button>
            </div>
          )}
          <div className="sc-form-footer">
            <span className="sc-counter" aria-live="polite">
              {composerBody.length}/{MAX_COMMENT_BODY_LENGTH}
            </span>
            <div className="sc-actions">
              {submittingComment && (
                <button
                  type="button"
                  className="sc-btn"
                  onClick={() => {
                    composerAbortRef.current?.abort();
                    setSubmittingComment(false);
                  }}
                >
                  Cancel
                </button>
              )}
              {composerBody.length > 0 && !submittingComment && (
                <button
                  type="button"
                  className="sc-btn"
                  onClick={() => {
                    composerIdemRef.current = null;
                    setComposerBody('');
                    setComposerError(null);
                  }}
                >
                  Clear
                </button>
              )}
              <button type="submit" className="sc-btn sc-btn-primary" disabled={submittingComment}>
                {submittingComment ? 'Submitting…' : 'Post comment'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Own submissions status & self-delete */}
      {user && csrf && (ownComments.length > 0 || loadingOwn || ownNextCursor !== null) && (
        <div className="sc-card" aria-labelledby={`${baseId}-own-heading`}>
          <h3 id={`${baseId}-own-heading`} className="sc-heading" style={{ fontSize: '1.05rem', marginBottom: '0.5rem' }}>
            Your submissions on this article
          </h3>
          <ul className="sc-list">
            {ownComments.map((own) => (
              <li key={own.id} className="sc-item">
                <div className="sc-meta">
                  <span className="sc-badge">{own.status}</span>
                  <time className="sc-time" dateTime={own.createdAt}>
                    {formatDate(own.createdAt)}
                  </time>
                </div>
                <p className="sc-body">{own.body}</p>
                {confirmDeleteId === own.id ? (
                  <div className="sc-actions">
                    <button
                      type="button"
                      className="sc-btn sc-btn-danger"
                      disabled={deletingId === own.id}
                      onClick={() => void handleDeleteOwn(own.id)}
                    >
                      {deletingId === own.id ? 'Deleting…' : 'Confirm delete'}
                    </button>
                    <button
                      type="button"
                      className="sc-btn"
                      onClick={() => {
                        deleteAbortRef.current?.abort();
                        setDeletingId(null);
                        setConfirmDeleteId(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="sc-btn-link"
                    onClick={() => setConfirmDeleteId(own.id)}
                  >
                    Delete
                  </button>
                )}
              </li>
            ))}
          </ul>
          {ownNextCursor && (
            <div className="sc-pagination">
              <button
                type="button"
                className="sc-btn"
                disabled={loadingOwn}
                onClick={() => void fetchOwnPage(csrf, ownNextCursor, true)}
              >
                {loadingOwn ? 'Loading…' : 'More of your submissions'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Public approved comments list */}
      {listError && (
        <div className="sc-alert" role="alert">
          <span>{listError}</span>
          <button
            type="button"
            className="sc-btn"
            onClick={() => void fetchApprovedPage(nextCursor, comments.length > 0)}
          >
            Retry
          </button>
        </div>
      )}

      {!hydrated || (loadingList && comments.length === 0) ? (
        <p className="sc-empty" role="status">
          {hydrated ? 'Loading comments…' : 'Comments load in your browser.'}
        </p>
      ) : !listReady && threads.topLevel.length === 0 ? null : threads.topLevel.length === 0 ? (
        <p className="sc-empty">No approved comments yet.</p>
      ) : (
        <ul className="sc-list">
          {threads.topLevel.map((entry) => {
            if (entry.kind === 'orphan-reply') {
              const orphan = entry.comment;
              return (
                <li key={orphan.id} className="sc-item sc-continuation-item">
                  <p className="sc-continuation-note">Continued reply to an earlier comment</p>
                  <div className="sc-meta">
                    <span className="sc-author">{orphan.author}</span>
                    <time className="sc-time" dateTime={orphan.createdAt}>
                      {formatDate(orphan.createdAt)}
                    </time>
                  </div>
                  <p className="sc-body">{orphan.body}</p>
                  <div className="sc-actions">
                    <button
                      type="button"
                      className="sc-btn-link"
                      onClick={() => {
                        if (!user) {
                          setShowSignIn(true);
                          return;
                        }
                        reportIdemRef.current = null;
                        setReportError(null);
                        setReportReason('');
                        setReportTargetId((prev) => (prev === orphan.id ? null : orphan.id));
                      }}
                    >
                      Report
                    </button>
                  </div>
                  {renderReportDrawer(orphan)}
                </li>
              );
            }

            const { comment, replies } = entry;
            const isReplyingHere = replyTargetId === comment.id;
            const replyFieldId = `${baseId}-reply-${comment.id}`;

            return (
              <li key={comment.id} className="sc-item">
                <article aria-label={`Comment by ${comment.author}`}>
                  <div className="sc-meta">
                    <span className="sc-author">{comment.author}</span>
                    <time className="sc-time" dateTime={comment.createdAt}>
                      {formatDate(comment.createdAt)}
                    </time>
                  </div>
                  <p className="sc-body">{comment.body}</p>
                  <div className="sc-actions">
                    {/* Depth 1 allows Reply; depth 2 items below omit Reply to bound depth to 2 */}
                    <button
                      type="button"
                      className="sc-btn-link"
                      onClick={() => {
                        if (!user) {
                          setShowSignIn(true);
                          return;
                        }
                        replyIdemRef.current = null;
                        setReplyError(null);
                        setReplyBody('');
                        setReplyTargetId((prev) => (prev === comment.id ? null : comment.id));
                      }}
                    >
                      Reply
                    </button>
                    <button
                      type="button"
                      className="sc-btn-link"
                      onClick={() => {
                        if (!user) {
                          setShowSignIn(true);
                          return;
                        }
                        reportIdemRef.current = null;
                        setReportError(null);
                        setReportReason('');
                        setReportTargetId((prev) => (prev === comment.id ? null : comment.id));
                      }}
                    >
                      Report
                    </button>
                  </div>

                  {isReplyingHere && (
                    <form
                      className="sc-inline-drawer"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitNewComment(comment.id);
                      }}
                    >
                      <div className="sc-field">
                        <label className="sc-label" htmlFor={replyFieldId}>
                          Reply to {comment.author}
                        </label>
                        <textarea
                          id={replyFieldId}
                          className="sc-textarea"
                          maxLength={MAX_COMMENT_BODY_LENGTH}
                          value={replyBody}
                          onChange={(e) =>
                            setReplyBody(
                              sanitizePlainText(e.target.value, MAX_COMMENT_BODY_LENGTH, {
                                allowNewlines: true,
                              })
                            )
                          }
                          required
                          autoFocus
                        />
                      </div>
                      {replyError && (
                        <div className="sc-alert" role="alert">
                          <span>{replyError}</span>
                          <button
                            type="button"
                            className="sc-btn"
                            onClick={() => void submitNewComment(comment.id)}
                            disabled={submittingReply}
                          >
                            Retry
                          </button>
                        </div>
                      )}
                      <div className="sc-form-footer">
                        <span className="sc-counter">
                          {replyBody.length}/{MAX_COMMENT_BODY_LENGTH}
                        </span>
                        <div className="sc-actions">
                          <button
                            type="button"
                            className="sc-btn"
                            onClick={() => {
                              replyAbortRef.current?.abort();
                              replyIdemRef.current = null;
                              setSubmittingReply(false);
                              setReplyTargetId(null);
                              setReplyBody('');
                              setReplyError(null);
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="sc-btn sc-btn-primary"
                            disabled={submittingReply}
                          >
                            {submittingReply ? 'Submitting…' : 'Post reply'}
                          </button>
                        </div>
                      </div>
                    </form>
                  )}

                  {renderReportDrawer(comment)}

                  {replies.length > 0 && (
                    <ul className="sc-replies" aria-label={`Replies to ${comment.author}`}>
                      {replies.map((reply) => (
                        <li key={reply.id} className="sc-reply-item">
                          <div className="sc-meta">
                            <span className="sc-author">{reply.author}</span>
                            <time className="sc-time" dateTime={reply.createdAt}>
                              {formatDate(reply.createdAt)}
                            </time>
                          </div>
                          <p className="sc-body">{reply.body}</p>
                          <div className="sc-actions">
                            <button
                              type="button"
                              className="sc-btn-link"
                              onClick={() => {
                                if (!user) {
                                  setShowSignIn(true);
                                  return;
                                }
                                reportIdemRef.current = null;
                                setReportError(null);
                                setReportReason('');
                                setReportTargetId((prev) => (prev === reply.id ? null : reply.id));
                              }}
                            >
                              Report
                            </button>
                          </div>
                          {renderReportDrawer(reply)}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor && (
        <div className="sc-pagination">
          <button
            type="button"
            className="sc-btn"
            disabled={loadingList}
            onClick={() => void fetchApprovedPage(nextCursor, true)}
          >
            {loadingList ? 'Loading…' : 'More comments'}
          </button>
          {loadingList && (
            <button
              type="button"
              className="sc-btn-link"
              onClick={() => {
                listAbortRef.current?.abort();
                setLoadingList(false);
              }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </section>
  );
}
