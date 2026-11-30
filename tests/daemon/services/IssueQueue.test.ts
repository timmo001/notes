import { describe, expect, test } from "bun:test";
import { NodeServices } from "@effect/platform-node";
import { layerHttpClient } from "@timmo001/effect-gh";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Predicate,
  Redacted,
} from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { DaemonConfig } from "../../../src/daemon/schema.js";
import {
  IssueQueue,
  IssueQueueError,
} from "../../../src/daemon/services/IssueQueue.js";

const config = DaemonConfig.make({
  repository: "owner/repo",
  queueLabel: "agent:ready",
  workerId: "desktop",
  workerActor: "worker",
  opencodeDirectory: "/workspace",
  opencodeAgent: "notes-daemon",
  opencodeModels: [{ providerID: "opencode", modelID: "test" }],
  allowedReadPaths: ["/workspace"],
  sessionTimeoutSeconds: 30,
  passTimeoutSeconds: 60,
  commandTimeoutSeconds: 5,
  consecutiveFailureLimit: 3,
  pollIntervalSeconds: 30,
});

const issue = {
  number: 42,
  title: "Captured note",
  body: "",
  state: "OPEN",
  labels: [{ name: "agent:ready" }],
  comments: [
    {
      author: { login: "worker" },
      body: "Saved note",
      createdAt: "2026-10-10T00:00:00Z",
    },
  ],
};

type Issue = Omit<typeof issue, "body"> & { readonly body: string | null };

/** An issue as GraphQL returns it, with its lists as connections. */
const node = (value: Issue) => ({
  ...value,
  labels: { nodes: value.labels },
  comments: { nodes: value.comments },
});

const viewed = (value: Issue) => ({
  body: { data: { repository: { issue: node(value) } } },
});

const listed = (values: ReadonlyArray<Issue>) => ({
  body: {
    data: {
      repository: {
        issues: {
          nodes: values.map(node),
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    },
  },
});

interface Request {
  readonly method: string;
  /** The path without the API root, such as `repos/owner/repo/labels`. */
  readonly path: string;
  // oxlint-disable-next-line typescript/no-explicit-any
  readonly body: any;
}

interface Response {
  readonly status?: number;
  readonly body?: unknown;
}

/** The request is a GraphQL query that reads issues rather than writing. */
const isQuery = (request: Request) => request.path === "graphql";

const describeRequest = (request: Request) =>
  isQuery(request)
    ? String(request.body.query).includes("issues(")
      ? "list"
      : "view"
    : `${request.method} ${request.path}`;

const fixture = Effect.fn("test.issueQueueFixture")(function* (
  respond: (request: Request) => Response | "hang" | "fail",
) {
  const requests: Request[] = [];
  const sent = yield* Deferred.make<void>();

  const client = HttpClient.make((request, url) =>
    Effect.suspend(() => {
      const body = request.body;

      const text = Predicate.isTagged(body, "Uint8Array")
        ? new TextDecoder().decode(body.body)
        : undefined;

      const recorded = {
        method: request.method,
        path: url.pathname.replace(/^\//, ""),
        body: text === undefined ? undefined : JSON.parse(text),
      };

      requests.push(recorded);
      const response = respond(recorded);

      return Deferred.succeed(sent, undefined).pipe(
        Effect.andThen(
          Match.value(response).pipe(
            Match.when("hang", () => Effect.never),
            Match.when("fail", () =>
              Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request }),
                }),
              ),
            ),
            Match.orElse((answer) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify(answer.body ?? {}), {
                    status: answer.status ?? 200,
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );

  const github = layerHttpClient({
    token: Redacted.make("test-token"),
    timeout: `${config.commandTimeoutSeconds} seconds`,
  }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(NodeServices.layer),
  );

  const queue = yield* IssueQueue.pipe(
    Effect.provide(IssueQueue.layer(config).pipe(Layer.provide(github))),
  );

  return {
    queue,
    sent,
    requests: () => requests.map(describeRequest),
    bodies: () => requests.map((request) => request.body),
  };
});

describe("IssueQueue SDK boundary", () => {
  test("retains list fields, bounds, empty bodies and comment authors", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fake = yield* fixture((request) =>
          describeRequest(request) === "list" ? listed([issue]) : viewed(issue),
        );

        const issues = yield* fake.queue.list;
        expect(issues).toEqual([
          {
            number: 42,
            title: "Captured note",
            body: "",
            state: "open",
            labels: ["agent:ready"],
            comments: [{ author: "worker", body: "Saved note" }],
          },
        ]);
        expect(yield* fake.queue.get(42)).toEqual(issues[0]);
        expect(fake.requests()).toEqual(["list", "view"]);
        expect(fake.bodies()[0].variables).toMatchObject({
          owner: "owner",
          name: "repo",
          first: 100,
          labels: ["agent:ready"],
        });
        expect(fake.bodies()[1].variables).toMatchObject({
          owner: "owner",
          name: "repo",
          number: 42,
        });
      }),
    );
  });

  test("accepts empty lists and normalises closed issues with no comments", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fake = yield* fixture((request) =>
          describeRequest(request) === "list"
            ? listed([])
            : viewed({ ...issue, state: "CLOSED", comments: [] }),
        );

        expect(yield* fake.queue.list).toEqual([]);
        expect(yield* fake.queue.get(42)).toMatchObject({
          state: "closed",
          comments: [],
        });
      }),
    );
  });

  test.each(["list", "get"] as const)(
    "%s reports JSON and schema errors under its operation",
    async (operation) => {
      for (const body of [
        "not JSON",
        null,
        { data: null },
        operation === "list"
          ? listed([{ ...issue, body: null }]).body
          : viewed({ ...issue, body: null }).body,
      ]) {
        await Effect.runPromise(
          Effect.gen(function* () {
            const fake = yield* fixture(() => ({ body }));

            const error = yield* (
              operation === "list"
                ? fake.queue.list.pipe(Effect.asVoid)
                : fake.queue.get(42).pipe(Effect.asVoid)
            ).pipe(Effect.flip);

            expect(error).toBeInstanceOf(IssueQueueError);
            expect(error.operation).toBe(operation);
            expect(error.message.length).toBeGreaterThan(0);
            expect(fake.requests()).toHaveLength(1);
          }),
        );
      }
    },
  );

  test.each([false, true])(
    "checks claim ownership and cleans up a competing claim: %s",
    async (competing) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          let label = "";
          const otherLabel = "agent:processing:other:12345678";

          const fake = yield* fixture((request) => {
            if (request.path === "repos/owner/repo/labels")
              label = request.body.name;

            return isQuery(request)
              ? viewed({
                  ...issue,
                  labels: [
                    ...issue.labels,
                    ...(label
                      ? [
                          { name: label },
                          ...(competing ? [{ name: otherLabel }] : []),
                        ]
                      : []),
                  ],
                })
              : {};
          });

          const claimed = yield* fake.queue.claim(42);
          expect(label).toMatch(/^agent:processing:desktop:[a-f0-9]{8}$/);
          expect(claimed).toBe(competing ? null : label);
          expect(fake.requests()).toEqual([
            "view",
            "POST repos/owner/repo/labels",
            "POST repos/owner/repo/issues/42/labels",
            "view",
            ...(competing
              ? [`DELETE repos/owner/repo/labels/${encodeURIComponent(label)}`]
              : []),
          ]);
          expect(fake.bodies()[1]).toEqual({
            name: label,
            color: "D9AF59",
            description: "Claimed by notes daemon worker desktop",
          });
          expect(fake.bodies()[2]).toEqual({ labels: [label] });
          expect(yield* fake.queue.owns(42, label)).toBe(!competing);
          expect(yield* fake.queue.owns(42, otherLabel)).toBe(false);
        }),
      );
    },
  );

  test("does not mutate an issue already claimed by another worker", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fake = yield* fixture(() =>
          viewed({
            ...issue,
            labels: [{ name: "agent:processing:other:12345678" }],
          }),
        );

        expect(yield* fake.queue.claim(42)).toBeNull();
        expect(fake.requests()).toEqual(["view"]);
      }),
    );
  });

  test("passes comment text literally, accepts empty mutation output and closes before removing the label", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fake = yield* fixture(() => ({ status: 204 }));
        const body = "Saved 'note'\n$(no-shell); 世界";
        yield* fake.queue.comment(42, body);
        yield* fake.queue.complete(42);
        yield* fake.queue.release("agent:processing:desktop:12345678");
        expect(fake.requests()).toEqual([
          "POST repos/owner/repo/issues/42/comments",
          "PATCH repos/owner/repo/issues/42",
          "DELETE repos/owner/repo/issues/42/labels/agent%3Aready",
          "DELETE repos/owner/repo/labels/agent%3Aprocessing%3Adesktop%3A12345678",
        ]);
        expect(fake.bodies()[0]).toEqual({ body });
        expect(fake.bodies()[1]).toEqual({ state: "closed" });
      }),
    );
  });

  test.each(["labels", "issues/42/labels"])(
    "does not retry or continue a failed claim at %s",
    async (step) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fake = yield* fixture((request) =>
            isQuery(request)
              ? viewed(issue)
              : request.path === `repos/owner/repo/${step}`
                ? { status: 500, body: { message: "Server error" } }
                : {},
          );

          const error = yield* fake.queue.claim(42).pipe(Effect.flip);
          expect(error).toBeInstanceOf(IssueQueueError);
          expect(error.operation).toBe("claim");
          expect(error.message).toBe("GitHub answered 500: Server error");
          expect(fake.requests()).toEqual(
            step === "labels"
              ? ["view", "POST repos/owner/repo/labels"]
              : [
                  "view",
                  "POST repos/owner/repo/labels",
                  "POST repos/owner/repo/issues/42/labels",
                ],
          );
        }),
      );
    },
  );

  test.each(["PATCH", "DELETE"])(
    "does not retry or continue a failed completion %s",
    async (step) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fake = yield* fixture((request) =>
            request.method === step
              ? { status: 502, body: { message: "Bad gateway" } }
              : {},
          );

          const error = yield* fake.queue.complete(42).pipe(Effect.flip);
          expect(error).toBeInstanceOf(IssueQueueError);
          expect(error.operation).toBe("complete");
          expect(
            fake.requests().map((request) => request.split(" ")[0]),
          ).toEqual(step === "PATCH" ? ["PATCH"] : ["PATCH", "DELETE"]);
        }),
      );
    },
  );

  test.each(["list", "comment", "release"] as const)(
    "maps %s transport failures without retries",
    async (operation) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fake = yield* fixture(() => "fail");

          const error = yield* Match.value(operation).pipe(
            Match.when("list", () => fake.queue.list),
            Match.when("comment", () => fake.queue.comment(42, "saved")),
            Match.when("release", () => fake.queue.release("claim")),
            Match.exhaustive,
            Effect.flip,
          );

          expect(error).toBeInstanceOf(IssueQueueError);
          expect(error.operation).toBe(operation);
          expect(error.message.length).toBeGreaterThan(0);
          expect(fake.requests()).toHaveLength(1);
        }),
      );
    },
  );

  test.each(["get", "comment", "complete"] as const)(
    "%s times out without retrying",
    async (operation) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fake = yield* fixture(() => "hang");

          const fiber = yield* Match.value(operation).pipe(
            Match.when("get", () => fake.queue.get(42)),
            Match.when("comment", () => fake.queue.comment(42, "saved")),
            Match.when("complete", () => fake.queue.complete(42)),
            Match.exhaustive,
            Effect.flip,
            Effect.forkChild,
          );

          yield* Deferred.await(fake.sent);
          yield* TestClock.adjust("5 seconds");
          const error = yield* Fiber.join(fiber);
          expect(error).toBeInstanceOf(IssueQueueError);
          expect(error.operation).toBe(operation);
          expect(error.message).toBe("GitHub didn't answer within 5000ms");
          expect(fake.requests()).toHaveLength(1);
        }).pipe(Effect.provide(TestClock.layer())),
      );
    },
  );

  test("interruption skips subsequent mutations", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const fake = yield* fixture(() => "hang");

        const fiber = yield* fake.queue.complete(42).pipe(Effect.forkChild);
        yield* Deferred.await(fake.sent);
        yield* Fiber.interrupt(fiber);
        expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true);
        expect(fake.requests()).toHaveLength(1);
      }),
    );
  });
});
