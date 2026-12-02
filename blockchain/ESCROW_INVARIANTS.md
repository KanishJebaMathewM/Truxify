# Escrow Contract Invariants & Fuzz Testing

This document describes the plain-language invariants enforced for `TruxifyEscrow` ([contracts/TruxifyEscrow.sol](contracts/TruxifyEscrow.sol)) and how the seeded fuzz suite verifies them in CI (related to [#14931](https://github.com/KanishJebaMathewM/Truxify/issues/14931)).

## Plain-Language Invariants

1. **Total paid out never exceeds total deposited**
   Every wei credited to drivers or refunded to customers (including pending withdrawals and already-withdrawn ETH) must come from ETH deposited when creating bookings. The contract can never pay out more ETH than customers deposited.

2. **Each booking settles at most once**
   Once a booking instance is settled (delivered, cancelled, cancelled with penalty, or dispute-resolved), no second settlement call can pay out or refund that booking instance again.

3. **Refund plus driver payment equals the escrowed amount**
   Whenever a booking settles, `customerRefund + driverPayment` must equal the exact `escrowedAmount` locked for that booking. A cancellation cannot emit a zero refund while paying the driver (as reported in #14931), nor can funds be silently lost or duplicated.

4. **Contract ETH balance conservation**
   At every step, `address(escrow).balance` equals `totalDeposited - totalWithdrawn`, which also equals `sum(activeEscrowedAmounts) + sum(pendingWithdrawals)`.

## Seeded Fuzzing in CI

- **Test suite:** [test/TruxifyEscrow.invariants.test.js](test/TruxifyEscrow.invariants.test.js)
- **Fixed CI seed:** `ESCROW_FUZZ_SEED=14931`
- **Documented run count:** `ESCROW_FUZZ_RUNS=50` (each run executes 20 randomized lifecycle actions across multiple bookings, amounts, and EVM timestamps — 1,000 total transitions per CI run)
- **Broken-contract verification:** The suite also runs the same invariant assertions against [contracts/BrokenEscrowMock.sol](contracts/BrokenEscrowMock.sol) and verifies that the invariants fail when settlement accounting is broken.

### Running Locally

```bash
cd blockchain
ESCROW_FUZZ_SEED=14931 ESCROW_FUZZ_RUNS=50 npx hardhat test test/TruxifyEscrow.invariants.test.js
```
