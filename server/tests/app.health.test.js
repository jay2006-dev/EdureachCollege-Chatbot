import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import app from "../src/app.js";

test("GET /health responds with HTTP 200 and ok status", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.status, "ok");
    assert.ok(typeof body.timestamp === "string");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
