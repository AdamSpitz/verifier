// checks/money/supply-conservation.ts — EXAMPLE deterministic leaf.
// The highest-ROI kind: cheap, exact, money-touching. No LLM.
//
// Contract: do the check, print ONE Result JSON to stdout, exit 0.
// Logs go to stderr so they don't pollute the result on stdout.

import type { Result } from "../../src/types.js";

async function main(): Promise<Result> {
  // --- replace with your real onchain reads (viem) ---
  // const totalSupply = await token.read.totalSupply();
  // const sumOfBalances = await sumAllHolderBalances();
  const totalSupply = BigInt(1_000_000);
  const sumOfBalances = BigInt(1_000_000);
  // ---------------------------------------------------

  if (totalSupply !== sumOfBalances) {
    return {
      status: "fail",
      summary: `Supply not conserved: totalSupply=${totalSupply} sumOfBalances=${sumOfBalances}`,
      findings: { totalSupply: totalSupply.toString(), sumOfBalances: sumOfBalances.toString() },
    };
  }
  return { status: "pass", summary: "Total supply equals sum of balances." };
}

main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    // Couldn't even run (RPC down, etc.) => error, not fail. A blind spot, not a breach.
    console.log(JSON.stringify({ status: "error", summary: `Could not run: ${e.message}` }));
    process.exit(1);
  });
