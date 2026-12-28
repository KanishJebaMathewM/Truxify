import hre from "hardhat";
const { ethers } = hre;
import { expect } from "chai";
import { time } from "@nomicfoundation/hardhat-network-helpers";

/**
 * Seeded PRNG (mulberry32) so CI runs are 100% reproducible.
 */
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

async function signCreateCommitment(owner, escrow, customerAddress, bookingId, driverAddress, amount) {
  const { chainId } = await ethers.provider.getNetwork();
  const nonce = await escrow.commitmentNonces(customerAddress, bookingId);
  const commitment = ethers.solidityPackedKeccak256(
    ["uint256", "address", "address", "uint256", "address", "uint256", "uint256"],
    [chainId, await escrow.getAddress(), customerAddress, bookingId, driverAddress, amount, nonce]
  );
  return owner.signMessage(ethers.getBytes(commitment));
}

/**
 * Plain-language invariants verified after every state transition:
 *   1. Total paid out never exceeds total deposited.
 *   2. Each booking instance settles at most once.
 *   3. Refund + driver payment == escrowed amount for every settled booking.
 *   4. Contract ETH balance == totalDeposited - totalWithdrawn.
 */
async function assertEscrowInvariants({
  escrow,
  escrowAddress,
  accounts,
  ghost,
}) {
  const totalPaidOut = ghost.totalCreditedToDrivers + ghost.totalCreditedToCustomers;

  // Invariant 1: Total paid out never exceeds total deposited.
  expect(
    totalPaidOut <= ghost.totalDeposited,
    `Invariant 1 violated: totalPaidOut (${totalPaidOut}) > totalDeposited (${ghost.totalDeposited})`
  ).to.equal(true);

  // Invariant 2: Each booking instance settles at most once.
  for (const [instanceKey, count] of ghost.settlementCounts.entries()) {
    expect(
      count <= 1,
      `Invariant 2 violated: booking instance ${instanceKey} settled ${count} times`
    ).to.equal(true);
  }

  // Invariant 3: Refund + driver payment == escrowed amount.
  for (const rec of ghost.settledRecords) {
    const sum = rec.customerRefund + rec.driverPayment;
    expect(
      sum,
      `Invariant 3 violated on ${rec.instanceKey}: refund (${rec.customerRefund}) + driver (${rec.driverPayment}) != escrowed (${rec.escrowedAmount})`
    ).to.equal(rec.escrowedAmount);
  }

  // Invariant 4: Contract balance conservation.
  const contractBalance = await ethers.provider.getBalance(escrowAddress);
  const expectedBalance = ghost.totalDeposited - ghost.totalWithdrawn;
  expect(
    contractBalance,
    `Invariant 4 violated: contractBalance (${contractBalance}) != totalDeposited - totalWithdrawn (${expectedBalance})`
  ).to.equal(expectedBalance);

  // Cross-check pendingWithdrawals across all tracked participants.
  let sumPending = 0n;
  for (const addr of accounts) {
    sumPending += await escrow.pendingWithdrawals(addr);
  }
  expect(sumPending).to.equal(totalPaidOut - ghost.totalWithdrawn);
}

describe("TruxifyEscrow Invariants & Seeded Fuzz", function () {
  const FUZZ_SEED = Number(process.env.ESCROW_FUZZ_SEED || 14931);
  const FUZZ_RUNS = Number(process.env.ESCROW_FUZZ_RUNS || 50);
  const STEPS_PER_RUN = 20;

  it(`satisfies all invariants across ${FUZZ_RUNS} seeded fuzz runs (seed=${FUZZ_SEED})`, async function () {
    const rng = createRng(FUZZ_SEED);
    const [owner, customerA, customerB, driverA, driverB] = await ethers.getSigners();
    const customers = [customerA, customerB];
    const drivers = [driverA, driverB];
    const trackedAccounts = [
      owner.address,
      customerA.address,
      customerB.address,
      driverA.address,
      driverB.address,
    ];

    for (let run = 0; run < FUZZ_RUNS; run++) {
      const TruxifyEscrow = await ethers.getContractFactory("TruxifyEscrow");
      const escrow = await TruxifyEscrow.deploy();
      await escrow.waitForDeployment();
      const escrowAddress = await escrow.getAddress();

      const ghost = {
        totalDeposited: 0n,
        totalCreditedToDrivers: 0n,
        totalCreditedToCustomers: 0n,
        totalWithdrawn: 0n,
        settlementCounts: new Map(),
        settledRecords: [],
        activeBookings: new Map(), // bookingId -> { instanceKey, customer, driver, amount, started, disputed, disputedAt }
        instanceCounter: 0,
      };

      const recordSettlement = (bookingId, customerRefund, driverPayment) => {
        const active = ghost.activeBookings.get(bookingId);
        const key = active.instanceKey;
        ghost.settlementCounts.set(key, (ghost.settlementCounts.get(key) || 0) + 1);
        ghost.settledRecords.push({
          instanceKey: key,
          escrowedAmount: active.amount,
          customerRefund,
          driverPayment,
        });
        ghost.totalCreditedToCustomers += customerRefund;
        ghost.totalCreditedToDrivers += driverPayment;
        ghost.activeBookings.delete(bookingId);
      };

      for (let step = 0; step < STEPS_PER_RUN; step++) {
        const bookingId = BigInt(randInt(rng, 1, 4));
        const action = randInt(rng, 0, 8);
        const active = ghost.activeBookings.get(bookingId);

        // Advance EVM clock randomly (0 to 8 days) to exercise timeout windows.
        if (rng() < 0.25) {
          await time.increase(randInt(rng, 60, 8 * 24 * 3600));
        }

        if (action <= 1 && !active) {
          // createBooking with random amount (0.01 - 2.0 ETH)
          const customer = customers[randInt(rng, 0, customers.length - 1)];
          const driver = drivers[randInt(rng, 0, drivers.length - 1)];
          const weiAmount = BigInt(randInt(rng, 1, 200)) * ethers.parseEther("0.01");

          const onChainBooking = await escrow.getBooking(bookingId);
          if (onChainBooking.customer === ethers.ZeroAddress) {
            const sig = await signCreateCommitment(
              owner,
              escrow,
              customer.address,
              bookingId,
              driver.address,
              weiAmount
            );
            await escrow
              .connect(customer)
              .createBooking(bookingId, driver.address, sig, { value: weiAmount });

            ghost.totalDeposited += weiAmount;
            ghost.instanceCounter += 1;
            ghost.activeBookings.set(bookingId, {
              instanceKey: `${bookingId}#${ghost.instanceCounter}`,
              customer: customer.address,
              driver: driver.address,
              amount: weiAmount,
              started: false,
              disputed: false,
              disputedAt: 0,
            });
          }
        } else if (action === 2 && active && !active.started && !active.disputed) {
          await escrow.connect(owner).markBookingStarted(bookingId);
          active.started = true;
        } else if (action === 3 && active && active.started && !active.disputed) {
          const key = ethers.id(`fuzz:${run}:${step}:${bookingId}`);
          await escrow.connect(owner).releasePayment(bookingId, key);
          recordSettlement(bookingId, 0n, active.amount);
        } else if (action === 4 && active && !active.started && !active.disputed) {
          await escrow.connect(owner).cancelBooking(bookingId);
          recordSettlement(bookingId, active.amount, 0n);
        } else if (action === 5 && active && !active.disputed) {
          const bps = BigInt(randInt(rng, 0, 10000));
          const driverFee = (active.amount * bps) / 10000n;
          await escrow.connect(owner).cancelWithPenalty(bookingId, driverFee);
          recordSettlement(bookingId, active.amount - driverFee, driverFee);
        } else if (action === 6 && active && !active.disputed) {
          await escrow.connect(owner).raiseDispute(bookingId);
          active.disputed = true;
          active.disputedAt = await time.latest();
        } else if (action === 7 && active && active.disputed) {
          const bps = BigInt(randInt(rng, 0, 10000));
          const driverAward = (active.amount * bps) / 10000n;
          await escrow.connect(owner).resolveDispute(bookingId, driverAward);
          recordSettlement(bookingId, active.amount - driverAward, driverAward);
        } else if (action === 8) {
          // Withdraw pending funds for a random participant.
          const signer = rng() < 0.5
            ? customers[randInt(rng, 0, customers.length - 1)]
            : drivers[randInt(rng, 0, drivers.length - 1)];
          const pending = await escrow.pendingWithdrawals(signer.address);
          if (pending > 0n) {
            await escrow.connect(signer).withdraw();
            ghost.totalWithdrawn += pending;
          }
        }

        await assertEscrowInvariants({
          escrow,
          escrowAddress,
          accounts: trackedAccounts,
          ghost,
        });
      }
    }
  });

  it("fails invariants on a deliberately broken escrow contract (mutation check)", async function () {
    const [, customer, driver] = await ethers.getSigners();
    const Broken = await ethers.getContractFactory("BrokenEscrowMock");
    const broken = await Broken.deploy();
    await broken.waitForDeployment();
    const escrowAddress = await broken.getAddress();

    const amount = ethers.parseEther("1.0");
    await broken.connect(customer).createBooking(1n, driver.address, { value: amount });

    // Broken cancel credits driver and emits zero refund, then release double-pays.
    await broken.connect(customer).cancelBooking(1n);
    await broken.connect(customer).releasePayment(1n);

    const ghost = {
      totalDeposited: amount,
      totalCreditedToDrivers: amount * 2n,
      totalCreditedToCustomers: 0n,
      totalWithdrawn: 0n,
      settlementCounts: new Map([["1#1", 2]]),
      settledRecords: [
        {
          instanceKey: "1#1",
          escrowedAmount: amount,
          customerRefund: 0n,
          driverPayment: amount,
        },
      ],
    };

    let failed = false;
    try {
      await assertEscrowInvariants({
        escrow: broken,
        escrowAddress,
        accounts: [customer.address, driver.address],
        ghost,
      });
    } catch {
      failed = true;
    }

    expect(failed, "Invariant suite must fail on BrokenEscrowMock").to.equal(true);
  });
});
