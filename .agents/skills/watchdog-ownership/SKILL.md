---
name: watchdog-ownership
description: Verify watchdog retries, process settlement and terminal sign-in classification.
---

# Watchdog ownership

Use with the [watchdog journey](../verify/features/watchdog.md). The suite checks bounded attempts, completion after child close, mount refusal and the no-retry sign-in outcome through synthetic child processes. An identity-provider retry mutation must fail that witness. Schedule firing, Drive and the live student session remain outside this proof.

Run `node .agents/skills/verify/scripts/flow-proof.mjs watchdog` and `shasum -a 256 -c .agents/skills/watchdog-ownership/source.sha256` from the checkout. Use isolated temporary storage. Review observed traces against the source when updating the bound inputs.
