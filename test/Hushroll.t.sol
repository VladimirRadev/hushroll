// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {ebool, euint64, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Hushroll} from "../src/Hushroll.sol";
import {MockConfidentialUSDC} from "./mocks/MockConfidentialUSDC.sol";

interface IACL {
    function isAllowed(bytes32 handle, address account) external view returns (bool);
}

contract HushrollTest is TestFhevm {
    // ACL of the local fhevm stack (ZamaConfig, chain 31337)
    IACL constant ACL = IACL(0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D);

    MockConfidentialUSDC cusdc;
    Hushroll payroll;
    Account employer;
    Account alice;
    Account bob;
    Account auditor;
    Account stranger;
    uint256 companyId;

    uint64 constant ALICE_SALARY = 4_200e6;
    uint64 constant BOB_SALARY = 3_100e6;
    uint64 constant STEP = 100e6; // Hushroll.THRESHOLD_STEP

    function setUp() public override {
        super.setUp();
        cusdc = new MockConfidentialUSDC();
        payroll = new Hushroll(IERC7984(address(cusdc)));
        employer = makeAccount("employer");
        alice = makeAccount("alice");
        bob = makeAccount("bob");
        auditor = makeAccount("auditor");
        stranger = makeAccount("stranger");

        vm.prank(employer.addr);
        companyId = payroll.createCompany("Acme Labs", auditor.addr);
    }

    // ---------------------------------------------------------------- helpers

    function _add(address employee, uint64 salary) internal {
        (externalEuint64 h, bytes memory p) = encryptUint64(salary, address(payroll), employer.addr);
        vm.prank(employer.addr);
        payroll.addEmployee(companyId, employee, h, p);
    }

    function _fundAndApprove(uint64 amount) internal {
        cusdc.mint(employer.addr, amount);
        vm.prank(employer.addr);
        cusdc.setOperator(address(payroll), uint48(block.timestamp + 30 days));
    }

    function _run() internal {
        vm.prank(employer.addr);
        payroll.runPayroll(companyId);
    }

    function _salary(address employee) internal view returns (euint64 s) {
        (, s,,) = payroll.employment(companyId, employee);
    }

    function _paid(address employee) internal view returns (euint64 p) {
        (,, p,) = payroll.employment(companyId, employee);
    }

    function _totals() internal view returns (euint64 total, euint64 lastRun) {
        (,,,,, total, lastRun) = payroll.company(companyId);
    }

    function _allowed(euint64 h, address who) internal view returns (bool) {
        return ACL.isAllowed(euint64.unwrap(h), who);
    }

    // ---------------------------------------------------------------- company

    function test_createCompany_setsEmployerAndAuditor() public view {
        (address emp, address aud, string memory name, uint64 runs,,,) = payroll.company(companyId);
        assertEq(emp, employer.addr);
        assertEq(aud, auditor.addr);
        assertEq(name, "Acme Labs");
        assertEq(runs, 0);
        assertEq(payroll.companyCount(), 1);
    }

    function test_company_unknownReverts() public {
        vm.expectRevert(Hushroll.UnknownCompany.selector);
        payroll.company(99);
    }

    function test_constructor_rejectsZeroToken() public {
        vm.expectRevert(Hushroll.ZeroAddress.selector);
        new Hushroll(IERC7984(address(0)));
    }

    // ---------------------------------------------------------------- salaries

    function test_addEmployee_salaryReadableByEmployerAndEmployeeOnly() public {
        _add(alice.addr, ALICE_SALARY);
        euint64 s = _salary(alice.addr);

        assertEq(decrypt(s, address(payroll), employer.key), ALICE_SALARY);
        assertEq(decrypt(s, address(payroll), alice.key), ALICE_SALARY);
        assertFalse(_allowed(s, auditor.addr), "auditor must not see a salary");
        assertFalse(_allowed(s, bob.addr), "colleague must not see a salary");
        assertFalse(_allowed(s, stranger.addr));
    }

    function test_addEmployee_onlyEmployer() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), stranger.addr);
        vm.prank(stranger.addr);
        vm.expectRevert(Hushroll.NotEmployer.selector);
        payroll.addEmployee(companyId, alice.addr, h, p);
    }

    function test_addEmployee_rejectsDuplicateAndZero() public {
        _add(alice.addr, ALICE_SALARY);
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), employer.addr);
        vm.startPrank(employer.addr);
        vm.expectRevert(Hushroll.AlreadyEmployed.selector);
        payroll.addEmployee(companyId, alice.addr, h, p);
        vm.expectRevert(Hushroll.ZeroAddress.selector);
        payroll.addEmployee(companyId, address(0), h, p);
        vm.stopPrank();
    }

    function test_addEmployee_capsStaff() public {
        for (uint256 i; i < payroll.MAX_EMPLOYEES(); ++i) {
            _add(address(uint160(0x1000 + i)), 1);
        }
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), employer.addr);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.TooManyEmployees.selector);
        payroll.addEmployee(companyId, alice.addr, h, p);
    }

    function test_addEmployee_rejectsProofFromAnotherUser() public {
        // An input encrypted by someone else cannot be replayed by the employer.
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), stranger.addr);
        vm.prank(employer.addr);
        vm.expectRevert();
        payroll.addEmployee(companyId, alice.addr, h, p);
    }

    function test_addEmployee_rejectsProofForAnotherContract() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(cusdc), employer.addr);
        vm.prank(employer.addr);
        vm.expectRevert();
        payroll.addEmployee(companyId, alice.addr, h, p);
    }

    function test_updateSalary_replacesValue() public {
        _add(alice.addr, ALICE_SALARY);
        (externalEuint64 h, bytes memory p) = encryptUint64(5_000e6, address(payroll), employer.addr);
        vm.prank(employer.addr);
        payroll.updateSalary(companyId, alice.addr, h, p);
        assertEq(decrypt(_salary(alice.addr), address(payroll), alice.key), 5_000e6);
    }

    function test_updateSalary_unknownEmployeeReverts() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), employer.addr);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.NotEmployed.selector);
        payroll.updateSalary(companyId, alice.addr, h, p);
    }

    function test_removeEmployee_swapsAndPops() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _add(stranger.addr, 1);

        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, alice.addr);

        address[] memory staff = payroll.employees(companyId);
        assertEq(staff.length, 2);
        assertEq(staff[0], stranger.addr);
        assertEq(staff[1], bob.addr);

        // the moved entry still removes cleanly
        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, stranger.addr);
        staff = payroll.employees(companyId);
        assertEq(staff.length, 1);
        assertEq(staff[0], bob.addr);

        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.NotEmployed.selector);
        payroll.removeEmployee(companyId, alice.addr);
    }

    // ---------------------------------------------------------------- payroll

    function test_runPayroll_paysEverySalaryAndTotals() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(10_000e6);
        _run();

        assertEq(decrypt(cusdc.confidentialBalanceOf(alice.addr), address(cusdc), alice.key), ALICE_SALARY);
        assertEq(decrypt(cusdc.confidentialBalanceOf(bob.addr), address(cusdc), bob.key), BOB_SALARY);
        assertEq(
            decrypt(cusdc.confidentialBalanceOf(employer.addr), address(cusdc), employer.key),
            10_000e6 - ALICE_SALARY - BOB_SALARY
        );
        assertEq(decrypt(_paid(alice.addr), address(payroll), alice.key), ALICE_SALARY);

        (euint64 total, euint64 lastRun) = _totals();
        assertEq(decrypt(total, address(payroll), auditor.key), ALICE_SALARY + BOB_SALARY);
        assertEq(decrypt(lastRun, address(payroll), employer.key), ALICE_SALARY + BOB_SALARY);
        assertFalse(_allowed(total, alice.addr), "employee must not see company totals");

        (,,, uint64 runs, uint64 lastRunAt,,) = payroll.company(companyId);
        assertEq(runs, 1);
        assertEq(lastRunAt, block.timestamp);
    }

    function test_runPayroll_accumulatesAcrossRuns() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(3 * (ALICE_SALARY + BOB_SALARY));
        _run();
        _run();
        (euint64 total, euint64 lastRun) = _totals();
        assertEq(decrypt(total, address(payroll), auditor.key), 2 * (ALICE_SALARY + BOB_SALARY));
        assertEq(decrypt(lastRun, address(payroll), auditor.key), ALICE_SALARY + BOB_SALARY);
        assertEq(decrypt(_paid(alice.addr), address(payroll), alice.key), 2 * ALICE_SALARY);
    }

    function test_runPayroll_underfundedPaysZeroAndCountsTruth() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(ALICE_SALARY); // enough for Alice only
        _run();

        assertEq(decrypt(_paid(alice.addr), address(payroll), alice.key), ALICE_SALARY);
        assertEq(decrypt(_paid(bob.addr), address(payroll), bob.key), 0, "bob got nothing and sees it");
        (euint64 total,) = _totals();
        assertEq(decrypt(total, address(payroll), auditor.key), ALICE_SALARY, "totals count real transfers");
    }

    function test_runPayroll_withoutOperatorReverts() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        cusdc.mint(employer.addr, ALICE_SALARY);
        vm.prank(employer.addr);
        vm.expectRevert();
        payroll.runPayroll(companyId);
    }

    function test_runPayroll_onlyEmployerAndNeedsTwoStaff() public {
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.TooFewEmployees.selector);
        payroll.runPayroll(companyId);

        // one person's run total would be that person's salary, readable by the auditor
        _add(alice.addr, ALICE_SALARY);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.TooFewEmployees.selector);
        payroll.runPayroll(companyId);

        _add(bob.addr, BOB_SALARY);
        vm.prank(stranger.addr);
        vm.expectRevert(Hushroll.NotEmployer.selector);
        payroll.runPayroll(companyId);
    }

    function test_runPayroll_skipsRemovedEmployee() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _add(stranger.addr, 1e6);
        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, bob.addr);
        _fundAndApprove(10_000e6);
        _run();
        (euint64 total,) = _totals();
        assertEq(decrypt(total, address(payroll), auditor.key), ALICE_SALARY + 1e6);
    }

    function test_runPayroll_maxStaffFitsGas() public {
        uint256 n = payroll.MAX_EMPLOYEES();
        for (uint256 i; i < n; ++i) {
            _add(address(uint160(0x1000 + i)), 1e6);
        }
        _fundAndApprove(uint64(n) * 1e6);
        resetHCU();
        uint256 g = gasleft();
        _run();
        uint256 used = g - gasleft();
        FhevmHCUMeter memory hcu = lastHCU();
        emit log_named_uint("gas for a full payroll run", used);
        emit log_named_uint("HCU per tx", hcu.transaction);
        emit log_named_uint("HCU depth", hcu.maxHandle);
        assertLt(used, 16_777_216, "EIP-7825 tx cap; mock gas is low, Sepolia measured 16.0M");
        assertLe(hcu.transaction, 20_000_000, "per-transaction HCU cap");
        assertLe(hcu.maxHandle, 5_000_000, "HCU depth cap");
    }

    // ---------------------------------------------------------------- auditor

    function test_setAuditor_grantsExistingTotals() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(ALICE_SALARY + BOB_SALARY);
        _run();

        vm.prank(employer.addr);
        payroll.setAuditor(companyId, stranger.addr);
        (euint64 total,) = _totals();
        assertEq(decrypt(total, address(payroll), stranger.key), ALICE_SALARY + BOB_SALARY);
        assertFalse(_allowed(_salary(alice.addr), stranger.addr));
    }

    function test_setAuditor_onlyEmployer() public {
        vm.prank(stranger.addr);
        vm.expectRevert(Hushroll.NotEmployer.selector);
        payroll.setAuditor(companyId, stranger.addr);
    }

    // ---------------------------------------------------------------- income proofs

    /// Alice and Bob are added and paid once in full.
    function _payStaff() internal {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(ALICE_SALARY + BOB_SALARY);
        _run();
    }

    function _prove(Account memory who, uint64 threshold) internal returns (uint256 id, bool clear, bytes memory sig) {
        vm.prank(who.addr);
        id = payroll.requestIncomeProof(companyId, threshold);
        (clear, sig) = decryptPublicWithSignatures(payroll.incomeProof(id).encryptedResult);
    }

    function test_incomeProof_trueWhenSalaryMeetsThreshold() public {
        _payStaff();
        (uint256 id, bool clear, bytes memory sig) = _prove(alice, 4_000e6);
        assertTrue(clear);

        payroll.verifyIncomeProof(id, abi.encode(clear), sig); // anyone may relay it
        Hushroll.IncomeProof memory p = payroll.incomeProof(id);
        assertEq(p.employee, alice.addr);
        assertEq(p.companyId, companyId);
        assertEq(p.threshold, 4_000e6);
        assertTrue(p.meetsThreshold);
        assertEq(p.verifiedAt, block.timestamp);
    }

    function test_incomeProof_falseWhenBelowAndEqualCounts() public {
        _payStaff();
        (uint256 id, bool clear, bytes memory sig) = _prove(alice, ALICE_SALARY + STEP);
        assertFalse(clear);
        payroll.verifyIncomeProof(id, abi.encode(clear), sig);
        assertFalse(payroll.incomeProof(id).meetsThreshold);

        vm.warp(block.timestamp + 1 days);
        (id, clear,) = _prove(alice, ALICE_SALARY);
        assertTrue(clear, "payment equal to threshold passes");
    }

    function test_incomeProof_neverRevealsSalary() public {
        _payStaff();
        (uint256 id,,) = _prove(alice, STEP);
        assertFalse(_allowed(_salary(alice.addr), stranger.addr));
        assertTrue(ACL.isAllowed(ebool.unwrap(payroll.incomeProof(id).encryptedResult), address(payroll)));
    }

    function test_incomeProof_rejectsForgedResult() public {
        _payStaff();
        (uint256 id, bool clear, bytes memory sig) = _prove(alice, ALICE_SALARY + STEP);
        assertFalse(clear);
        vm.expectRevert();
        payroll.verifyIncomeProof(id, abi.encode(true), sig);
    }

    function test_incomeProof_verifyOnceAndKnownIdOnly() public {
        _payStaff();
        (uint256 id, bool clear, bytes memory sig) = _prove(alice, STEP);
        payroll.verifyIncomeProof(id, abi.encode(clear), sig);
        vm.expectRevert(Hushroll.AlreadyVerified.selector);
        payroll.verifyIncomeProof(id, abi.encode(clear), sig);
        vm.expectRevert(Hushroll.UnknownProof.selector);
        payroll.verifyIncomeProof(id + 1, abi.encode(clear), sig);
    }

    function test_incomeProof_cooldownLimitsBinarySearch() public {
        _payStaff();
        _prove(alice, STEP);
        vm.prank(alice.addr);
        vm.expectRevert(abi.encodeWithSelector(Hushroll.ProofCooldown.selector, block.timestamp + 1 days));
        payroll.requestIncomeProof(companyId, 2 * STEP);

        vm.warp(block.timestamp + 1 days);
        _prove(alice, 2 * STEP);
    }

    function test_incomeProof_onlyActiveEmployee() public {
        vm.prank(stranger.addr);
        vm.expectRevert(Hushroll.NotEmployed.selector);
        payroll.requestIncomeProof(companyId, STEP);

        _payStaff();
        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, alice.addr);
        vm.prank(alice.addr);
        vm.expectRevert(Hushroll.NotEmployed.selector);
        payroll.requestIncomeProof(companyId, STEP);
    }

    // ---------------------------------------------------------------- audit regressions

    function test_incomeProof_needsAPaidRun() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        vm.prank(alice.addr);
        vm.expectRevert(Hushroll.NotPaidYet.selector);
        payroll.requestIncomeProof(companyId, STEP);
    }

    function test_incomeProof_countsPaymentNotTypedSalary() public {
        _add(alice.addr, ALICE_SALARY);
        _add(bob.addr, BOB_SALARY);
        _fundAndApprove(ALICE_SALARY); // Bob is paid 0
        _run();
        (, bool clear,) = _prove(bob, STEP);
        assertFalse(clear, "an unpaid salary proves nothing");
        (, clear,) = _prove(alice, ALICE_SALARY);
        assertTrue(clear);
    }

    function test_incomeProof_raiseWithoutPaymentDoesNotCount() public {
        _payStaff();
        (externalEuint64 h, bytes memory p) = encryptUint64(9_000e6, address(payroll), employer.addr);
        vm.prank(employer.addr);
        payroll.updateSalary(companyId, alice.addr, h, p);
        (, bool clear,) = _prove(alice, 9_000e6);
        assertFalse(clear, "a typed raise is not income until it is paid");
    }

    function test_incomeProof_rehiredEmployeeStartsUnpaid() public {
        _payStaff();
        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, alice.addr);
        _add(alice.addr, ALICE_SALARY);
        vm.prank(alice.addr);
        vm.expectRevert(Hushroll.NotPaidYet.selector);
        payroll.requestIncomeProof(companyId, STEP);
    }

    function test_setAuditor_formerAuditorMissesLaterRuns() public {
        _payStaff();
        vm.prank(employer.addr);
        payroll.setAuditor(companyId, stranger.addr);
        _fundAndApprove(ALICE_SALARY + BOB_SALARY);
        _run();
        (euint64 total, euint64 lastRun) = _totals();
        assertFalse(_allowed(total, auditor.addr));
        assertFalse(_allowed(lastRun, auditor.addr));
        assertTrue(_allowed(lastRun, stranger.addr));
    }

    function test_auditor_cannotBeOnStaff() public {
        // the auditor could subtract its own pay from a 2-person total
        (externalEuint64 h, bytes memory p) = encryptUint64(BOB_SALARY, address(payroll), employer.addr);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.AuditorIsEmployee.selector);
        payroll.addEmployee(companyId, auditor.addr, h, p);

        _add(alice.addr, ALICE_SALARY);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.AuditorIsEmployee.selector);
        payroll.setAuditor(companyId, alice.addr);
    }

    function test_runPayroll_revertsWhenRemovalsLeaveOne() public {
        _payStaff();
        vm.prank(employer.addr);
        payroll.removeEmployee(companyId, bob.addr);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.TooFewEmployees.selector);
        payroll.runPayroll(companyId);
    }

    function test_incomeProof_thresholdMustBeRound() public {
        _payStaff();
        vm.prank(alice.addr);
        vm.expectRevert(Hushroll.ThresholdNotRound.selector);
        payroll.requestIncomeProof(companyId, 4_150e6);
    }

    function test_addEmployee_rejectsEmployerAsEmployee() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(payroll), employer.addr);
        vm.prank(employer.addr);
        vm.expectRevert(Hushroll.EmployerIsEmployee.selector);
        payroll.addEmployee(companyId, employer.addr, h, p);
    }

    function test_addEmployee_rejectsEmptyInputProof() public {
        _payStaff();
        // the employer may read the run total, but must not re-import it as a salary
        (, euint64 lastRun) = _totals();
        externalEuint64 h = externalEuint64.wrap(euint64.unwrap(lastRun));
        vm.startPrank(employer.addr);
        vm.expectRevert(Hushroll.EmptyInputProof.selector);
        payroll.addEmployee(companyId, stranger.addr, h, "");
        vm.expectRevert(Hushroll.EmptyInputProof.selector);
        payroll.updateSalary(companyId, alice.addr, h, "");
        vm.stopPrank();
    }
}
