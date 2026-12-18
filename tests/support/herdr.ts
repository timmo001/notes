import { Effect, Layer } from "effect";
import { CommandError, CommandExecutor } from "@timmo001/effect-notes";
import { Herdr } from "../../src/services/Herdr.js";

/** A `herdr-app`, `hc` or `mise` call the fake executor received. */
export interface HerdrCall {
  readonly command: string;
  readonly args: readonly string[];
}

const tab = (id: string, terminal: string, pane: string) => ({
  id,
  name: null,
  active: true,
  terminals: [{ terminal, pane, status: "idle", app: null, name: null }],
});

/** Scripted `herdr-app` and `hc` replies behind the real {@link Herdr} layer. */
export function herdrFixture(
  options: {
    readonly spaceName?: string;
    readonly spaceFolder?: string;
    readonly remoteSpace?: boolean;
    readonly noSpaces?: boolean;
    readonly openedIds?: "full" | "terminal";
    readonly focusedPane?: string | null;
    readonly cwd?: string;
    readonly foregroundCwd?: string;
    readonly noForeground?: boolean;
    readonly runtime?: readonly string[];
    readonly wait?: {
      readonly reason: string;
      readonly status: string | null;
    };
    readonly failCommand?: string;
  } = {},
) {
  const calls: HerdrCall[] = [];
  const cwd = options.cwd ?? "/repos/notes";

  const opened = (tabId: string) =>
    options.openedIds === "terminal"
      ? { pane: "p2", terminal: "t2" }
      : { space: "spc1", tab: tabId, pane: "p2", terminal: "t2" };

  const spaces = () =>
    options.noSpaces
      ? []
      : [
          {
            id: "spc1",
            name: options.spaceName ?? "notes",
            folder: options.spaceFolder ?? "/repos/notes",
            machine: options.remoteSpace ? "laptop" : null,
            active: true,
            tabs: [
              tab("tb1", "t1", "p1"),
              ...(calls.some(({ args }) => args[0] === "do")
                ? [tab("tb2", "t2", "p2")]
                : []),
            ],
          },
        ];

  const foreground = () => {
    if (options.noForeground) return null;

    if (options.foregroundCwd)
      return { argv: ["zsh"], cwd: options.foregroundCwd, name: "zsh", pid: 1 };

    return {
      argv: options.runtime ?? [
        "/opt/opencode2/node_modules/.bin/../.mise/cli/bin/opencode.exe",
      ],
      cwd,
      name: "opencode.exe",
      pid: 123,
    };
  };

  function reply(name: string, args: readonly string[]): string {
    switch (name) {
      case "mise which":
        return "/opt/opencode2/node_modules/.bin/opencode2\n";
      case "herdr-app ls":
        return JSON.stringify({ spaces: spaces(), recent: [] });
      case "herdr-app status":
        return JSON.stringify({
          space: "spc1",
          tab: "tb1",
          focused_pane:
            options.focusedPane === undefined ? "p1" : options.focusedPane,
        });
      case "herdr-app do space.new":
        return JSON.stringify(opened("tb3"));
      case "herdr-app do tab.new":
        return JSON.stringify(opened("tb2"));
      case "hc get":
        return JSON.stringify({
          address: args[1],
          cwd,
          state: "live",
          foreground: foreground(),
        });
      case "hc wait":
        return JSON.stringify({
          children: [],
          ended: options.wait?.reason !== "timeout",
          exit_code: null,
          reason: options.wait?.reason ?? "status",
          signal: null,
          status: options.wait ? options.wait.status : "idle",
          terminal: args[1],
          turn: 1,
        });
      case "hc send":
        return JSON.stringify({ started: true, status: "idle", turn: 1 });
      default:
        throw new Error(`Unexpected Herdr command: ${name}`);
    }
  }

  const executor = CommandExecutor.of({
    run: (command, args) =>
      Effect.suspend(() => {
        calls.push({ command, args });

        if (
          options.failCommand &&
          [command, ...args].join(" ").startsWith(options.failCommand)
        )
          return Effect.fail(
            new CommandError({
              command,
              exitCode: 1,
              stderr: "Fixture failure",
            }),
          );

        return Effect.succeed(
          reply(
            `${command} ${args[0] === "do" ? `do ${args[1]}` : args[0]}`,
            args,
          ),
        );
      }),
    exitCode: () => Effect.die("Unexpected subprocess"),
  });

  return {
    calls,
    executor,
    layer: Herdr.layer.pipe(
      Layer.provide(Layer.succeed(CommandExecutor, executor)),
    ),
  };
}
