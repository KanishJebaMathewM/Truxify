// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title BrokenEscrowMock
 * @dev Deliberately flawed escrow contract used ONLY by
 *      test/TruxifyEscrow.invariants.test.js to verify that the invariant
 *      assertions fail when settlement accounting is broken (issue #14931).
 */
contract BrokenEscrowMock {
    struct Booking {
        address payable customer;
        address payable driver;
        uint256 amount;
        bool settled;
    }

    mapping(uint256 => Booking) public bookings;
    mapping(address => uint256) public pendingWithdrawals;

    event BookingCancelled(
        uint256 indexed bookingId,
        address indexed customer,
        uint256 refundAmount
    );

    event PaymentReleased(
        uint256 indexed bookingId,
        address indexed driver,
        uint256 amount
    );

    function createBooking(uint256 bookingId, address payable driver) external payable {
        require(msg.value > 0, "Amount must be positive");
        bookings[bookingId] = Booking({
            customer: payable(msg.sender),
            driver: driver,
            amount: msg.value,
            settled: false
        });
    }

    /// @dev Broken: emits zero refund while paying the driver, and does not
    ///      mark `settled = true` so a subsequent release can double-pay.
    function cancelBooking(uint256 bookingId) external {
        Booking storage b = bookings[bookingId];
        require(b.amount > 0, "Nothing escrowed");

        pendingWithdrawals[b.driver] += b.amount;
        emit BookingCancelled(bookingId, b.customer, 0);
    }

    /// @dev Broken: allows settling an already-cancelled booking again.
    function releasePayment(uint256 bookingId) external {
        Booking storage b = bookings[bookingId];
        require(b.amount > 0, "Nothing escrowed");

        b.settled = true;
        pendingWithdrawals[b.driver] += b.amount;
        emit PaymentReleased(bookingId, b.driver, b.amount);
    }
}
