import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  openAIResponsesApi, registerApiProvider, unregisterApiProviders,
  type Api, type Model, type ProviderResponse, type StreamOptions, type TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { WebSocket, type RawData } from "ws";
import { RESPONSES_WS_API } from "./types.ts";
import { deltaRequest, remember, type Continuation } from "./responses-continuation.ts";

const IDLE_TTL = 5 * 60_000;
const MAX_AGE = 45 * 60_000;
const encoder = new TextEncoder();

interface Target {
  url: string;
  provider: string;
  model: string;
  headers: Record<string, string>;
}

interface Connection {
  socket: WebSocket;
  transport: IncomingMessage["socket"];
  handshake: ProviderResponse;
  target: Target;
  openedAt: number;
  continuation?: Continuation;
}

function responseHeaders(res: IncomingMessage) {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(res.headers)) {
    if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return headers;
}

function connect(target: Target, signal: AbortSignal, timeout = 15_000): Promise<Connection | Response> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket(target.url, {
      headers: target.headers, perMessageDeflate: false, handshakeTimeout: timeout,
    });
    const abort = () => socket.terminate();
    signal.addEventListener("abort", abort, { once: true });
    const cleanup = () => signal.removeEventListener("abort", abort);
    socket.once("upgrade", res => {
      const handshake = { status: 101, headers: responseHeaders(res) };
      const transport = res.socket;
      socket.once("open", () => {
        cleanup();
        resolve({ socket, handshake, transport, target, openedAt: Date.now() });
      });
    });
    socket.once("unexpected-response", (_req, res) => {
      const status = res.statusCode ?? 0;
      const message = `WebSocket upgrade rejected (HTTP ${status})`;
      if (status >= 400 && status <= 599) {
        resolve(Response.json({ error: { message } }, { status, headers: responseHeaders(res) }));
      } else {
        reject(new Error(message));
      }
      socket.terminate();
    });
    // Also absorb late transport errors while the connection is idle or closing.
    socket.on("error", reject);
    socket.once("close", () => {
      cleanup();
      reject(new Error("WebSocket closed during handshake"));
    });
  });
}

// Only idle sockets enter the pool. Concurrent requests never share a reader.
class Connections {
  private readonly idle = new Map<string, { connection: Connection; remove: () => void }>();

  // Remember a transport failure only for this session and route. A change of
  // endpoint, model or credentials can try WebSocket again.
  private readonly fallback = new Map<string, string>();

  useSse(session: string | undefined, target: Target) {
    if (!session || !this.fallback.has(session)) return false;
    if (this.fallback.get(session) === this.route(target)) return true;
    this.fallback.delete(session);
    return false;
  }

  markFallback(session: string | undefined, target: Target) {
    if (session) this.fallback.set(session, this.route(target));
  }

  private route(target: Target) {
    return createHash("sha256").update(JSON.stringify(target)).digest("hex");
  }

  take(session: string | undefined, target: Target) {
    const entry = session && this.idle.get(session);
    if (!entry) return;
    entry.remove();
    const { connection } = entry;
    if (connection.socket.readyState === WebSocket.OPEN && Date.now() - connection.openedAt < MAX_AGE &&
        isDeepStrictEqual(connection.target, target)) {
      connection.transport.ref();
      return connection;
    }
    connection.socket.close();
  }

  release(session: string, connection: Connection) {
    const remaining = MAX_AGE - (Date.now() - connection.openedAt);
    if (remaining <= 0 || this.idle.has(session) || connection.socket.readyState !== WebSocket.OPEN) {
      connection.socket.close();
      return;
    }
    // An idle socket must not keep a short-lived Pi process running.
    connection.transport.unref();
    const timer = setTimeout(() => connection.socket.close(), Math.min(IDLE_TTL, remaining)).unref();
    const remove = () => {
      clearTimeout(timer);
      connection.socket.off("close", remove);
      this.idle.delete(session);
    };
    connection.socket.once("close", remove);
    this.idle.set(session, { connection, remove });
  }

  close() {
    this.fallback.clear();
    for (const { connection, remove } of this.idle.values()) {
      remove();
      connection.socket.close();
    }
  }
}

function parseFrame(data: RawData) {
  let event;
  try {
    event = JSON.parse(data.toString());
  } catch {
    throw new Error("Invalid JSON in Responses WebSocket frame");
  }
  if (typeof event?.type !== "string") throw new Error("Missing Responses WebSocket event type");
  if (event.type === "response.done") {
    const status = event.response?.status;
    event.type = status === "failed" || status === "incomplete" ? "response." + status : "response.completed";
  }
  if (event.type === "error" && event.error) {
    return { type: "error", code: event.code ?? event.error.code ?? event.status, message: event.message ?? event.error.message };
  }
  return event;
}

// Adapt frames in memory to the SDK's streaming reader. Pi still owns transcript
// conversion, payload hooks, tool arguments, usage, and terminal agent events.
async function streamFrames(
  socket: WebSocket, body: string, signal: AbortSignal, canRetry: boolean, hasDelta: boolean, timeout = 600_000,
) {
  // Decide retries before exposing any frame to Pi. Once streaming starts a
  // failure belongs to that response and cannot trigger a second generation.
  type Action = "stream" | "missing" | "limit" | "fallback";
  let decide!: (action: Action) => void;
  const ready = new Promise<Action>(resolve => { decide = resolve; });
  let started = false;
  let finished = false;
  let cancel: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const timer = timeout > 0
        ? setTimeout(() => finish(new Error("Responses WebSocket idle timeout")), timeout)
        : undefined;
      function finish(error?: Error, action: Action = "stream") {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        socket.off("message", message);
        socket.off("close", closed);
        socket.off("error", transportError);
        decide(action);
        if (error) {
          controller.error(error);
          socket.terminate();
        } else {
          controller.close();
          if (socket.isPaused) socket.resume();
          if (action !== "stream") socket.close();
        }
      }
      function transportError(error: Error) {
        finish(error, !started && !signal.aborted ? "fallback" : "stream");
      }
      function closed(code: number) {
        transportError(new Error(`Responses WebSocket closed before terminal event (${code})`));
      }
      function message(data: RawData) {
        try {
          timer?.refresh();
          const event = parseFrame(data);
          if (!started) {
            const code = event.type === "error" ? event.code
              : event.type === "response.failed" ? event.response?.error?.code : undefined;
            if (code === "websocket_connection_limit_reached") {
              return finish(undefined, canRetry ? "limit" : "fallback");
            }
            if (hasDelta && code === "previous_response_not_found") return finish(undefined, "missing");
            started = true;
            decide("stream");
          }
          controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
          if (event.type === "response.completed" || event.type === "response.incomplete" ||
              event.type === "response.failed" || event.type === "error") finish();
          else if (event.type === "response.cancelled") finish(new Error("Response cancelled by provider"));
          else if ((controller.desiredSize ?? 0) <= 0) socket.pause();
        } catch (error) {
          finish(error as Error);
        }
      }
      cancel = () => finish(new Error("Responses WebSocket aborted"));
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      socket.on("message", message);
      socket.once("close", closed);
      socket.once("error", transportError);
      socket.send(body, error => { if (error) transportError(error); });
    },
    pull() { if (!finished && socket.isPaused) socket.resume(); },
    cancel() { cancel(); },
  }, { highWaterMark: 16 });
  const action = await ready;
  return action === "stream" ? stream : action;
}

export function registerResponsesWs(pi: ExtensionAPI) {
  const responses = openAIResponsesApi();
  const pool = new Connections();
  const lifetime = new AbortController();
  const source = RESPONSES_WS_API + ":" + randomUUID();

  function run(
    method: "stream" | "streamSimple", model: Model<Api>, context: TranscriptContext, options: StreamOptions = {},
  ) {
    if (options.transport === "sse") return responses[method](model, context, options);

    const session = options.cacheRetention === "none" || options.disableContinuation ? undefined : options.sessionId;
    const request = new AbortController();
    const transport = options.transport ?? "auto";
    const cached = transport === "websocket-cached" || transport === "auto";
    let pending: { connection: Connection; fullBody: Record<string, unknown> } | undefined;
    const stream = responses[method](model, context, {
      ...options,
      async onPayload(payload, model) {
        const params = await options.onPayload?.(payload, model) ?? payload;
        if (!params || typeof params !== "object") throw new Error("Expected a Responses request object");
        // The SDK selects its streaming reader here. The wire frame omits this HTTP-only flag.
        return { ...params, stream: true };
      },
      onResponse: (response, model) => options.onResponse?.(pending?.connection.handshake ?? response, model),
      async fetch(input, init) {
        const req = new Request(input, init);
        const url = new URL(req.url);
        if (url.protocol === "https:") url.protocol = "wss:";
        if (url.protocol === "http:") url.protocol = "ws:";
        if (!["ws:", "wss:"].includes(url.protocol)) throw new Error("Unsupported Responses WebSocket URL");
        const headers = Object.fromEntries(req.headers);
        for (const name of ["content-type", "content-length", "accept", "connection", "upgrade", "transfer-encoding"]) {
          delete headers[name];
        }
        const target = { url: url.href, provider: model.provider, model: model.id, headers };
        const signal = AbortSignal.any([req.signal, request.signal, lifetime.signal]);
        const fallback = () => {
          signal.throwIfAborted();
          pool.markFallback(session, target);
          return (options.fetch ?? globalThis.fetch)(req, { signal });
        };
        signal.throwIfAborted();
        if (pool.useSse(session, target)) return fallback();

        const fullBody: Record<string, unknown> = typeof init?.body === "string"
          ? JSON.parse(init.body)
          : await req.clone().json();
        for (const name of ["stream", "stream_options", "background", "background_options"]) delete fullBody[name];
        let reuse = pool.take(session, target);
        let retriedLimit = false;
        while (true) {
          let connection: Connection | Response;
          try {
            connection = reuse ?? await connect(target, signal, options.websocketConnectTimeoutMs);
          } catch {
            return fallback();
          }
          if (connection instanceof Response) {
            // Pass auth, rate limits and other API errors through to Pi's retry policy.
            return [400, 404, 405, 426, 501, 502, 503, 504].includes(connection.status) ? fallback() : connection;
          }
          const delta = cached ? deltaRequest(fullBody, connection.continuation) : undefined;
          connection.continuation = undefined;
          const frame = JSON.stringify({ ...(delta ?? fullBody), type: "response.create" });
          const result = await streamFrames(connection.socket, frame, signal, !retriedLimit, !!delta, options.timeoutMs);
          if (result === "missing" || result === "limit") {
            // A fresh socket has no continuation, so a missing ID can only retry once.
            if (result === "limit") retriedLimit = true;
            reuse = undefined;
            continue;
          }
          if (result === "fallback") return fallback();
          pending = { connection, fullBody };
          return new Response(result, { headers: { "content-type": "text/event-stream" } });
        }
      },
    });
    // Commit only after Pi has parsed the complete reply (including tool calls).
    void stream.result().then(message => {
      request.abort();
      if (!pending) return;
      const { connection, fullBody } = pending;
      if (!session || lifetime.signal.aborted || options.signal?.aborted ||
          message.stopReason === "aborted" || message.stopReason === "error") {
        connection.socket.close();
        return;
      }
      if (cached) connection.continuation = remember(fullBody, message);
      pool.release(session, connection);
    });
    return stream;
  }

  registerApiProvider({
    api: RESPONSES_WS_API,
    stream: (model, context, options) => run("stream", model, context, options),
    streamSimple: (model, context, options) => run("streamSimple", model, context, options),
  }, source);
  pi.on("session_shutdown", () => {
    unregisterApiProviders(source);
    lifetime.abort();
    pool.close();
  });
}
