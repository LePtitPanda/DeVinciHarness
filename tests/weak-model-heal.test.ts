// Fork: the weak-model (NVIDIA free tier) argument shapes seen in real sessions, healed before validation.
import assert from "node:assert/strict";
import { it } from "node:test";
import { healEncodedArguments } from "../src/core/argument-heal.ts";

const schema = {
	type: "object",
	properties: {
		payload: {
			type: "object", additionalProperties: false, required: ["schema", "tests"],
			properties: {
				schema: { type: "string" }, ordered: { type: "boolean" }, check: { type: "string" },
				tests: { type: "array", items: { type: "object", additionalProperties: false, properties: { data: { type: "string" }, hidden: { type: "boolean" } } } },
			},
		},
		mode: { type: "string", enum: ["recall", "apply"] },
		tags: { type: "array", items: { type: "string" } },
	},
};

it("a JSON-encoded object payload with a stray trailing field is parsed, and stray keys dropped", () => {
	const payload = '{"schema": "CREATE TABLE t(x);", "tests": [{"data": "", "hidden": "false", "language": "sql"}], "ordered": "true"}, "language": "sql"}';
	assert.deepEqual(healEncodedArguments({ payload }, schema), { payload: { schema: "CREATE TABLE t(x);", tests: [{ data: "", hidden: false }], ordered: true } });
});

it("literals match loosely, lone items become arrays, optional nulls go", () => {
	assert.deepEqual(healEncodedArguments({ mode: " Recall ", tags: "graphs", payload: { schema: "", tests: { data: "" }, check: null } }, schema),
		{ mode: "recall", tags: ["graphs"], payload: { schema: "", tests: [{ data: "" }] } });
});

it("well-formed arguments keep their reference", () => {
	const args = { mode: "apply", tags: ["a"], payload: { schema: "", tests: [{ data: "" }] } };
	assert.equal(healEncodedArguments(args, schema), args);
});

it("code inside a JSON-encoded payload keeps its own quotes; raw newlines and a trailing stray field are fixed", () => {
	const program = 'Console.WriteLine($"Prix: {p}");';
	const payload = `{"program": "${program}", "tests": [{"data": "a\nb"}]}, "language": "csharp"}`;
	const healed = healEncodedArguments({ payload }, { properties: { payload: { type: "object", properties: { program: { type: "string" }, tests: { type: "array", items: { type: "object", properties: { data: { type: "string" } } } } } } } }) as { payload: { program: string; tests: { data: string }[] } };
	assert.equal(healed.payload.program, program);
	assert.equal(healed.payload.tests[0]!.data, "a\nb");
});
