import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createGemini, loadAiSettings } from "../src/index.ts";

// The real SDK against a pretend Google on this computer. Nothing here reaches the internet.
const KEY = "not-a-real-key-for-tests";
let close = () => {};
afterEach(() => close());

async function google(status: number, answer: unknown, delay = 0) {
  const requests: { req: IncomingMessage; body: any }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push({ req, body: JSON.parse(body) });
    setTimeout(() => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(answer)), delay);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  close = () => (server.closeAllConnections(), void server.close());
  const settings = loadAiSettings({ GEMINI_API_KEY: KEY, AI_MAX_OUTPUT_TOKENS: "1234" });
  const model = createGemini(settings, `http://localhost:${(server.address() as AddressInfo).port}`);
  const ask = (signal = new AbortController().signal) => model({ instructions: "Do it", data: "{}", schema: { type: "object" }, signal });
  return { ask, requests };
}
const said = (text: string, status = "completed") => ({
  id: "1", object: "interaction", model: "m", status, steps: [{ type: "model_output", content: [{ type: "text", text }] }],
});

it("sends one bounded request that isn't stored, with the key only in a header", async () => {
  const { ask, requests } = await google(200, said('{"a":1}'));
  expect(await ask()).toBe('{"a":1}');
  expect(requests).toHaveLength(1);
  const { req, body } = requests[0]!;
  expect(body).toMatchObject({
    model: "gemini-3.5-flash-lite", system_instruction: "Do it", store: false,
    response_format: { type: "text", mime_type: "application/json", schema: { type: "object" } },
    generation_config: { max_output_tokens: 1234 },
  });
  expect(req.headers["x-goog-api-key"]).toBe(KEY);
  expect(req.url + JSON.stringify(body)).not.toContain(KEY);
});

it.each([
  [429, /free AI quota/],
  [403, /AI settings/],
  [500, /problem right now/],
])("explains status %i without repeating the request", async (status, message) => {
  const { ask, requests } = await google(status, { error: { code: status, message: "internal details", status: "X" } });
  const error = await ask().catch((e: unknown) => e as Error & { reason: string });
  expect(error).toMatchObject({ message: expect.stringMatching(message), reason: `http ${status}` });
  expect(JSON.stringify(error) + String(error)).not.toMatch(/internal details|not-a-real-key/);
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(requests).toHaveLength(1);
});

it("doesn't continue an answer that ran into the output limit", async () => {
  for (const status of ["incomplete", "requires_continuation"]) {
    const { ask, requests } = await google(200, { ...said('{"a":', status), continuation_token: "x" });
    await expect(ask()).rejects.toThrow(/too long/);
    expect(requests).toHaveLength(1);
    close();
  }
});

it("ends the request when told to, without another try", async () => {
  const { ask, requests } = await google(200, said("{}"), 3000);
  const stop = new AbortController();
  const begin = Date.now();
  const asking = ask(stop.signal);
  await expect.poll(() => requests.length).toBe(1);
  const closed = new Promise((resolve) => requests[0]!.req.socket.once("close", resolve));
  stop.abort();
  await expect(asking).rejects.toThrow(/couldn't be reached/);
  await closed;
  expect(Date.now() - begin).toBeLessThan(2500);
  expect(requests).toHaveLength(1);
});

it("treats empty settings as not set", () => {
  expect(loadAiSettings({ GEMINI_API_KEY: "", GEMINI_MODEL: " ", AI_DAILY_LIMIT: "" })).toMatchObject({
    GEMINI_API_KEY: undefined, GEMINI_MODEL: "gemini-3.5-flash-lite", AI_DAILY_LIMIT: 300,
  });
  expect(() => loadAiSettings({ GEMINI_API_KEY: "secret-value", AI_DAILY_LIMIT: "lots" })).toThrow(/^Invalid environment variables: AI_DAILY_LIMIT/);
});
