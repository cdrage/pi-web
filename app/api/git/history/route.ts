import fs from "fs";
import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { getCommitFileDiff, getGitCommit, getGitHistory, isCommitSha } from "@/lib/git-history";
import { hasParentDirectorySegment } from "@/lib/path-security";

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const cwd = params.get("cwd") ?? "";
  const sha = params.get("commit");
  const head = params.get("head");
  const offsetValue = params.get("offset") ?? "0";
  const offset = Number(offsetValue);
  const filePath = params.get("path");
  if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd)) || hasParentDirectorySegment(cwd)) {
    return NextResponse.json({ error: "cwd must be an absolute path without parent segments" }, { status: HTTP_BAD_REQUEST });
  }
  if ((sha !== null && !isCommitSha(sha)) || (head !== null && !isCommitSha(head))
    || !/^\d+$/.test(offsetValue) || !Number.isSafeInteger(offset)
    || (filePath !== null && (!sha || (!filePath.startsWith("/") && !isWindowsAbsolutePath(filePath)) || hasParentDirectorySegment(filePath)))) {
    return NextResponse.json({ error: "Invalid history request." }, { status: HTTP_BAD_REQUEST });
  }

  try {
    const roots = await getAllowedFileRoots();
    if (!isFilePathAllowed(cwd, roots) || !isExistingFilePathAllowed(cwd, roots)) {
      return NextResponse.json({ error: "Access denied" }, { status: HTTP_FORBIDDEN });
    }
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return NextResponse.json({ error: "Directory not found" }, { status: HTTP_NOT_FOUND });
    }

    // Historical patches read Git objects only. The service confines paths to cwd.
    if (sha && filePath !== null) {
      return NextResponse.json(await getCommitFileDiff(cwd, filePath, sha));
    }
    if (sha) {
      return NextResponse.json(await getGitCommit(cwd, sha));
    }
    return NextResponse.json(await getGitHistory(cwd, offset, head ?? undefined));
  } catch {
    return NextResponse.json({ error: "Cannot read Git history. The commit or repository is unavailable." }, { status: HTTP_SERVER_ERROR });
  }
}
