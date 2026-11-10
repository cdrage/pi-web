export type GitFileStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflict";

export interface GitFileStatus {
  filePath: string;
  status: GitFileStatusKind;
  code: "M" | "A" | "D" | "R" | "U" | "C";
  indexStatus: string;
  worktreeStatus: string;
}

export interface GitStatusResponse {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  files: GitFileStatus[];
  additions: number;
  deletions: number;
}

export interface GitFileDiffResponse {
  supported: boolean;
  status?: GitFileStatusKind;
  patch?: string;
  submodule?: boolean;
}

export interface GitCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export interface GitHistoryResponse {
  isGitRepository: boolean;
  repositoryRoot: string | null;
  head: string | null;
  commits: GitCommit[];
  hasMore: boolean;
}

export interface GitCommitResponse extends Omit<GitStatusResponse, "additions" | "deletions"> {
  commit: GitCommit;
  parent: string | null;
}
