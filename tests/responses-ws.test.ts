import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ModelRuntime, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { WebSocket, WebSocketServer } from "ws";
import extension from "../index.ts";

const api = "oai-responses-ws";
const prompt = { messages: [{ role: "user" as const, content: "hello", timestamp: 1 }] };
const reply = { type: "output_text", text: "你好!", annotations: [] };
const item = { type: "message", role: "assistant", id: "msg_1", content: [reply] };
const completed = {
  type: "response.completed",
  response: {
    id: "resp_1", status: "completed", output: [item],
    usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 2 } },
  },
};
const events = [
  { type: "response.created", response: { id: "resp_1" } },
  { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
  { type: "response.output_text.delta", output_index: 0, delta: reply.text },
  { type: "response.output_item.done", output_index: 0, item },
  completed,
];

async function fixture(t: TestContext, respond = (socket: WebSocket) => {
  for (const event of events) socket.send(JSON.stringify(event));
}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-responses-test-"));
  const posts: any[] = [];
  const upgrades: IncomingMessage[] = [];
  const attempts: IncomingMessage[] = [];
  const frames: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    posts.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""));
  });
  const ws = new WebSocketServer({
    server,
    verifyClient({ req }, done) {
      attempts.push(req);
      const status = Number(req.headers["x-reject-upgrade"]);
      done(!status, status);
    },
  });
  ws.on("connection", (socket, req) => {
    upgrades.push(req);
    socket.on("message", (frame) => {
      frames.push(JSON.parse(frame.toString()));
      respond(socket);
    });
  });
  let shutdown: (() => void) | undefined;
  t.after(() => {
    shutdown?.();
    for (const socket of ws.clients) socket.terminate();
    ws.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers: {
    gateway: {
      api, apiKey: "test-token", baseUrl: `http://127.0.0.1:${address.port}/proxy/v1/?tenant=test`,
      headers: { "X-Gateway": "test" },
      models: [
        { id: "chat", reasoning: true, headers: { "X-Model": "test" } },
        { id: "standard", api: "openai-responses" },
      ],
    },
  } }));
  await extension({
    on(name: string, handler: () => void) { if (name === "session_shutdown") shutdown = handler; },
    registerCommand() {},
  } as unknown as ExtensionAPI);
  const runtime = await ModelRuntime.create({ modelsPath, authPath: join(dir, "auth.json"), refreshOnCreate: false });
  const model = runtime.getModel("gateway", "chat");
  assert.ok(model, runtime.getError());
  return { runtime, model, posts, attempts, upgrades, frames, ws };
}

test("a custom models.json provider uses response.create by default and retains Pi hooks and usage", async t => {
  const { model, runtime, frames, upgrades, posts } = await fixture(t);
  const observed: unknown[] = [];
  const statuses: number[] = [];
  const stream = runtime.streamSimple(model, prompt, {
    reasoning: "medium",
    onPayload: body => ({ ...body as object, temperature: 0.4, stream: false, background: true }),
    onResponse: response => { statuses.push(response.status); },
    onProviderStreamEvent: event => { observed.push(event); },
  });
  const types = [];
  for await (const event of stream) types.push(event.type);
  const result = await stream.result();
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(posts.length, 0);
  assert.equal(upgrades.length, 1);
  assert.equal(upgrades[0].url, "/proxy/v1/responses?tenant=test");
  assert.equal(upgrades[0].headers.authorization, "Bearer test-token");
  assert.equal(upgrades[0].headers["x-gateway"], "test");
  assert.equal(upgrades[0].headers["x-model"], "test");
  assert.equal(frames.length, 1);
  assert.equal(frames[0].type, "response.create");
  assert.equal(frames[0].model, "chat");
  assert.equal(frames[0].temperature, 0.4);
  assert.equal(frames[0].reasoning.effort, "medium");
  assert.equal(frames[0].stream, undefined);
  assert.equal(frames[0].background, undefined);
  assert.deepEqual(statuses, [101]);
  assert.deepEqual(observed, events);
  assert.deepEqual(types, ["start", "text_start", "text_delta", "text_end", "done"]);
  assert.equal(result.api, api);
  assert.equal(result.provider, "gateway");
  assert.equal(result.responseId, "resp_1");
  assert.equal(result.usage.input, 3);
  assert.equal(result.usage.cacheRead, 2);
  assert.equal(result.usage.output, 3);
  assert.equal(result.content[0].type === "text" && result.content[0].text, reply.text);
});

test("sse and ordinary openai-responses go directly to HTTP", async t => {
  const { model, runtime, posts, upgrades } = await fixture(t);
  const standard = runtime.getModel("gateway", "standard")!;
  const result = await runtime.completeSimple(model, prompt, { transport: "sse" });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(result.api, api);
  assert.equal((await runtime.complete(standard, prompt, { transport: "auto" })).stopReason, "stop");
  assert.deepEqual(posts.map(p => [p.model, p.stream, p.type]), [["chat", true, undefined], ["standard", true, undefined]]);
  assert.equal(upgrades.length, 0);
});

test("all non-SSE modes use WebSocket; sequential session requests reuse only a matching connection", async t => {
  const { model, runtime, posts, upgrades, frames } = await fixture(t);
  for (const transport of ["auto", "websocket", "websocket-cached"] as const) {
    const result = await runtime.complete(model, prompt, { transport, sessionId: "session" });
    assert.equal(result.stopReason, "stop", result.errorMessage);
  }
  assert.equal(upgrades.length, 1);
  assert.equal(frames.length, 3);
  await runtime.complete(model, prompt, { sessionId: "session", headers: { authorization: "Bearer rotated" } });
  assert.equal(upgrades.length, 2);
  assert.equal(upgrades[1].headers.authorization, "Bearer rotated");
  assert.equal(posts.length, 0);
});

test("a 401 handshake reports its HTTP status and never falls back to POST", async t => {
  const { runtime, model, posts, frames } = await fixture(t);
  const statuses: number[] = [];
  const result = await runtime.completeSimple(model, prompt, {
    transport: "auto",
    headers: { "x-reject-upgrade": "401" },
    onResponse: response => { statuses.push(response.status); },
  });
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage!, /WebSocket upgrade rejected.*401/);
  assert.deepEqual(statuses, [401]);
  assert.equal(posts.length, 0);
  assert.equal(frames.length, 0);
});

const followUp = { role: "user" as const, content: "next", timestamp: 3 };

for (const transport of ["websocket", "websocket-cached", "auto", undefined] as const) {
  test(`${transport ?? "default"}: three turns use the correct full or incremental history`, async t => {
    let turn = 0;
    const { runtime, model, frames, upgrades } = await fixture(t, socket => {
      const id = "resp_" + ++turn;
      for (const event of events) {
        socket.send(JSON.stringify(event.response ? { ...event, response: { ...event.response, id } } : event));
      }
    });
    const options = { sessionId: "chat", transport };
    const first = await runtime.completeSimple(model, prompt, options);
    const history = [...prompt.messages, first, followUp];
    const second = await runtime.completeSimple(model, { messages: history }, { ...options, maxTokens: 256 });
    const third = await runtime.completeSimple(model, { messages: [...history, second, followUp] }, options);
    assert.equal(third.stopReason, "stop", third.errorMessage);
    assert.equal(upgrades.length, 1);
    const cached = transport !== "websocket";
    assert.deepEqual(frames.map(f => f.previous_response_id), cached ? [undefined, "resp_1", "resp_2"] : [undefined, undefined, undefined]);
    assert.deepEqual(frames.map(f => f.input.length), cached ? [1, 1, 1] : [1, 3, 5]);
    assert.equal(frames[1].input.at(-1).content[0].text, "next");
    assert.equal(frames[1].max_output_tokens, 256);
    assert.equal(frames[1].store, false);
  });
}

test("changed request options, edited history and explicit replay controls prevent stale continuations", async t => {
  const { runtime, model, frames } = await fixture(t);
  const options = { sessionId: "chat", transport: "websocket-cached" as const };
  const first = await runtime.completeSimple(model, prompt, options);
  const edited = [{ ...prompt.messages[0], content: "edited" }, first, followUp];
  const second = await runtime.completeSimple(model, { messages: edited }, options);
  const changed = { messages: [...edited, second, followUp] };
  const third = await runtime.completeSimple(model, changed, { ...options, temperature: 0.3 });
  const fourth = { messages: [...changed.messages, third, followUp] };
  for (const override of [{ disableContinuation: true }, { cacheRetention: "none" as const }, { sessionId: "other" }]) {
    await runtime.completeSimple(model, fourth, { ...options, temperature: 0.3, ...override });
  }
  assert.deepEqual(frames.map(f => f.input.length), [1, 3, 5, 7, 7, 7]);
  assert.ok(frames.every(f => !f.previous_response_id));
});

test("a missing previous response is retried once with the full input on a fresh socket", async t => {
  let requests = 0;
  const { runtime, model, frames, upgrades, posts } = await fixture(t, socket => {
    if (++requests === 2) {
      socket.send(JSON.stringify({ type: "error", error: { code: "previous_response_not_found", message: "expired" } }));
    } else {
      for (const event of events) socket.send(JSON.stringify(event));
    }
  });
  const options = { sessionId: "chat", transport: "websocket-cached" as const };
  const first = await runtime.completeSimple(model, prompt, options);
  const observed: unknown[] = [];
  const next = await runtime.completeSimple(model, { messages: [...prompt.messages, first, followUp] }, {
    ...options, onProviderStreamEvent: e => { observed.push(e); },
  });
  assert.equal(next.stopReason, "stop", next.errorMessage);
  assert.deepEqual(observed, events);
  assert.equal(upgrades.length, 2);
  assert.deepEqual(frames.map(f => f.previous_response_id), [undefined, "resp_1", undefined]);
  assert.deepEqual(frames.map(f => f.input.length), [1, 1, 3]);
  assert.equal(posts.length, 0);
});

test("auto falls back to an unmodified HTTP request when a gateway rejects WebSocket upgrades", async t => {
  const { runtime, model, posts, frames } = await fixture(t);
  const statuses: number[] = [];
  const result = await runtime.completeSimple(model, prompt, {
    transport: "auto", sessionId: "chat", headers: { "x-reject-upgrade": "426" },
    onResponse: response => { statuses.push(response.status); },
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.deepEqual(statuses, [200]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].stream, true);
  assert.equal(posts[0].type, undefined);
  assert.equal(posts[0].previous_response_id, undefined);
  assert.equal(frames.length, 0);
});

test("a disconnect before the first event falls back with the full transcript and remembers only this route", async t => {
  let count = 0;
  const { runtime, model, frames, attempts, posts } = await fixture(t, socket => {
    if (++count === 2) return socket.terminate();
    for (const event of events) socket.send(JSON.stringify(event));
  });
  const options = { sessionId: "agent", transport: "auto" as const };
  const first = await runtime.completeSimple(model, prompt, options);
  const next = { messages: [...prompt.messages, first, followUp] };
  for (let i = 0; i < 2; i++) {
    const result = await runtime.completeSimple(model, next, options);
    assert.equal(result.stopReason, "stop", result.errorMessage);
  }
  assert.equal(frames[1].previous_response_id, "resp_1");
  assert.deepEqual(posts.map(p => p.input.length), [3, 3]);
  assert.ok(posts.every(p => p.stream && !p.previous_response_id));
  assert.equal(attempts.length, 1);
  await runtime.completeSimple(model, next, { ...options, headers: { authorization: "Bearer rotated" } });
  assert.equal(attempts.length, 2);
  assert.equal(frames[2].input.length, 3);
});

test("a provider rejecting even the full retry surfaces its error without looping", { timeout: 5000 }, async t => {
  let count = 0;
  const { runtime, model, frames, posts } = await fixture(t, socket => {
    if (++count === 1) {
      for (const event of events) socket.send(JSON.stringify(event));
    } else {
      socket.send(JSON.stringify({ type: "response.failed", response: {
        status: "failed", error: { code: "previous_response_not_found", message: "missing" },
      } }));
    }
  });
  const options = { sessionId: "agent", transport: "auto" as const };
  const first = await runtime.completeSimple(model, prompt, options);
  const result = await runtime.completeSimple(model, { messages: [...prompt.messages, first, followUp] }, options);
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage!, /previous_response_not_found/);
  assert.deepEqual(frames.map(f => f.input.length), [1, 1, 3]);
  assert.equal(posts.length, 0);
});

test("a connection limit retries on a fresh socket once, then falls back before output", async t => {
  const { runtime, model, frames, posts, attempts } = await fixture(t, socket => {
    socket.send(JSON.stringify({ type: "error", code: "websocket_connection_limit_reached", message: "limit" }));
  });
  const result = await runtime.completeSimple(model, prompt, { transport: "websocket-cached" });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(attempts.length, 2);
  assert.equal(frames.length, 2);
  assert.equal(posts.length, 1);
});

test("a change to the assistant reply or an explicit previous_response_id bypasses the stored delta", async t => {
  const { runtime, model, frames } = await fixture(t);
  const options = { sessionId: "agent", transport: "auto" as const };
  const first = await runtime.completeSimple(model, prompt, options);
  assert.ok(first.content[0].type === "text");
  first.content[0].text = "edited";
  const history = [...prompt.messages, first, followUp];
  const next = await runtime.completeSimple(model, { messages: history }, options);
  assert.equal(frames[1].input.length, 3);
  const last = await runtime.completeSimple(model, { messages: [...history, next, followUp] }, {
    ...options, onPayload: body => ({ ...body as object, previous_response_id: "explicit" }),
  });
  assert.equal(last.stopReason, "stop");
  assert.equal(frames[2].previous_response_id, "explicit");
  assert.equal(frames[2].input.length, 5);
});

test("parallel requests in the same session use independent readers", { timeout: 5000 }, async t => {
  const sockets: WebSocket[] = [];
  const { runtime, model, upgrades } = await fixture(t, socket => {
    sockets.push(socket);
    if (sockets.length === 2) {
      for (const target of sockets) {
        for (const event of events) target.send(JSON.stringify(event));
      }
    }
  });
  const results = await Promise.all([1, 2].map(() => runtime.completeSimple(model, prompt, { sessionId: "same" })));
  assert.deepEqual(results.map(result => result.stopReason), ["stop", "stop"]);
  assert.equal(upgrades.length, 2);
});

test("tool arguments and results make a round trip on WebSocket", async t => {
  const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "read", arguments: '{"path":"hello"}' };
  let turn = 0;
  const { model, runtime, frames } = await fixture(t, socket => {
    const batch = turn++ ? events : [
      { type: "response.output_item.added", output_index: 0, item: { ...call, arguments: "" } },
      { type: "response.function_call_arguments.delta", output_index: 0, delta: call.arguments },
      { type: "response.output_item.done", output_index: 0, item: call },
      { ...completed, response: { ...completed.response, output: [call] } },
    ];
    for (const event of batch) socket.send(JSON.stringify(event));
  });
  const options = { sessionId: "agent", transport: "websocket-cached" as const };
  const result = await runtime.completeSimple(model, prompt, options);
  assert.equal(result.stopReason, "toolUse", result.errorMessage);
  const tool = result.content[0];
  assert.ok(tool.type === "toolCall");
  assert.deepEqual(tool.arguments, { path: "hello" });
  const next = await runtime.completeSimple(model, { messages: [
    ...prompt.messages, result,
    { role: "toolResult", toolCallId: tool.id, toolName: "read", content: [{ type: "text", text: "result" }], isError: false, timestamp: 2 },
  ] }, options);
  assert.equal(next.stopReason, "stop", next.errorMessage);
  assert.equal(frames[1].previous_response_id, "resp_1");
  assert.equal(frames[1].input.length, 1);
  assert.ok(frames[1].input.some((entry: any) => entry.type === "function_call_output" && entry.call_id === call.call_id));
});

test("provider errors, invalid frames and truncated streams fail without a second POST", async t => {
  const replies = [
    (s: WebSocket) => s.send(JSON.stringify({ type: "error", error: { code: "context_length_exceeded", message: "too long" } })),
    (s: WebSocket) => s.send("invalid"),
    (s: WebSocket) => { s.send(JSON.stringify(events[0])); s.close(); },
  ];
  const { model, runtime, posts, frames } = await fixture(t, socket => replies.shift()!(socket));
  for (const error of [/context_length_exceeded/, /Invalid JSON/, /before terminal/]) {
    const result = await runtime.completeSimple(model, prompt, { maxRetries: 0 });
    assert.equal(result.stopReason, "error");
    assert.match(result.errorMessage!, error);
  }
  assert.equal(frames.length, 3);
  assert.equal(posts.length, 0);
});

test("cancelling a pending response aborts the stream and closes its socket", { timeout: 5000 }, async t => {
  const controller = new AbortController();
  const { runtime, model, ws, posts } = await fixture(t, () => controller.abort());
  const closed = once(ws, "connection").then(([socket]) => once(socket, "close"));
  const result = await runtime.completeSimple(model, prompt, { signal: controller.signal, sessionId: "test" });
  assert.equal(result.stopReason, "aborted", result.errorMessage);
  await closed;
  assert.equal(posts.length, 0);
});

test("idle timeout is enforced between WebSocket events", { timeout: 5000 }, async t => {
  const { runtime, model } = await fixture(t, socket => socket.send(JSON.stringify(events[0])));
  const result = await runtime.completeSimple(model, prompt, { timeoutMs: 150, maxRetries: 0 });
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage!, /idle timeout/);
});
