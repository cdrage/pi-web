"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { formatReview, type ReviewState, type ReviewTarget } from "@/lib/code-review";
import {
  clearReview,
  deleteComment,
  getReview,
  pruneReview,
  reviewError,
  saveComment,
  subscribeReview,
} from "@/lib/code-review-store";
import { loadReviewPatches, loadReviewStatus } from "@/lib/code-review-client";

const EMPTY_REVIEW: ReviewState = { comments: [], reviewed: {} };
const serverSnapshot = () => EMPTY_REVIEW;

interface ReviewCatalog {
  cwd: string;
  commit?: string;
  root: string;
  filePaths: string[];
}

export function useCodeReview(cwd: string, filePath: string, patch: string, refreshKey = 0, commit?: string) {
  const [catalog, setCatalog] = useState<ReviewCatalog | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [patchError, setPatchError] = useState<string | null>(null);
  const [focusRevision, setFocusRevision] = useState(0);
  const ready = catalog?.cwd === cwd && catalog?.commit === commit;
  const reviewCwd = ready ? catalog.root : cwd;

  const subscribe = useCallback((listener: () => void) => subscribeReview(reviewCwd, listener, commit), [reviewCwd, commit]);
  const readSnapshot = useCallback(() => getReview(reviewCwd, commit), [reviewCwd, commit]);
  const state = useSyncExternalStore(subscribe, readSnapshot, serverSnapshot);
  const pathsKey = JSON.stringify([...new Set([
    ...state.comments.map((comment) => comment.target.filePath),
  ])].sort());

  useEffect(() => {
    const refresh = () => setFocusRevision((revision) => revision + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    if (!cwd) {
      return;
    }

    const controller = new AbortController();

    void loadReviewStatus(cwd, controller.signal, commit).then((status) => {
      if (controller.signal.aborted) {
        return;
      }

      // Worktree drafts share the root. Commit drafts keep the selected history folder.
      setCatalog({
        cwd,
        commit,
        root: commit ? cwd : status.repositoryRoot ?? cwd,
        filePaths: status.isGitRepository ? status.files.map((file) => file.filePath) : [],
      });
      setStatusError(null);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setStatusError(error instanceof Error ? error.message : "Cannot load changed files.");
      }
    });

    return () => controller.abort();
  }, [cwd, refreshKey, focusRevision, commit]);

  useEffect(() => {
    if (!ready) {
      return;
    }

    const controller = new AbortController();
    const paths = JSON.parse(pathsKey) as string[];

    void loadReviewPatches(reviewCwd, paths, controller.signal, commit).then((patches) => {
      if (!controller.signal.aborted) {
        pruneReview(reviewCwd, patches, commit);
        setPatchError(null);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setPatchError(error instanceof Error ? error.message : "Cannot load the review diff.");
      }
    });

    return () => controller.abort();
  }, [ready, reviewCwd, pathsKey, filePath, patch, refreshKey, focusRevision, commit]);

  const save = useCallback((target: ReviewTarget, body: string, id?: string) => {
    if (ready) {
      saveComment(reviewCwd, target, body, id, commit);
    }
  }, [ready, reviewCwd, commit]);

  const remove = useCallback((id: string) => deleteComment(reviewCwd, id, commit), [reviewCwd, commit]);
  const clear = useCallback(() => clearReview(reviewCwd, commit), [reviewCwd, commit]);

  const exportReview = useCallback(async (cwd = reviewCwd) => {
    // Refresh every target before export so changed files leave no old comments.
    const review = getReview(reviewCwd, commit);
    const paths = review.comments.map((comment) => comment.target.filePath);
    const patches = await loadReviewPatches(reviewCwd, paths, undefined, commit);
    return formatReview(pruneReview(reviewCwd, patches, commit), patches, cwd, commit);
  }, [reviewCwd, commit]);

  return {
    cwd: reviewCwd,
    filePaths: ready ? catalog.filePaths : [],
    state,
    ready,
    error: statusError ?? patchError ?? reviewError(reviewCwd, commit),
    saveComment: save,
    deleteComment: remove,
    clearReview: clear,
    exportReview,
  };
}
