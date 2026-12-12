import test from "node:test";
import assert from "node:assert/strict";
import {
  SARVAM_CHAT_COMPLETIONS_URL,
  SARVAM_DEFAULT_MAX_TOKENS,
  SARVAM_DEFAULT_MODEL,
  SARVAM_DEFAULT_TEMPERATURE,
  SarvamClientError,
  callSarvamChatCompletion,
  createSarvamChatClient,
} from "./sarvam-client.js";

function makeLogger() {
  const infos: string[] = [];
  const warns: string[] = [];
  return {
    infos,
    warns,
    logger: {
      info: (...args: unknown[]) => infos.push(args.map(String).join(" ")),
      warn: (...args: unknown[]) => warns.push(args.map(String).join(" ")),
    },
  };
}

test("throws MISSING_API_KEY when SARVAM_API_KEY is absent", async () => {
  const prev = process.env.SARVAM_API_KEY;
  delete process.env.SARVAM_API_KEY;
  try {
    await assert.rejects(
      () =>
        callSarvamChatCompletion(
          { messages: [{ role: "user", content: "Hello" }] },
          { apiKey: "" }
        ),
      (err: unknown) =>
        err instanceof SarvamClientError && err.code === "MISSING_API_KEY"
    );
  } finally {
    if (prev !== undefined) process.env.SARVAM_API_KEY = prev;
  }
});

test("sends expected Sarvam request, omits reasoning_effort, and redacts logs", async () => {
  const { infos, warns, logger } = makeLogger();
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  const secretKey = "sk-sarvam-super-secret-test-key";
  const secretUserMessage = "SECRET_USER_TEXT_NAMASTE";
  const secretReply = "SECRET_ASSISTANT_REPLY";

  const client = createSarvamChatClient({
    apiKey: secretKey,
    logger,
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: secretReply },
            },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 8,
            total_tokens: 20,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  const result = await client.sendChatCompletion({
    messages: [{ role: "user", content: secretUserMessage }],
    tools: [
      {
        type: "function",
        function: {
          name: "get_menu",
          description: "Fetch menu",
          parameters: { type: "object", properties: {} },
        },
      },
    ],
  });

  assert.equal(capturedUrl, SARVAM_CHAT_COMPLETIONS_URL);
  assert.equal(capturedHeaders["api-subscription-key"], secretKey);
  assert.equal(capturedBody.model, SARVAM_DEFAULT_MODEL);
  assert.equal(capturedBody.max_tokens, SARVAM_DEFAULT_MAX_TOKENS);
  assert.equal(capturedBody.temperature, SARVAM_DEFAULT_TEMPERATURE);
  assert.equal("reasoning_effort" in capturedBody, false);
  assert.equal(Array.isArray(capturedBody.tools), true);

  assert.equal(result.message.content, secretReply);
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, {
    promptTokens: 12,
    completionTokens: 8,
    totalTokens: 20,
  });
  assert.equal(result.status, 200);
  assert.ok(result.latencyMs >= 0);

  assert.equal(warns.length, 0);
  assert.equal(infos.length, 1);
  assert.match(infos[0]!, /status=200/);
  assert.match(infos[0]!, /promptTokens=12/);
  assert.match(infos[0]!, /completionTokens=8/);
  assert.match(infos[0]!, /totalTokens=20/);
  assert.equal(infos[0]!.includes(secretKey), false);
  assert.equal(infos[0]!.includes(secretUserMessage), false);
  assert.equal(infos[0]!.includes(secretReply), false);
});

test("403 returns INVALID_API_KEY without retrying or leaking response body", async () => {
  const { warns, logger } = makeLogger();
  let attempts = 0;

  const client = createSarvamChatClient({
    apiKey: "bad-key",
    logger,
    fetchImpl: async () => {
      attempts += 1;
      return new Response("raw-sensitive-body-echo", { status: 403 });
    },
  });

  await assert.rejects(
    () => client.sendChatCompletion({ messages: [{ role: "user", content: "Hi" }] }),
    (err: unknown) =>
      err instanceof SarvamClientError &&
      err.code === "INVALID_API_KEY" &&
      err.statusCode === 403 &&
      !err.message.includes("raw-sensitive-body-echo")
  );

  assert.equal(attempts, 1);
  assert.equal(warns.length, 1);
  assert.equal(warns[0]!.includes("raw-sensitive-body-echo"), false);
});

test("retries at most twice with backoff on 429 and 503 only", async () => {
  const { logger } = makeLogger();
  const backoffs: number[] = [];
  let attempts = 0;

  const client = createSarvamChatClient({
    apiKey: "test-key",
    baseBackoffMs: 100,
    logger,
    sleepImpl: async (ms) => {
      backoffs.push(ms);
    },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response("rate limited", { status: 429 });
      if (attempts === 2) return new Response("unavailable", { status: 503 });
      return new Response(
        JSON.stringify({
          choices: [
            { finish_reason: "stop", message: { role: "assistant", content: "Recovered" } },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200 }
      );
    },
  });

  const res = await client.sendChatCompletion({
    messages: [{ role: "user", content: "Hi" }],
  });
  assert.equal(res.message.content, "Recovered");
  assert.equal(attempts, 3);
  assert.deepEqual(backoffs, [100, 200]);

  // Exhausting all 2 retries on 503 throws SERVICE_UNAVAILABLE
  let failAttempts = 0;
  const failingClient = createSarvamChatClient({
    apiKey: "test-key",
    baseBackoffMs: 50,
    logger,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      failAttempts += 1;
      return new Response("down", { status: 503 });
    },
  });

  await assert.rejects(
    () => failingClient.sendChatCompletion({ messages: [{ role: "user", content: "Hi" }] }),
    (err: unknown) =>
      err instanceof SarvamClientError &&
      err.code === "SERVICE_UNAVAILABLE" &&
      err.statusCode === 503
  );
  assert.equal(failAttempts, 3);
});

test("does not retry on per-attempt timeout", async () => {
  const { logger } = makeLogger();
  let attempts = 0;

  const client = createSarvamChatClient({
    apiKey: "test-key",
    timeoutMs: 25,
    logger,
    fetchImpl: async (_url, init) => {
      attempts += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    },
  });

  await assert.rejects(
    () => client.sendChatCompletion({ messages: [{ role: "user", content: "Hi" }] }),
    (err: unknown) => err instanceof SarvamClientError && err.code === "TIMEOUT"
  );
  assert.equal(attempts, 1);
});
