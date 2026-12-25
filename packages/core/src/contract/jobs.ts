/**
 * 任务（J-1～J-5，docs/architecture.md 5.1 节）：上传、发布。
 * 任务的状态由主进程推给界面（job.state），日志另外推新增的行（job.log）。
 */
export const JOB_KINDS = ["upload", "publish"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** 界面上的名字：「上传任务正在执行」「开始上传」 */
export const JOB_NAMES: Record<JobKind, string> = { upload: "上传", publish: "发布" };

/** J-1 的阶段条：每种任务依次经过的阶段 */
export const JOB_STAGES: Record<JobKind, readonly string[]> = {
  upload: ["add", "commit", "pull", "push"],
  publish: ["build", "check", "add", "commit", "push"],
};

export type JobStatus = "running" | "success" | "failed" | "conflict" | "cancelled";

/** J-3 的日志级别：命令、标准输出、错误输出、提示、成功、失败 */
/** warn：要留意的提示（没法在文件里改的冲突、强行结束了不中途结束的步骤） */
export type JobLogLevel = "command" | "stdout" | "stderr" | "info" | "warn" | "success" | "error";

export interface JobLogLine {
  /** 这个任务里的第几行，从 1 开始；只留最近 600 行，前面的会被丢掉 */
  seq: number;
  time: number;
  level: JobLogLevel;
  text: string;
}

/** P-5 私有检查：一篇私有文章留在部署仓库里的一个文件 */
export interface PrivateFindingFile {
  /** 相对部署仓库，用 / 分隔 */
  file: string;
  /** 页面文件，还是搜索数据（Book 主题的 *search-data*.json） */
  type: "page" | "search";
  /** 这次构建生成的（晚于构建开始）；否则是以前留下的 */
  fresh: boolean;
}

export interface PrivateFinding {
  title: string;
  /** Hugo 工程里的内容文件（hugo list all 的 path） */
  source: string;
  /** 为什么算私有：自己是草稿；或者在私有目录里（目录页是草稿，Hugo 照样发布它下面没写 draft 的文章） */
  reason: "draft" | "section";
  files: PrivateFindingFile[];
}

export interface PrivateCheckResult {
  /** Hugo 列出的私有文章（草稿）数 */
  total: number;
  /** 还在部署仓库里的；空的就是通过了 */
  findings: PrivateFinding[];
  /** 检查的部署仓库（删旧文件时用） */
  deployRoot: string;
}

/** 私有检查找到的「以前留下的」文件 */
export function staleFiles(check: PrivateCheckResult): string[] {
  return [...new Set(check.findings.flatMap((finding) => finding.files.filter((file) => !file.fresh).map((file) => file.file)))];
}

/** 任务的结果：各种任务只填自己的那几项 */
export interface JobResult {
  /** 上传、发布：这次的提交信息（P-1、P-4） */
  commitMessage?: string;
  /** 上传：git pull 冲突的文件（P-2） */
  conflictFiles?: string[];
  /** P-2：没法在文件里改的冲突（一边改一边删、二进制文件）的说明：文件夹里留的是哪一份、重新上传会怎样 */
  conflictNotes?: string[];
  /** 发布：私有检查（P-5） */
  privateCheck?: PrivateCheckResult;
}

/** 面板里「这次任务用到的路径」（J-1） */
export interface JobPath {
  label: string;
  path: string;
}

/** 推给界面的任务状态（不含日志） */
export interface JobState {
  /** <种类>-<时间>-<随机> */
  id: string;
  kind: JobKind;
  stages: string[];
  /** 已经到达的阶段；还没进入任何阶段时为 null */
  stage: string | null;
  /** 跳过的阶段（比如没有要提交的）：阶段条上不算完成 */
  skipped: string[];
  status: JobStatus;
  startedAt: number;
  updatedAt: number;
  /** 结果消息（成功、失败、冲突、已取消的说明） */
  message: string | null;
  result: JobResult;
  paths: JobPath[];
}

/** jobs.get 的返回：状态加全部日志 */
export interface Job extends JobState {
  logs: JobLogLine[];
}

/** job.log 事件：一个任务新增的几行日志 */
export interface JobLogEvent {
  id: string;
  lines: JobLogLine[];
}

/** P-3 未上传的改动的一项 */
export interface ChangeEntry {
  scope?: "worktree" | "index";
  /** 相对内容仓库所在的 git 仓库根目录，用 / 分隔 */
  path: string;
  /** 改名前的路径 */
  from?: string;
  kind: "added" | "modified" | "deleted" | "renamed" | "conflicted";
}

export interface ChangesView {
  repo: string;
  entries: ChangeEntry[];
  /** 已经提交、还没推送的提交数 */
  ahead: number;
}

export interface UploadReview extends ChangesView {
  branch: string;
  destination: string;
  remote: string;
  token: string;
  problems: string[];
  credentials: string[];
  sensitive: string[];
  pending: { commit: string; paths: string[] }[];
}

export interface UploadApproval {
  token: string;
  access: "private" | "public";
  confirmedWarnings?: boolean;
}

/** 公开目标的私有内容与任何目标的疑似凭据都要明确确认。 */
export function needsUploadConfirmation(view: UploadReview, access?: UploadApproval["access"]) {
  return view.credentials.length > 0 || (access === "public" && view.sensitive.length > 0);
}

export interface BinaryVersion {
  version: string;
  size: number;
  digest: string;
}

/** git.diff 的返回：已跟踪的文件给补丁；新增的给全文 */
export interface FileDiff {
  path: string;
  kind: ChangeEntry["kind"];
  patch?: string;
  /** 新增的文本文件的全文 */
  content?: string;
  /** 二进制文件（图片等），不显示差异 */
  binary?: boolean;
  before?: BinaryVersion;
  after?: BinaryVersion;
  /** 太大，不显示 */
  tooLarge?: boolean;
}
