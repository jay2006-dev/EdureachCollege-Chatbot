import test from "node:test";
import assert from "node:assert/strict";

import {
  buildGroundedAnswer,
  getModelCandidates,
  isAcknowledgment,
  isGreeting,
} from "../src/services/rag.service.js";

test("isGreeting recognizes greetings without requiring a database lookup", () => {
  assert.equal(isGreeting("Hey "), true);
  assert.equal(isGreeting("good morning!"), true);
  assert.equal(isGreeting("What are the courses?"), false);
});

test("isAcknowledgment recognizes closing/thank-you phrases without database lookup", () => {
  assert.equal(isAcknowledgment("okay, Done."), true);
  assert.equal(isAcknowledgment("thanks!"), true);
  assert.equal(isAcknowledgment("What is the course fee?"), false);
});

test("buildGroundedAnswer creates a specific answer from unique context and avoids raw duplicate chunk echoing", () => {
  const docs = [
    {
      pageContent:
        "EduReach has a 92% placement rate and the average package is Rs 8.5 LPA.",
    },
    {
      pageContent:
        "EduReach has a 92% placement rate and the average package is Rs 8.5 LPA.",
    },
    {
      pageContent:
        "The college offers B.Tech, MBA, and M.Tech programs with industry-focused learning.",
    },
  ];

  const answer = buildGroundedAnswer(
    "What is the placement rate at EduReach?",
    docs,
  );

  assert.ok(
    answer.length > 80,
    "Answer should contain a substantial response.",
  );
  assert.match(answer.toLowerCase(), /placement|92%/i);
  assert.doesNotMatch(
    answer,
    /EduReach has a 92% placement rate and the average package is Rs 8.5 LPA\.\n\nEduReach has a 92% placement rate and the average package is Rs 8.5 LPA\./i,
  );
  assert.ok(
    !answer.includes("The college offers B.Tech, MBA, and M.Tech programs") ||
      answer.toLowerCase().includes("placement"),
  );
});

test("buildGroundedAnswer refuses unrelated questions even when vector search returns chunks", () => {
  const docs = [
    {
      pageContent:
        "The campus spans 25 acres with smart classrooms, advanced laboratories, and hostels.",
    },
  ];

  const answer = buildGroundedAnswer("who is the president of france?", docs);
  assert.equal(
    answer,
    "I couldn’t find any relevant information in the knowledge base for that question.",
  );
});

test("getModelCandidates deduplicates configured primary and fallback models", () => {
  assert.deepEqual(
    getModelCandidates("gemini-3.5-flash-lite", "gemini-3.1-flash-lite"),
    ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
  );
  assert.deepEqual(getModelCandidates("gemini-custom", ""), [
    "gemini-custom",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
  ]);
});
