// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title Hushroll: confidential payroll on an ERC-7984 token
/// @notice Salaries, payments and payroll totals stay encrypted on-chain.
///         - Each salary is readable only by its employer and its employee.
///         - The auditor reads company totals, never a single salary: a run needs at least
///           MIN_EMPLOYEES people. The change between two run totals still shows the pay of whoever
///           joined, left or got a raise in between; the staff events that cause it are public.
///         - An employee can publish a verifiable yes/no "my last payment >= X" proof for a lender,
///           without revealing the amount. It counts tokens the payroll really transferred, not
///           the salary the employer typed. The proof is a snapshot at `requestedAt`: a lender
///           also checks `employment(...).active` and who the employer is.
contract Hushroll is ZamaMultiChainConfig {
    /// @notice Upper bound so one payroll run fits a single transaction. Measured on Sepolia:
    ///         1.06M + 1.67M gas per employee (9 staff = 16.13M, under the 16.78M EIP-7825 tx cap;
    ///         10 staff = 17.81M is over it) and 0.92M HCU / 0.24M HCU depth per employee (Zama caps 20M / 5M per tx).
    uint256 public constant MAX_EMPLOYEES = 9;
    /// @notice A run total of one person would be that person's pay, readable by the auditor.
    ///         This counts listed staff: an underfunded run or a zero salary can still pay one person only.
    uint256 public constant MIN_EMPLOYEES = 2;
    /// @notice Income proof thresholds are whole multiples of 100 cUSDC (6 decimals), so all proofs of one
    ///         employee together reveal at most ~7 bits instead of pinning the salary to the cent.
    uint64 public constant THRESHOLD_STEP = 100e6;
    /// @notice Minimum time between two income proofs of the same employee in the same company.
    ///         Each proof leaks one bit about the pay; the cooldown slows a binary search, THRESHOLD_STEP caps it.
    uint256 public constant PROOF_COOLDOWN = 1 days;

    struct Company {
        address employer;
        address auditor;
        uint64 payRuns;
        uint64 lastRunAt;
        euint64 totalPaid; // all payments ever made by this company (employer + auditor)
        euint64 lastRunTotal; // payments of the latest run (employer + auditor)
        string name;
    }

    struct Employee {
        bool active;
        uint32 index; // position in the company's employee list
        uint64 lastProofAt;
        euint64 salary; // employer + employee
        euint64 paidTotal; // what this employee actually received (employer + employee)
        euint64 lastPaid; // what the latest run really transferred; backs the income proof
    }

    struct IncomeProof {
        address employee;
        uint64 companyId;
        uint64 threshold;
        uint64 requestedAt;
        uint64 verifiedAt; // 0 until the decryption is verified on-chain
        bool meetsThreshold;
        ebool encryptedResult;
    }

    IERC7984 public immutable token;

    uint64 public companyCount;
    uint256 public proofCount;

    mapping(uint256 companyId => Company) private _companies;
    mapping(uint256 companyId => address[]) private _staff;
    mapping(uint256 companyId => mapping(address employee => Employee)) private _employees;
    mapping(uint256 proofId => IncomeProof) private _proofs;

    event CompanyCreated(uint256 indexed companyId, address indexed employer, address indexed auditor, string name);
    event AuditorChanged(uint256 indexed companyId, address indexed auditor);
    event EmployeeAdded(uint256 indexed companyId, address indexed employee);
    event SalaryUpdated(uint256 indexed companyId, address indexed employee);
    event EmployeeRemoved(uint256 indexed companyId, address indexed employee);
    event PayrollRun(uint256 indexed companyId, uint256 indexed run, uint256 employees);
    event IncomeProofRequested(
        uint256 indexed proofId, uint256 indexed companyId, address indexed employee, uint64 threshold, bytes32 handle
    );
    event IncomeProofVerified(uint256 indexed proofId, bool meetsThreshold);

    error NotEmployer();
    error UnknownCompany();
    error ZeroAddress();
    error AlreadyEmployed();
    error NotEmployed();
    error TooManyEmployees();
    error TooFewEmployees();
    error EmployerIsEmployee();
    error AuditorIsEmployee();
    error ThresholdNotRound();
    error EmptyInputProof();
    error NotPaidYet();
    error ProofCooldown(uint256 availableAt);
    error UnknownProof();
    error AlreadyVerified();

    constructor(IERC7984 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    modifier onlyEmployer(uint256 companyId) {
        if (_companies[companyId].employer != msg.sender) revert NotEmployer();
        _;
    }

    // ------------------------------------------------------------------ employer

    /// @notice Registers a company; the caller becomes its employer.
    /// @param auditor may be address(0) when the company has no auditor yet.
    function createCompany(string calldata name, address auditor) external returns (uint256 companyId) {
        companyId = ++companyCount;
        Company storage c = _companies[companyId];
        c.employer = msg.sender;
        c.auditor = auditor;
        c.name = name;
        emit CompanyCreated(companyId, msg.sender, auditor, name);
    }

    /// @notice Sets a new auditor and grants it the current totals.
    ///         A former auditor keeps access to the totals it was already granted, not to later ones.
    function setAuditor(uint256 companyId, address auditor) external onlyEmployer(companyId) {
        Company storage c = _companies[companyId];
        // an auditor on the staff could subtract its own pay from a 2-person total
        if (_employees[companyId][auditor].active) revert AuditorIsEmployee();
        c.auditor = auditor;
        if (auditor != address(0) && c.payRuns > 0) {
            FHE.allow(c.totalPaid, auditor);
            FHE.allow(c.lastRunTotal, auditor);
        }
        emit AuditorChanged(companyId, auditor);
    }

    /// @notice Adds an employee with an encrypted salary (per pay run, in token base units).
    function addEmployee(uint256 companyId, address employee, externalEuint64 salary, bytes calldata inputProof)
        external
        onlyEmployer(companyId)
    {
        if (employee == address(0)) revert ZeroAddress();
        if (employee == msg.sender) revert EmployerIsEmployee();
        if (employee == _companies[companyId].auditor) revert AuditorIsEmployee();
        Employee storage e = _employees[companyId][employee];
        if (e.active) revert AlreadyEmployed();
        address[] storage staff = _staff[companyId];
        if (staff.length >= MAX_EMPLOYEES) revert TooManyEmployees();

        e.active = true;
        e.index = uint32(staff.length);
        staff.push(employee);
        e.lastPaid = euint64.wrap(0); // a re-hired employee proves only new payments
        _setSalary(e, employee, _input(salary, inputProof));
        emit EmployeeAdded(companyId, employee);
    }

    /// @notice Replaces an employee's encrypted salary.
    function updateSalary(uint256 companyId, address employee, externalEuint64 salary, bytes calldata inputProof)
        external
        onlyEmployer(companyId)
    {
        Employee storage e = _employees[companyId][employee];
        if (!e.active) revert NotEmployed();
        _setSalary(e, employee, _input(salary, inputProof));
        emit SalaryUpdated(companyId, employee);
    }

    /// @notice Removes an employee from future pay runs. Their payment history stays readable to them.
    function removeEmployee(uint256 companyId, address employee) external onlyEmployer(companyId) {
        Employee storage e = _employees[companyId][employee];
        if (!e.active) revert NotEmployed();
        address[] storage staff = _staff[companyId];
        address last = staff[staff.length - 1];
        staff[e.index] = last;
        _employees[companyId][last].index = e.index;
        staff.pop();
        e.active = false;
        emit EmployeeRemoved(companyId, employee);
    }

    /// @notice Pays every employee their encrypted salary in one transaction.
    /// @dev The employer must first call `token.setOperator(address(this), until)`.
    ///      ERC-7984 never reverts on a low balance: it transfers 0 instead. So the contract counts
    ///      what was really transferred, and each employee sees their true received amount.
    function runPayroll(uint256 companyId) external onlyEmployer(companyId) {
        address[] storage staff = _staff[companyId];
        uint256 n = staff.length;
        if (n < MIN_EMPLOYEES) revert TooFewEmployees();
        Company storage c = _companies[companyId];
        address employer = c.employer;

        euint64 runTotal = FHE.asEuint64(0);
        for (uint256 i; i < n; ++i) {
            address employee = staff[i];
            Employee storage e = _employees[companyId][employee];
            FHE.allowTransient(e.salary, address(token));
            euint64 sent = token.confidentialTransferFrom(employer, employee, e.salary);
            e.lastPaid = sent; // the token already lets the employer and the employee read it
            FHE.allowThis(sent);

            e.paidTotal = FHE.add(e.paidTotal, sent);
            FHE.allowThis(e.paidTotal);
            FHE.allow(e.paidTotal, employee);
            FHE.allow(e.paidTotal, employer);

            runTotal = FHE.add(runTotal, sent);
        }

        c.lastRunTotal = runTotal;
        c.totalPaid = FHE.add(c.totalPaid, runTotal);
        c.payRuns += 1;
        c.lastRunAt = uint64(block.timestamp);
        _grantTotals(c);
        emit PayrollRun(companyId, c.payRuns, n);
    }

    // ------------------------------------------------------------------ employee

    /// @notice Starts a proof that the caller's last payment from this company is at least `threshold`.
    ///         Only the encrypted yes/no result becomes public, never the amount.
    ///         Anyone may then fetch the decryption from the Zama relayer and call `verifyIncomeProof`.
    function requestIncomeProof(uint256 companyId, uint64 threshold) external returns (uint256 proofId) {
        Employee storage e = _employees[companyId][msg.sender];
        if (!e.active) revert NotEmployed();
        if (threshold % THRESHOLD_STEP != 0) revert ThresholdNotRound();
        if (!FHE.isInitialized(e.lastPaid)) revert NotPaidYet();
        uint256 availableAt = e.lastProofAt == 0 ? 0 : uint256(e.lastProofAt) + PROOF_COOLDOWN;
        if (block.timestamp < availableAt) revert ProofCooldown(availableAt);
        e.lastProofAt = uint64(block.timestamp);

        ebool meets = FHE.ge(e.lastPaid, threshold);
        FHE.allowThis(meets);
        FHE.makePubliclyDecryptable(meets);

        proofId = ++proofCount;
        _proofs[proofId] = IncomeProof({
            employee: msg.sender,
            companyId: uint64(companyId),
            threshold: threshold,
            requestedAt: uint64(block.timestamp),
            verifiedAt: 0,
            meetsThreshold: false,
            encryptedResult: meets
        });
        emit IncomeProofRequested(proofId, companyId, msg.sender, threshold, ebool.unwrap(meets));
    }

    /// @notice Stores the decrypted result after checking the Zama KMS signatures on-chain.
    /// @param cleartexts abi.encode(bool) as returned by the relayer's public decryption.
    function verifyIncomeProof(uint256 proofId, bytes calldata cleartexts, bytes calldata decryptionProof) external {
        IncomeProof storage p = _proofs[proofId];
        if (p.employee == address(0)) revert UnknownProof();
        if (p.verifiedAt != 0) revert AlreadyVerified();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = ebool.unwrap(p.encryptedResult);
        FHE.checkSignatures(handles, cleartexts, decryptionProof);

        p.meetsThreshold = abi.decode(cleartexts, (bool));
        p.verifiedAt = uint64(block.timestamp);
        emit IncomeProofVerified(proofId, p.meetsThreshold);
    }

    // ------------------------------------------------------------------ views

    function company(uint256 companyId)
        external
        view
        returns (
            address employer,
            address auditor,
            string memory name,
            uint64 payRuns,
            uint64 lastRunAt,
            euint64 totalPaid,
            euint64 lastRunTotal
        )
    {
        Company storage c = _companies[companyId];
        if (c.employer == address(0)) revert UnknownCompany();
        return (c.employer, c.auditor, c.name, c.payRuns, c.lastRunAt, c.totalPaid, c.lastRunTotal);
    }

    function employees(uint256 companyId) external view returns (address[] memory) {
        return _staff[companyId];
    }

    function employment(uint256 companyId, address employee)
        external
        view
        returns (bool active, euint64 salary, euint64 paidTotal, uint64 lastProofAt)
    {
        Employee storage e = _employees[companyId][employee];
        return (e.active, e.salary, e.paidTotal, e.lastProofAt);
    }

    /// @notice What a lender reads: who proved what, when, and the verified answer.
    function incomeProof(uint256 proofId) external view returns (IncomeProof memory) {
        return _proofs[proofId];
    }

    // ------------------------------------------------------------------ internal

    /// @dev An empty proof would let the employer import any handle it may read (e.g. a run total).
    function _input(externalEuint64 salary, bytes calldata inputProof) private returns (euint64) {
        if (inputProof.length == 0) revert EmptyInputProof();
        return FHE.fromExternal(salary, inputProof);
    }

    function _setSalary(Employee storage e, address employee, euint64 salary) private {
        e.salary = salary;
        FHE.allowThis(salary);
        FHE.allow(salary, msg.sender); // the employer
        FHE.allow(salary, employee);
    }

    function _grantTotals(Company storage c) private {
        FHE.allowThis(c.totalPaid);
        FHE.allowThis(c.lastRunTotal);
        FHE.allow(c.totalPaid, c.employer);
        FHE.allow(c.lastRunTotal, c.employer);
        if (c.auditor != address(0)) {
            FHE.allow(c.totalPaid, c.auditor);
            FHE.allow(c.lastRunTotal, c.auditor);
        }
    }
}
