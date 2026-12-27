import assert from "node:assert/strict";
import { test } from "node:test";
import { initializeCloud, requestAssistantReply } from "../firebase-cloud.js";

function setLocation(value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value,
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else delete globalThis.location;
  };
}

test("enables local AI mode only on the documented local dashboard origin", async () => {
  const restoreLocation = setLocation({
    protocol: "http:",
    hostname: "localhost",
    port: "8000",
  });
  try {
    const state = await initializeCloud();
    assert.equal(state.configured, false);
    assert.equal(state.aiAvailable, true);
  } finally {
    restoreLocation();
  }
});

test("does not enable local AI mode on a hosted origin", async () => {
  const restoreLocation = setLocation({
    protocol: "https:",
    hostname: "example.com",
    port: "",
  });
  try {
    const state = await initializeCloud();
    assert.equal(state.configured, false);
    assert.equal(state.aiAvailable, false);
  } finally {
    restoreLocation();
  }
});

test("sends local agent questions to Gemini without exposing credentials", async () => {
  const restoreLocation = setLocation({
    protocol: "http:",
    hostname: "127.0.0.1",
    port: "8000",
  });
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      ok: true,
      json: async () => ({ answer: "BTC market analysis", provider: "Gemini" }),
    };
  };

  try {
    const result = await requestAssistantReply("Analyze BTC", [], { symbol: "BTCUSDT" });
    assert.equal(requestUrl, "http://localhost:8080/api/assistant");
    assert.deepEqual(Object.keys(requestOptions.headers), ["Content-Type"]);
    assert.deepEqual(JSON.parse(requestOptions.body), {
      message: "Analyze BTC",
      history: [],
      market_context: { symbol: "BTCUSDT" },
    });
    assert.deepEqual(result, { answer: "BTC market analysis", provider: "Gemini" });
  } finally {
    globalThis.fetch = originalFetch;
    restoreLocation();
  }
});

test("rejects non-Gemini provider responses", async () => {
  const restoreLocation = setLocation({
    protocol: "http:",
    hostname: "localhost",
    port: "8000",
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ answer: "Unexpected provider", provider: "Other" }),
  });

  try {
    await assert.rejects(
      requestAssistantReply("Analyze BTC", [], {}),
      /invalid assistant response/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreLocation();
  }
});
