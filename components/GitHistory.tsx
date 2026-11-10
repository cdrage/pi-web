"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useCodeReview } from "@/hooks/useCodeReview";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { loadCommit, loadHistory, loadReviewDiff } from "@/lib/code-review-client";
import { getRelativeFilePath } from "@/lib/file-paths";
import type { GitCommitResponse, GitFileDiffResponse, GitFileStatus, GitHistoryResponse } from "@/lib/git-types";
import { DiffReview } from "./DiffReview";
import { getFileIcon } from "./FileIcons";
import { ChevronIcon } from "./SidebarIcons";
import { SidebarMenu, type SidebarMenuAnchor } from "./SidebarMenu";
import "./GitHistory.css";

const SHORT_SHA_LENGTH = 8;
const FILE_MENU_MIN_WIDTH = 320;
const FILE_MENU_MAX_WIDTH = 480;

interface Props {
  cwd: string;
  commit?: string;
  filePath?: string;
  refreshKey: number;
  onSelect: (commit?: string, filePath?: string) => void;
  onAddReview?: (loadPrompt: (cwd?: string) => Promise<string>, send?: boolean) => Promise<boolean>;
  onOpenSource?: (filePath: string, line: number) => Promise<void>;
}

export function GitHistory({ cwd, commit, filePath, refreshKey, onSelect, onAddReview, onOpenSource }: Props) {
  const { t, locale } = useI18n();
  const [history, setHistory] = useState<GitHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    setLoading(true);
    setError(null);
    void loadHistory(cwd, 0, undefined, controller.signal).then((next) => {
      if (!controller.signal.aborted) {
        setHistory(next);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setError(t("history.loadError"));
      }
    }).finally(() => {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    });
    return () => { controller.abort(); requestRef.current?.abort(); };
  }, [cwd, refreshKey, revision, t]);

  async function loadMore() {
    if (!history?.head || loading) {
      return;
    }
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const next = await loadHistory(cwd, history.commits.length, history.head, controller.signal);
      if (!controller.signal.aborted) {
        setHistory({ ...next, commits: [...history.commits, ...next.commits] });
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(t("history.loadError"));
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }

  return <section className="git-history" aria-label={t("history.title")}>
    <div className="git-history-toolbar">
      {commit && <button type="button" onClick={() => onSelect()}>{t("history.back")}</button>}
      <span>{t("history.title")}</span>
      <button type="button" onClick={() => setRevision((value) => value + 1)} disabled={loading}>{t("history.refresh")}</button>
    </div>
    {commit ? <CommitReview key={`${cwd}:${commit}`} cwd={cwd} commit={commit} filePath={filePath}
      refreshKey={refreshKey + revision} onSelect={onSelect} onAddReview={onAddReview} onOpenSource={onOpenSource} /> : <div className="git-history-list">
      <p className="git-history-note">{t("history.localNote")}</p>
      {error && <p role="alert">{error}</p>}
      {!history && loading && <p role="status">{t("history.loading")}</p>}
      {!loading && history && !history.isGitRepository && <p>{t("history.noGit")}</p>}
      {!loading && history?.isGitRepository && !history.commits.length && <p>{t("history.empty")}</p>}
      {history?.commits.map((item) => <button type="button" key={item.sha} className="git-history-commit" onClick={() => onSelect(item.sha)}>
        <strong>{item.subject}</strong>
        <span><code>{item.sha.slice(0, SHORT_SHA_LENGTH)}</code> · {item.author} · <time dateTime={item.date}>{new Date(item.date).toLocaleString(locale)}</time></span>
      </button>)}
      {history?.hasMore && <button type="button" onClick={() => void loadMore()} disabled={loading}>{t(loading ? "history.loading" : "history.more")}</button>}
    </div>}
  </section>;
}

function CommitReview({ cwd, commit, filePath, refreshKey, onSelect, onAddReview, onOpenSource }: Props & { commit: string }) {
  const { t, locale } = useI18n();
  const [details, setDetails] = useState<GitCommitResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadCommit(cwd, commit, controller.signal).then((next) => {
      if (!controller.signal.aborted) {
        setDetails(next);
        setError(null);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setError(t("history.loadError"));
      }
    });
    return () => controller.abort();
  }, [cwd, commit, refreshKey, t]);

  const selected = details?.files.find((file) => file.filePath === filePath) ?? details?.files[0];
  if (error && !details) {
    return <p role="alert" className="git-history-note">{error}</p>;
  }
  if (!details) {
    return <p role="status" className="git-history-note">{t("history.loading")}</p>;
  }

  return <>
    {error && <p role="alert" className="git-history-note">{error}</p>}
    <header className="git-history-details">
      <strong>{details.commit.subject}</strong>
      <code>{commit}</code>
      <span>{details.commit.author} · <time dateTime={details.commit.date}>{new Date(details.commit.date).toLocaleString(locale)}</time></span>
      <span>{t(details.parent ? "history.firstParent" : "history.rootCommit")}</span>
    </header>
    {selected && <CommitFiles cwd={cwd} files={details.files} selected={selected} onSelect={(next) => onSelect(commit, next)} />}
    {selected ? <CommitDiff key={selected.filePath} cwd={cwd} commit={commit} filePath={selected.filePath}
      refreshKey={refreshKey} onSelect={onSelect} onAddReview={onAddReview} onOpenSource={onOpenSource} /> : <p className="git-history-note">{t("history.noChanges")}</p>}
  </>;
}

function CommitFiles({ cwd, files, selected, onSelect }: {
  cwd: string;
  files: GitFileStatus[];
  selected: GitFileStatus;
  onSelect: (filePath: string) => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const pathId = useId();
  const [menu, setMenu] = useState<{ anchor: SidebarMenuAnchor; opener: HTMLButtonElement; width: number } | null>(null);
  const selectedPath = getRelativeFilePath(selected.filePath, cwd);
  const label = t("history.files", { count: files.length });

  function openMenu(opener: HTMLButtonElement) {
    const rect = opener.getBoundingClientRect();
    setMenu({
      anchor: { kind: "rect", rect, align: "end" },
      opener,
      width: Math.min(FILE_MENU_MAX_WIDTH, Math.max(FILE_MENU_MIN_WIDTH, rect.width)),
    });
  }

  function statusBadge(file: GitFileStatus) {
    return <span className="git-history-file-status" data-status={file.status} title={t(`files.${file.status}`)}>{file.code}</span>;
  }

  return <div className="git-history-files">
    <span className="git-history-files-label">{label}</span>
    <button type="button" className="git-history-file-picker" aria-label={t("history.changedFile")} aria-describedby={pathId}
      title={selectedPath} aria-haspopup="menu" aria-expanded={menu !== null}
      onClick={(event) => openMenu(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          openMenu(event.currentTarget);
        }
      }}>
      {getFileIcon(selected.filePath)}
      <span className="git-history-file-path" id={pathId}><span>{selectedPath}</span></span>
      {statusBadge(selected)}
      <ChevronIcon size={10} className="git-history-file-chevron" />
    </button>
    <SidebarMenu open={menu !== null} anchor={menu?.anchor ?? null} sheet={isMobile}
      ariaLabel={label} title={label} cancelLabel={t("sidebar.cancel")} returnFocusTo={menu?.opener} width={menu?.width}
      onClose={() => setMenu(null)} filter={{ placeholder: t("sidebar.searchFilesPlaceholder"), emptyLabel: t("sidebar.noMatchingFiles") }}
      items={files.map((file) => ({
        type: "item", id: file.filePath, label: getRelativeFilePath(file.filePath, cwd),
        title: getRelativeFilePath(file.filePath, cwd), checked: file.filePath === selected.filePath,
        mono: true, path: true, badge: statusBadge(file), onSelect: () => onSelect(file.filePath),
      }))} />
  </div>;
}

function CommitDiff({ cwd, commit, filePath, refreshKey, onSelect, onAddReview, onOpenSource }: Props & { commit: string; filePath: string }) {
  const { t } = useI18n();
  const [diff, setDiff] = useState<GitFileDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sourceOpeningRef = useRef(false);
  const patch = diff?.supported ? diff.patch ?? "" : "";
  const review = useCodeReview(cwd, filePath, patch ?? "", refreshKey, commit);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    // Keep the immutable patch mounted so a refresh preserves the comment editor.
    void loadReviewDiff(cwd, filePath, controller.signal, commit).then((next) => {
      if (!controller.signal.aborted) {
        setDiff(next);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setError(t("history.loadError"));
      }
    }).finally(() => {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [cwd, commit, filePath, refreshKey, t]);

  async function openSource(line: number) {
    if (!onOpenSource || sourceOpeningRef.current) {
      return;
    }
    sourceOpeningRef.current = true;
    setError(null);
    try {
      await onOpenSource(filePath, line);
    } catch (error) {
      setError(error instanceof Error ? error.message : t("history.sourceUnavailable"));
    } finally {
      sourceOpeningRef.current = false;
    }
  }

  if (loading) {
    return <p role="status" className="git-history-note">{t("history.loading")}</p>;
  }
  if (error && !patch) {
    return <p role="alert" className="git-history-note">{error}</p>;
  }

  return <div className="git-history-diff file-viewer-content">
    {error && <p role="alert" className="git-history-note">{error}</p>}
    {!patch && <p className="git-history-note">{t("history.unsupported")}</p>}
    <DiffReview patch={patch ?? ""} filePath={filePath} wrapLines review={review} onAddReview={onAddReview}
      onOpenDiff={(next) => onSelect(commit, next)}
      onEditLine={onOpenSource && !diff?.submodule && patch ? (line) => void openSource(line) : undefined} />
  </div>;
}
