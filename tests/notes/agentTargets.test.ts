import { afterEach, describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Effect } from "effect";
import {
  detectAgentTargets,
  isCommandAvailable,
  isRegularExecutable,
  noteAgentPrompt,
  openNoteAgent,
  workspaceLabelForDirectory,
} from "../../src/notes/agentTargets.js";
import { CommandExecutor, type NoteEntry } from "@timmo001/effect-notes";
import { herdrFixture, type HerdrCall } from "../support/herdr.js";
import {
  chmodPath,
  createTempDirectory,
  removePath,
  runScoped,
  writeTextFile,
} from "../support/platform.js";

const temporaryDirectories: string[] = [];

const entry: NoteEntry = {
  filename: "work.md",
  filePath: "/vault/projects/example/notes/work.md",
  repoSlug: "example/notes",
  projectDir: "/repos/notes",
  name: "Work",
  description: "Continue work",
  tags: ["handoff"],
  priority: "high",
  mtime: 0,
};

const cursor = {
  command: "cursor",
  executable: "cursor-agent",
  label: "Cursor Agent",
};

const opencode2 = {
  command: "opencode2",
  executable: "/home/aidan/.local/bin/opencode2",
  label: "OpenCode 2",
};

function open(
  fixture: ReturnType<typeof herdrFixture>,
  target: typeof cursor,
  options: Parameters<typeof openNoteAgent>[3] = {},
  note: NoteEntry = entry,
) {
  return runScoped(
    openNoteAgent(note, "# Full body", target, options).pipe(
      Effect.provide(fixture.layer),
      Effect.provideService(CommandExecutor, fixture.executor),
    ),
  );
}

function callName({ command, args }: HerdrCall) {
  return [command, args[0] === "do" ? `do ${args[1]}` : args[0]].join(" ");
}

function commands(fixture: ReturnType<typeof herdrFixture>) {
  return fixture.calls.map(callName);
}

function call(fixture: ReturnType<typeof herdrFixture>, name: string) {
  const found = fixture.calls.find((candidate) => callName(candidate) === name);

  if (!found) throw new Error(`${name} was not run`);

  return found.args;
}

/** The arguments object a `herdr-app do` command received. */
function doArgs(fixture: ReturnType<typeof herdrFixture>, command: string) {
  return JSON.parse(call(fixture, `herdr-app do ${command}`)[2] ?? "null");
}

/** The text `hc send` delivered. */
function sent(fixture: ReturnType<typeof herdrFixture>) {
  return call(fixture, "hc send")[2] ?? "";
}

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0))
    await removePath(directory);
});

describe("agent targets", () => {
  test("keeps the picker order and labels for installed executables", async () => {
    const installed = new Set([
      opencode2.executable,
      "pi",
      "cursor-agent",
      "agy",
    ]);

    const targets = await runScoped(
      detectAgentTargets((executable) =>
        Effect.succeed(installed.has(executable)),
      ),
    );

    expect(targets).toEqual([
      opencode2,
      { command: "pi", executable: "pi", label: "Pi" },
      cursor,
      {
        command: "antigravity-cli",
        executable: "agy",
        label: "Antigravity CLI",
      },
    ]);
  });

  test("finds commands on PATH and skips non-executable files", async () => {
    const directory = await createTempDirectory("notes-agent-target-");
    temporaryDirectories.push(directory);
    await writeTextFile(join(directory, "pi"), "#!/bin/sh\n");
    await chmodPath(join(directory, "pi"), 0o755);
    await writeTextFile(join(directory, "opencode2"), "#!/bin/sh\n");
    await chmodPath(join(directory, "opencode2"), 0o644);
    const path = process.env.PATH;
    process.env.PATH = directory;

    try {
      expect(await runScoped(isCommandAvailable("pi"))).toBe(true);
      expect(await runScoped(isCommandAvailable("claude"))).toBe(false);
      expect(
        await runScoped(isCommandAvailable(join(directory, "opencode2"))),
      ).toBe(false);
      expect(await runScoped(isRegularExecutable(join(directory, "pi")))).toBe(
        true,
      );
    } finally {
      process.env.PATH = path;
    }
  });

  test("rejects an unavailable wrapper before contacting Herdr", async () => {
    const fixture = herdrFixture();
    await rejects(
      open(fixture, opencode2, {
        executableAvailable: () => Effect.succeed(false),
      }),
      /not a regular executable file/,
    );
    expect(fixture.calls).toEqual([]);
  });

  test("uses an optional repository picker name for the space name", async () => {
    const directory = await createTempDirectory("notes-agent-target-");
    temporaryDirectories.push(directory);
    const pickerCache = join(directory, "repo-picker.json");
    await writeTextFile(
      pickerCache,
      JSON.stringify([{ name: "[HA] Frontend", path: "/repos/frontend" }]),
    );
    expect(
      await runScoped(
        workspaceLabelForDirectory("/repos/frontend", pickerCache),
      ),
    ).toBe("[HA] Frontend");
    expect(
      await runScoped(workspaceLabelForDirectory("/repos/notes", pickerCache)),
    ).toBe("notes");
    await writeTextFile(pickerCache, "invalid");
    expect(
      await runScoped(
        workspaceLabelForDirectory("/repos/frontend", pickerCache),
      ),
    ).toBe("frontend");
  });

  test("opens a tab in the matching space, waits, then sends the note", async () => {
    const fixture = herdrFixture({ spaceName: "NOTES", spaceFolder: "/other" });
    const result = await open(fixture, cursor);

    expect(result).toMatchObject({
      workspaceId: "spc1",
      tabId: "tb2",
      paneId: "p2",
      terminal: "t2",
    });
    expect(commands(fixture)).toEqual([
      "herdr-app ls",
      "herdr-app do tab.new",
      "hc wait",
      "hc send",
    ]);
    expect(doArgs(fixture, "tab.new")).toEqual({
      space: "spc1",
      name: cursor.label,
      folder: "/repos/notes",
      argv: [cursor.executable],
    });
    expect(call(fixture, "hc wait")).toEqual([
      "wait",
      "t2",
      "--timeout",
      "30",
      "--json",
    ]);
    expect(call(fixture, "hc send").slice(0, 2)).toEqual(["send", "t2"]);
    expect(sent(fixture)).toContain("# Full body");
    expect(sent(fixture)).toContain(entry.filePath);
  });

  test("matches a space by folder when its name differs", async () => {
    const fixture = herdrFixture({ spaceName: "Renamed" });
    await open(fixture, cursor);
    expect(commands(fixture)).toContain("herdr-app do tab.new");
  });

  test("creates a named space for a plan agent", async () => {
    const fixture = herdrFixture({ noSpaces: true });
    await open(fixture, cursor, { mode: "plan" });
    expect(doArgs(fixture, "space.new")).toEqual({
      name: "notes",
      folder: "/repos/notes",
      tab: cursor.label,
      argv: [cursor.executable],
    });
    expect(sent(fixture)).toContain("implementation-ready plan");
  });

  test("does not reuse another machine's space", async () => {
    const fixture = herdrFixture({ remoteSpace: true });
    await open(fixture, cursor);
    expect(commands(fixture)).toContain("herdr-app do space.new");
  });

  test("finds the tab from the window when the reply only names the terminal", async () => {
    const fixture = herdrFixture({ openedIds: "terminal" });
    const result = await open(fixture, cursor);

    expect(result).toMatchObject({ workspaceId: "spc1", tabId: "tb2" });
    expect(commands(fixture).slice(0, 3)).toEqual([
      "herdr-app ls",
      "herdr-app do tab.new",
      "herdr-app ls",
    ]);
  });

  test("launches the OpenCode 2 wrapper and checks its runtime before sending", async () => {
    const fixture = herdrFixture();
    await open(fixture, opencode2, {
      mode: "plan",
      executableAvailable: () => Effect.succeed(true),
    });
    expect(doArgs(fixture, "tab.new")).toMatchObject({
      argv: [opencode2.executable],
    });
    expect(commands(fixture).slice(-3)).toEqual([
      "hc wait",
      "hc get",
      "hc send",
    ]);
    expect(sent(fixture)).toContain("without making implementation changes");
  });

  test("does not send when the foreground argv is another runtime", async () => {
    const fixture = herdrFixture({ runtime: ["/opt/other/opencode.exe"] });

    await rejects(
      open(fixture, opencode2, {
        executableAvailable: () => Effect.succeed(true),
      }),
      /expected runtime/,
    );
    expect(commands(fixture)).not.toContain("hc send");
  });

  test("uses home when no source checkout is known", async () => {
    const fixture = herdrFixture({
      spaceName: basename(homedir()),
      spaceFolder: homedir(),
    });

    await open(fixture, cursor, {}, { ...entry, projectDir: undefined });
    expect(doArgs(fixture, "tab.new")).toMatchObject({ folder: homedir() });
  });

  test.each([
    { reason: "timeout", status: null },
    { reason: "status", status: "blocked" },
    { reason: "exit", status: null },
  ])("does not send when the agent is not ready: %j", async (wait) => {
    const fixture = herdrFixture({ wait });
    await rejects(open(fixture, cursor), /did not become ready/);
    expect(commands(fixture)).not.toContain("hc send");
  });

  test("surfaces Herdr failures without sending", async () => {
    const fixture = herdrFixture({ failCommand: "hc wait" });
    await rejects(open(fixture, cursor), /Fixture failure/);
    expect(commands(fixture)).not.toContain("hc send");
  });

  test("includes metadata, content and plan instructions in prompts", () => {
    const prompt = noteAgentPrompt(entry, "body");
    expect(prompt).toContain("Name: Work");
    expect(prompt).toContain("Description: Continue work");
    expect(prompt).toContain("Tags: handoff");
    expect(prompt).toContain("body");
    const plan = noteAgentPrompt(entry, "body", "plan");
    expect(plan).toContain("implementation-ready plan");
    expect(plan).toContain("load each relevant skill");
  });
});
