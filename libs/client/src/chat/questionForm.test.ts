import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { formAnswer, parseSchema, questionProgress } from "./questionForm.ts";

test("a custom answer or a note belongs to its choice, other optional fields stay separate", () => {
  const schema = {
    properties: {
      question_0: { type: "string", oneOf: [{ const: "a", title: "A" }] },
      question_0_custom: { type: "string" },
      question_1: { type: "array", items: { enum: ["b"] } },
      question_1_custom: { type: "string" },
      detail_custom: { type: "string" },
    },
  };
  const data = new FormData();
  data.set("question_0_custom", "A note");
  data.set("question_1_custom", "  ");
  assert.deepEqual(questionProgress(schema, data), {
    total: 3,
    remaining: ["question_1", "detail_custom"],
  });
  assert.deepEqual(formAnswer(schema, data), { content: '{"question_0_custom":"A note"}' });
  data.set("question_0", "a");
  data.set("question_1", "b");
  assert.deepEqual(questionProgress(schema, data), { total: 3, remaining: ["detail_custom"] });
});

test("an independent choice with a custom suffix still needs explicit review", () => {
  const data = new FormData();
  data.set("question_0", "Spring");
  for (const options of [
    { enum: ["Hill"] },
    { oneOf: [{ const: "Hill", title: "Hill" }] },
    { anyOf: [{ const: "Hill", title: "Hill" }] },
  ]) {
    const properties = {
      question_0: { type: "string", enum: ["Spring"] },
      question_0_custom: { type: "string", ...options },
    };
    assert.deepEqual(questionProgress({ properties }, data), {
      total: 2,
      remaining: ["question_0_custom"],
    });
  }
});

function formError(...args: Parameters<typeof formAnswer>) {
  const answer = formAnswer(...args);
  assert.ok("error" in answer);
  return answer.error;
}

const min = -(1n << 63n);
const max = (1n << 63n) - 1n;

test("restored answers still enforce string length in Unicode code points", () => {
  const schema = { properties: { note: { type: "string", minLength: 3, maxLength: 3 } } };
  const data = new FormData();
  data.set("note", "ab");
  assert.match(formError(schema, data), /note/);
  data.set("note", "ab🌻");
  assert.deepEqual(formAnswer(schema, data), { content: '{"note":"ab🌻"}' });
  data.set("note", "abcd");
  assert.match(formError(schema, data), /note/);
});

test("ACP integer defaults, inclusive bounds and submitted JSON round-trip exactly", async () => {
  await fc.assert(
    fc.property(fc.bigInt({ min, max }), (value) => {
      const number = value.toString();
      assert.ok("rawJSON" in JSON && typeof JSON.rawJSON === "function");
      const token = JSON.rawJSON(number);
      const schema = parseSchema(
        JSON.stringify({
          properties: {
            batch: { type: "integer", default: token, minimum: token, maximum: token },
          },
          required: ["batch"],
        }),
      );
      const data = new FormData();
      assert.ok(schema?.properties.batch);
      assert.equal(String(schema.properties.batch.default), number);
      data.set("batch", number);
      assert.deepEqual(formAnswer(schema, data), { content: '{"batch":' + number + "}" });
      for (const neighbor of [value - 1n, value + 1n]) {
        data.set("batch", neighbor.toString());
        assert.match(formError(schema, data), /batch/);
      }
    }),
    { examples: [[min], [-9007199254740993n], [0n], [9007199254740993n], [max]] },
  );
});

test("integer text cannot silently become a fraction, exponent, missing value or overflow", () => {
  const schema = { properties: { batch: { type: "integer" } }, required: ["batch"] };
  const data = new FormData();
  assert.match(formError(schema, data), /required/);
  for (const input of ["1.5", "9.2233720368547758e+18", "not a number", "9".repeat(1000)]) {
    data.set("batch", input);
    assert.match(formError(schema, data), /batch/);
  }
});

test("required lists may be empty, optional lists may be omitted and selections stay in order", () => {
  const schema = {
    properties: {
      empty: { type: "array" },
      formats: { type: "array", minItems: 2, maxItems: 2 },
      optional: { type: "array", minItems: 1 },
      rate: { type: "number" },
    },
    required: ["empty", "formats"],
  };
  const data = new FormData();
  data.set("rate", "1.25");
  assert.match(formError(schema, data), /formats/);
  data.append("formats", "text");
  assert.match(formError(schema, data), /formats/);
  data.append("formats", "json");
  const answer = formAnswer(schema, data);
  assert.ok("content" in answer);
  assert.deepEqual(JSON.parse(answer.content), {
    empty: [],
    formats: ["text", "json"],
    rate: 1.25,
  });
  data.append("formats", "image");
  assert.match(formError(schema, data), /formats/);
});

test("a browser without lossless JSON support never offers or submits a rounded integer", (t) => {
  const parse = JSON.parse;
  t.mock.method(JSON, "parse", (text: string, revive: (key: string, value: unknown) => unknown) =>
    parse(text, function (key, value) {
      return revive.call(this, key, value);
    }),
  );
  const large = '{"properties":{"batch":{"type":"integer","default":9007199254740993}}}';
  assert.equal(parseSchema(large), null);
  const schema = parseSchema('{"properties":{"batch":{"type":"integer","default":2}}}');
  const data = new FormData();
  const raw = Object.getOwnPropertyDescriptor(JSON, "rawJSON");
  assert.ok(schema && raw);
  try {
    Reflect.deleteProperty(JSON, "rawJSON");
    data.set("batch", "9007199254740993");
    assert.match(formError(schema, data), /browser/i);
    data.set("batch", "2");
    assert.deepEqual(formAnswer(schema, data), { content: '{"batch":2}' });
  } finally {
    Object.defineProperty(JSON, "rawJSON", raw);
  }
});
