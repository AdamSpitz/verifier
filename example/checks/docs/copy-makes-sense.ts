// checks/docs/copy-makes-sense.ts — EXAMPLE LLM-judgment leaf.
// The trustworthiness of an LLM check lives in the PROMPT DISCIPLINE:
//   - it must be allowed (required, even) to say fail/uncertain
//   - it must return a strict schema, not prose, so we can't misread agreeableness as pass
//   - the prompt frames it as an adversarial reviewer, not a helpful assistant
//
// The API call here is illustrative; wire it to your real client.

import type { Result, Status } from "../../src/types.js";

const SYSTEM = `You are a hostile QA reviewer, not a helpful assistant. Your job is
to find problems, not to reassure. Judge ONLY what is shown. You must answer with a
single JSON object and nothing else:
{ "status": "pass" | "fail" | "uncertain", "summary": "<=1 sentence", "findings": [ ... ] }
- "fail": there is a clear, concrete defect (broken/contradictory/misleading/incomplete copy).
- "uncertain": you cannot tell without more context (ambiguous, missing info, needs a wider view).
- "pass": you actively checked and found no defect. Do NOT pass merely because nothing jumped out.
Never invent context. If you lack what you'd need, return "uncertain", not "pass".`;

async function fetchCopy(): Promise<string> {
  // Replace with a real fetch of the page/section's user-facing text.
  return "Welcome! Connect your wallet to claim your daily reward.";
}

async function main(): Promise<Result> {
  const copy = await fetchCopy();

  // --- replace with your real Anthropic API call ---
  // const resp = await client.messages.create({ model, max_tokens, system: SYSTEM,
  //   messages: [{ role: "user", content: `Review this user-facing copy:\n\n${copy}` }] });
  // const text = resp.content.filter(b => b.type === "text").map(b => b.text).join("");
  const text = JSON.stringify({ status: "pass", summary: "Copy is clear and consistent.", findings: [] });
  // -------------------------------------------------

  let parsed: { status: Status; summary: string; findings?: unknown };
  try {
    parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
  } catch {
    // The model didn't obey the schema => we don't know the answer => error, not pass.
    return { status: "error", summary: "LLM did not return parseable schema.", findings: { raw: text.slice(0, 2000) } };
  }
  if (!["pass", "fail", "uncertain"].includes(parsed.status))
    return { status: "error", summary: `LLM returned invalid status "${parsed.status}".` };

  return { status: parsed.status, summary: parsed.summary, findings: parsed.findings };
}

main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => console.log(JSON.stringify({ status: "error", summary: `Could not run: ${e.message}` })));
