import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { activeNoteCount } from "../../src/notes/activeCount.js";
import {
  CommandExecutor,
  Config,
  Notes,
  renderDraft,
} from "@timmo001/effect-notes";
import { herdrFixture } from "../support/herdr.js";
import {
  makeDirectory,
  createTempDirectory,
  removePath,
  runScoped,
  writeTextFile,
} from "../support/platform.js";

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) await removePath(directory);
});

test.each([
  {
    cwd: "/repos/shell",
    foregroundCwd: "/repos/active/src",
    expected: "/repos/active/src",
  },
  { cwd: "/repos/shell", noForeground: true, expected: "/repos/shell" },
])(
  "counts $expected even with the caller's Notes layer loaded",
  async (options) => {
    const server = herdrFixture(options);
    const notesDir = await createTempDirectory("notes-active-count-");
    directories.push(notesDir);

    for (const repo of ["active", "other"]) {
      const directory = join(notesDir, "projects/example", repo);
      await makeDirectory(directory);

      for (const kind of ["note", "handoff"] as const)
        await writeTextFile(
          join(directory, `${kind}.md`),
          renderDraft(
            kind,
            { owner: "example", repo },
            "now",
            kind,
            "Description",
          ),
        );
    }

    const result = await runScoped(
      activeNoteCount().pipe(
        Effect.provide(Layer.mergeAll(Notes.layer, server.layer)),
        Effect.provideService(Config, {
          notesDir,
          projectDir: "/wrong",
          stateDir: join(notesDir, "state"),
        }),
        Effect.provideService(
          CommandExecutor,
          CommandExecutor.of({
            run: (command, args, input) => {
              expect(command).toBe("git");
              expect(input?.cwd).toBe(options.expected);

              if (args[0] === "rev-parse")
                return Effect.succeed("/repos/active");

              if (args.length === 1) return Effect.succeed("origin");

              return Effect.succeed("https://github.com/example/active.git");
            },
            exitCode: () => Effect.die("Unexpected command"),
          }),
        ),
      ),
    );

    expect(result).toMatchObject({
      workspaceId: "spc1",
      paneId: "p1",
      cwd: options.expected,
      count: 2,
    });
    expect(result?.notePaths.toSorted()).toEqual([
      join(notesDir, "projects/example/active/handoff.md"),
      join(notesDir, "projects/example/active/note.md"),
    ]);
    expect(server.calls.map(({ command, args }) => [command, ...args])).toEqual(
      [
        ["herdr-app", "status"],
        ["herdr-app", "ls"],
        ["hc", "get", "t1", "--json"],
      ],
    );
  },
);

test.each([
  { focusedPane: null },
  { focusedPane: "missing" },
  { cwd: "", noForeground: true },
])("returns no count without a focused pane directory: %j", async (options) => {
  const server = herdrFixture(options);

  const result = await runScoped(
    activeNoteCount().pipe(
      Effect.provide(server.layer),
      Effect.provideService(Config, {
        notesDir: "/unused",
        projectDir: "/wrong",
        stateDir: "/unused",
      }),
      Effect.provideService(
        CommandExecutor,
        CommandExecutor.of({
          run: () => Effect.die("Must not resolve the caller's project"),
          exitCode: () => Effect.die("Unexpected command"),
        }),
      ),
    ),
  );

  expect(result).toBeNull();
});
