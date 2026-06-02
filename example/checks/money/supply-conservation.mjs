// checks/money/supply-conservation.mjs — EXAMPLE deterministic leaf.
// The highest-ROI kind: cheap, exact, money-touching. No LLM.
//
// A check is a self-contained script: it prints ONE Result JSON to stdout and
// exits. It needs NOTHING from the verifier repo — run it with `node` directly.
// Logs go to stderr so they don't pollute the result on stdout.
//
// Result shape: { status: "pass"|"fail"|"uncertain"|"error", summary: string, findings?: any }

async function main() {
  // --- replace with your real onchain reads (e.g. viem) ---
  // const totalSupply = await token.read.totalSupply();
  // const sumOfBalances = await sumAllHolderBalances();
  const totalSupply = 1_000_000n;
  const sumOfBalances = 1_000_000n;
  // --------------------------------------------------------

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
