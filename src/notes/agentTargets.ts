import { homedir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { Effect, FileSystem, Option, Schema } from "effect";
import { CommandExecutor, type NoteEntry } from "@timmo001/effect-notes";
import { Herdr } from "../services/Herdr.js";

export interface AgentTarget {
  readonly command: string;
  readonly executable: string;
  readonly label: string;
}

export type AgentOpenMode = "default" | "plan";

export type ExecutableCheck = (
  path: string,
) => Effect.Effect<boolean, never, FileSystem.FileSystem>;

export interface OpenAgentOptions {
  readonly mode?: AgentOpenMode;
  readonly executableAvailable?: ExecutableCheck;
}

export interface OpenAgentResult {
  readonly note: string;
  readonly agent: AgentTarget;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly terminal: string;
}

class AgentOpenError extends Schema.TaggedError<AgentOpenError>()(
  "AgentOpenError",
  { message: Schema.String },
) {}

const OPENCODE2 = "/home/aidan/.local/bin/opencode2";

const RepositoryPicker = Schema.Array(
  Schema.Struct({ name: Schema.String, path: Schema.String }),
);

const TARGETS: readonly AgentTarget[] = [
  { command: "opencode2", executable: OPENCODE2, label: "OpenCode 2" },
  { command: "pi", executable: "pi", label: "Pi" },
  { command: "cursor", executable: "cursor-agent", label: "Cursor Agent" },
  { command: "claude", executable: "claude", label: "Claude Code" },
  { command: "codex", executable: "codex", label: "Codex" },
  { command: "copilot", executable: "copilot", label: "GitHub Copilot" },
  { command: "omp", executable: "omp", label: "OMP" },
  { command: "devin", executable: "devin", label: "Devin" },
  { command: "droid", executable: "droid", label: "Droid" },
  { command: "kimi", executable: "kimi", label: "Kimi" },
  { command: "kilo", executable: "kilo", label: "Kilo" },
  { command: "hermes", executable: "hermes", label: "Hermes" },
  { command: "qodercli", executable: "qodercli", label: "Qoder CLI" },
  { command: "qwen", executable: "qwen", label: "Qwen" },
  { command: "mastracode", executable: "mastracode", label: "Mastra Code" },
  { command: "antigravity-cli", executable: "agy", label: "Antigravity CLI" },
  { command: "grok", executable: "grok", label: "Grok" },
];

/** Resolve the agents whose executable is installed, in the timmo.git picker order. */
export const detectAgentTargets = Effect.fn("detectAgentTargets")(function* (
  executableAvailable: ExecutableCheck = isCommandAvailable,
) {
  const available = yield* Effect.forEach(
    TARGETS,
    (target) => executableAvailable(target.executable),
    { concurrency: "unbounded" },
  );

  return TARGETS.filter((_, index) => available[index]);
});

/** Open a note in a ready agent running in a new, shown Herdr tab. */
export const openNoteAgent = Effect.fn("openNoteAgent")(function* (
  entry: NoteEntry,
  content: string,
  target: AgentTarget,
  options: OpenAgentOptions = {},
) {
  const mode = options.mode ?? "default";

  const executableAvailable =
    options.executableAvailable ?? isRegularExecutable;

  if (
    target.command === "opencode2" &&
    !(yield* executableAvailable(target.executable))
  ) {
    return yield* new AgentOpenError({
      message: `${target.executable} is not a regular executable file`,
    });
  }

  const expectedOpenCode2 =
    target.command === "opencode2"
      ? (yield* (yield* CommandExecutor).run("mise", [
          "which",
          "opencode2",
        ])).trim()
      : null;

  const cwd = entry.projectDir ?? homedir();
  const spaceName = yield* workspaceLabelForDirectory(cwd);
  const herdr = yield* Herdr;
  const localSpaces = (yield* herdr.spaces).filter((space) => !space.machine);

  const existing =
    localSpaces.find(
      (space) => space.name?.toLowerCase() === spaceName.toLowerCase(),
    ) ?? localSpaces.find((space) => space.folder === cwd);

  const launch = { tab: target.label, folder: cwd, argv: [target.executable] };

  const opened = existing
    ? yield* herdr.newTab(existing.id, launch)
    : yield* herdr.newSpace(spaceName, launch);

  const location =
    opened.space && opened.tab
      ? { workspaceId: opened.space, tabId: opened.tab }
      : yield* locateTerminal(opened.terminal);

  const ready = yield* herdr.wait(opened.terminal, 30);

  if (
    !ready.ended ||
    ready.reason !== "status" ||
    (ready.status !== "idle" && ready.status !== "done")
  ) {
    return yield* new AgentOpenError({
      message: `${target.label} did not become ready (${ready.status ?? ready.reason})`,
    });
  }

  if (expectedOpenCode2) {
    const terminal = yield* herdr.terminal(opened.terminal);

    if (!startedFrom(terminal.foreground?.argv ?? [], expectedOpenCode2)) {
      return yield* new AgentOpenError({
        message: "OpenCode 2 did not start through the expected runtime",
      });
    }
  }

  yield* herdr.send(opened.terminal, noteAgentPrompt(entry, content, mode));

  return {
    note: entry.filePath,
    agent: target,
    ...location,
    paneId: opened.pane,
    terminal: opened.terminal,
  } satisfies OpenAgentResult;
});

const locateTerminal = Effect.fn("locateTerminal")(function* (
  terminal: string,
) {
  for (const space of yield* (yield* Herdr).spaces)
    for (const tab of space.tabs)
      if (tab.terminals.some((candidate) => candidate.terminal === terminal))
        return { workspaceId: space.id, tabId: tab.id };

  return yield* new AgentOpenError({
    message: `Herdr did not show where ${terminal} opened`,
  });
});

/** Whether a foreground argv runs from the same install as the runtime's bin shim. */
function startedFrom(argv: readonly string[], runtime: string): boolean {
  const root = resolve(dirname(runtime), "..");

  return argv.some(
    (arg) =>
      arg === runtime ||
      (isAbsolute(arg) && resolve(arg).startsWith(`${root}/`)),
  );
}

export function workspaceLabelForDirectory(
  directory: string,
  pickerCache = join(
    process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    "dot",
    "repo-picker.json",
  ),
) {
  const fallback = basename(directory);

  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(pickerCache);
    const value = yield* Effect.try(() => JSON.parse(text));

    const repositories =
      yield* Schema.decodeUnknownEffect(RepositoryPicker)(value);

    return (
      repositories.find((repository) => repository.path === directory)?.name ??
      fallback
    );
  }).pipe(Effect.orElseSucceed(() => fallback));
}

/** Check that a path resolves to a regular file the current user can execute. */
export const isRegularExecutable: ExecutableCheck = Effect.fn(
  "isRegularExecutable",
)(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);

    if (info.type !== "File") return false;

    const uid = process.getuid?.();
    const uidMatches = Option.exists(info.uid, (owner) => owner === uid);

    const groups = new Set([
      process.getgid?.(),
      ...(process.getgroups?.() ?? []),
    ]);

    const gidMatches = Option.exists(info.gid, (group) => groups.has(group));

    if (uid === 0) return (info.mode & 0o111) !== 0;

    return (
      (info.mode & (uidMatches ? 0o100 : gidMatches ? 0o010 : 0o001)) !== 0
    );
  },
  Effect.orElseSucceed(() => false),
);

/** Check that a command, looked up on PATH unless it is a path, is a regular executable file. */
export const isCommandAvailable: ExecutableCheck = Effect.fn(
  "isCommandAvailable",
)(function* (command: string) {
  if (command.includes("/")) return yield* isRegularExecutable(command);

  for (const directory of (process.env.PATH ?? "").split(delimiter))
    if (directory && (yield* isRegularExecutable(join(directory, command))))
      return true;

  return false;
});

export function noteAgentPrompt(
  entry: NoteEntry,
  content: string,
  mode: AgentOpenMode = "default",
): string {
  return [
    ...(mode === "plan"
      ? [
          "Create an implementation-ready plan for the loaded note below. Inspect the relevant implementation and tests before planning, resolve repository facts with read-only tools, and include concrete locations, change mechanics, verification, and a Files tree.",
          "Present the plan directly without making implementation changes.",
          "Inspect the note for explicit skill names or clearly required workflows, and load each relevant skill before planning.",
          "",
        ]
      : []),
    `Use the repository note ${entry.filename} included below as full context for this session.`,
    `The note file path is ${entry.filePath}.`,
    entry.repoSlug ? `Repository: ${entry.repoSlug}` : "",
    entry.name ? `Name: ${entry.name}` : "",
    entry.description ? `Description: ${entry.description}` : "",
    entry.tags.length ? `Tags: ${entry.tags.join(", ")}` : "",
    "",
    `----- BEGIN LOADED NOTE: ${entry.filename} -----`,
    content || "(empty note)",
    `----- END LOADED NOTE: ${entry.filename} -----`,
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}
