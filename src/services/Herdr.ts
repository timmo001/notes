import { Context, Effect, Layer, Schema } from "effect";
import { CommandExecutor } from "@timmo001/effect-notes";

/** A failed or unreadable `herdr-app` or `hc` call. */
export class HerdrError extends Schema.TaggedError<HerdrError>()("HerdrError", {
  message: Schema.String,
}) {}

const LsTerminal = Schema.Struct({
  terminal: Schema.String,
  pane: Schema.String,
});

const LsTab = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  terminals: Schema.Array(LsTerminal),
});

const LsSpace = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  folder: Schema.NullOr(Schema.String),
  machine: Schema.optional(Schema.NullOr(Schema.String)),
  tabs: Schema.Array(LsTab),
});

const LsResult = Schema.Struct({ spaces: Schema.Array(LsSpace) });

const StatusResult = Schema.Struct({
  focused_pane: Schema.optional(Schema.NullOr(Schema.String)),
});

const TerminalResult = Schema.Struct({
  address: Schema.String,
  cwd: Schema.String,
  foreground: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ argv: Schema.Array(Schema.String), cwd: Schema.String }),
    ),
  ),
});

const OpenedResult = Schema.Struct({
  space: Schema.optional(Schema.String),
  tab: Schema.optional(Schema.String),
  pane: Schema.String,
  terminal: Schema.String,
});

const WaitResult = Schema.Struct({
  ended: Schema.Boolean,
  reason: Schema.String,
  status: Schema.optional(Schema.NullOr(Schema.String)),
});

/** A space in the open Herdr window, from `herdr-app ls`. */
export type HerdrSpace = typeof LsSpace.Type;

/** A terminal as `hc get` shows it. */
export type HerdrTerminal = typeof TerminalResult.Type;

/** The IDs `herdr-app do space.new` or `tab.new` printed. */
export type HerdrOpened = typeof OpenedResult.Type;

/** How `hc wait` ended. */
export type HerdrWait = typeof WaitResult.Type;

/** An agent to start in a new tab, and where. */
export interface HerdrLaunch {
  /** Tab name. */
  readonly tab: string;
  /** Folder the terminal starts in. */
  readonly folder: string;
  /** Program and arguments to run. */
  readonly argv: readonly string[];
}

/** The arguments `herdr-app do space.new` and `tab.new` take. */
interface OpenArgs {
  readonly space?: string;
  readonly name: string;
  readonly folder: string;
  readonly tab?: string;
  readonly argv: readonly string[];
}

/** Service interface for the Herdr window (`herdr-app`) and its terminals (`hc`). */
export interface HerdrService {
  /** List the open window's spaces, tabs and terminals. */
  readonly spaces: Effect.Effect<readonly HerdrSpace[], HerdrError>;
  /** The pane the window has focused, if any. */
  readonly focusedPane: Effect.Effect<string | null, HerdrError>;
  /** Read one terminal. */
  readonly terminal: (
    address: string,
  ) => Effect.Effect<HerdrTerminal, HerdrError>;
  /** Make and show a space whose first tab runs a program. */
  readonly newSpace: (
    name: string,
    launch: HerdrLaunch,
  ) => Effect.Effect<HerdrOpened, HerdrError>;
  /** Make and show a tab in a space that runs a program. */
  readonly newTab: (
    space: string,
    launch: HerdrLaunch,
  ) => Effect.Effect<HerdrOpened, HerdrError>;
  /** Wait until a terminal stops working, or the timeout passes. */
  readonly wait: (
    address: string,
    timeoutSeconds: number,
  ) => Effect.Effect<HerdrWait, HerdrError>;
  /** Paste text into a terminal and press Enter. */
  readonly send: (
    address: string,
    text: string,
  ) => Effect.Effect<void, HerdrError>;
}

/** Effect service for Herdr, through the `herdr-app` and `hc` CLIs. */
export class Herdr extends Context.Service<Herdr, HerdrService>()("Herdr") {
  /** Herdr backed by the local `herdr-app` and `hc` commands. */
  static readonly layer = Layer.effect(
    Herdr,
    Effect.gen(function* () {
      const executor = yield* CommandExecutor;

      const run = (command: string, args: readonly string[]) =>
        executor.run(command, args).pipe(
          Effect.mapError(
            (error) =>
              new HerdrError({
                message: `${error.command} failed: ${error.stderr || `exit ${error.exitCode}`}`,
              }),
          ),
        );

      const json =
        <A, I>(schema: Schema.Codec<A, I>) =>
        (command: string, args: readonly string[]) =>
          run(command, args).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.fromJsonString(schema)),
            ),
            Effect.mapError((error) =>
              error instanceof HerdrError
                ? error
                : new HerdrError({
                    message: `Unexpected ${command} ${args[0]} output: ${error.message}`,
                  }),
            ),
          );

      const open = (command: string, args: OpenArgs) =>
        json(OpenedResult)("herdr-app", ["do", command, JSON.stringify(args)]);

      return Herdr.of({
        spaces: json(LsResult)("herdr-app", ["ls"]).pipe(
          Effect.map(({ spaces }) => spaces),
        ),
        focusedPane: json(StatusResult)("herdr-app", ["status"]).pipe(
          Effect.map(({ focused_pane }) => focused_pane ?? null),
        ),
        terminal: (address) =>
          json(TerminalResult)("hc", ["get", address, "--json"]),
        newSpace: (name, launch) =>
          open("space.new", {
            name,
            folder: launch.folder,
            tab: launch.tab,
            argv: launch.argv,
          }),
        newTab: (space, launch) =>
          open("tab.new", {
            space,
            name: launch.tab,
            folder: launch.folder,
            argv: launch.argv,
          }),
        wait: (address, timeoutSeconds) =>
          json(WaitResult)("hc", [
            "wait",
            address,
            "--timeout",
            String(timeoutSeconds),
            "--json",
          ]),
        send: (address, text) =>
          run("hc", ["send", address, text, "--json"]).pipe(Effect.asVoid),
      });
    }),
  );
}
