import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const [kind, ...args] = process.argv.slice(2);
if (kind === "codex") {
  assert.ok(args.includes("read-only"));
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args.includes("--ignore-user-config"));
  assert.equal(args.at(-1), "-");
} else {
  assert.equal(kind, "claude");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--strict-mcp-config"));
}
const input = JSON.parse(readFileSync(0, "utf8").split("\n").at(-1));
const context = JSON.parse(input.messages[0].content);
const values = context.instruction.match(/\d+\.\d+/g);
assert.equal(values.length, 2);
process.stdout.write(
  JSON.stringify(
    input.messages.length === 1
      ? { tool: "read_document", input: { document: context.target } }
      : input.messages.length === 3
        ? {
            tool: "draft_changes",
            input: { document: context.target, edits: [{ op: "edit", block: 1, find: values[0], text: values[1] }] },
          }
        : { tool: "submit_changes", input: { quote: values[1], note: "请确认" } },
  ),
);
