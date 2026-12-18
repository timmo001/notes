import { Effect, Layer } from "effect";
import { Config, Notes } from "@timmo001/effect-notes";
import { Herdr } from "../services/Herdr.js";

/** Count and identify notes in the focused Herdr pane's project, including handoffs. */
export const activeNoteCount = Effect.fn("activeNoteCount")(function* () {
  const herdr = yield* Herdr;
  const paneId = yield* herdr.focusedPane;

  if (!paneId) return null;

  const focused = (yield* herdr.spaces).flatMap((space) =>
    space.tabs.flatMap((tab) =>
      tab.terminals
        .filter((terminal) => terminal.pane === paneId)
        .map((terminal) => ({ space, terminal })),
    ),
  )[0];

  if (!focused) return null;

  const terminal = yield* herdr.terminal(focused.terminal.terminal);
  const cwd = terminal.foreground?.cwd ?? terminal.cwd;

  if (!cwd) return null;

  const config = yield* Config;

  const entries = yield* Effect.gen(function* () {
    return yield* (yield* Notes).list;
  }).pipe(
    Effect.provide(
      Notes.layer.pipe(
        Layer.provide(Layer.succeed(Config, { ...config, projectDir: cwd })),
      ),
      { local: true },
    ),
  );

  return {
    workspaceId: focused.space.id,
    paneId,
    cwd,
    count: entries.length,
    notePaths: entries.map((entry) => entry.filePath),
  };
});
