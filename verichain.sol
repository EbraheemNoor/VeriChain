// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title VeriChain CredentialRegistry (Soulbound ERC-721)
 * @notice Tamper-proof, non-transferable academic & event credentials on Avalanche C-Chain.
 *
 * Guide for C++ / Python developers:
 * - `contract` is like a `class` deployed permanently on the blockchain.
 * - `struct` works just like a C++ struct.
 * - `mapping` works like a Python `dict` or C++ `unordered_map`.
 * - `msg.sender` is the wallet address calling the function.
 * - `msg.value` is the amount of AVAX (in wei, 1 AVAX = 10^18 wei) sent with the call.
 */
contract CredentialRegistry {
    // --- State Variables (stored permanently on-chain) ---
    address public owner;
    uint256 public mintFee;
    uint256 public totalFeesCollected;
    uint256 private _nextTokenId = 1;

    struct Institution {
        bool authorized;
        string name;
    }

    struct Credential {
        uint256 id;
        address recipient;
        address issuer;
        string issuerName;
        string recipientName;
        string title;
        string category;
        string docHash;     // SHA-256 hash of the certificate file or metadata
        uint256 issuedAt;
        bool revoked;
    }

    // Mappings (dictionaries)
    mapping(address => Institution) public authorizedIssuers;
    mapping(uint256 => Credential) private _credentials;
    mapping(address => uint256[]) private _holderCredentials;
    mapping(address => uint256) private _balances;
    mapping(bytes32 => uint256) private _hashToTokenId;

    // --- Events (searchable logs stored on Avalanche Explorer) ---
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event IssuerAuthorized(address indexed issuer, string institutionName);
    event IssuerRevoked(address indexed issuer);
    event CredentialIssued(
        uint256 indexed tokenId,
        address indexed recipient,
        address indexed issuer,
        string title,
        string docHash
    );
    event CredentialRevoked(uint256 indexed tokenId, address indexed revokedBy);
    event MintFeeUpdated(uint256 newFeeWei);
    event FeesWithdrawn(address indexed to, uint256 amountWei);

    // --- Access Control Modifiers ---
    modifier onlyOwner() {
        require(msg.sender == owner, "Only platform owner can call this");
        _;
    }

    modifier onlyAuthorizedIssuer() {
        require(authorizedIssuers[msg.sender].authorized, "Caller is not an authorized issuer");
        _;
    }

    // --- Constructor (runs once when deployed in Remix) ---
    constructor() {
        owner = msg.sender;
        mintFee = 0.001 ether; // 0.001 AVAX protocol fee per credential
        authorizedIssuers[msg.sender] = Institution({
            authorized: true,
            name: "GIKI / GDGoC Founding Issuer"
        });
        emit IssuerAuthorized(msg.sender, "GIKI / GDGoC Founding Issuer");
    }

    // --- Admin & Monetization Functions ---

    /// @notice Authorize a university, bootcamp, or organization to issue credentials.
    function authorizeIssuer(address issuer, string calldata institutionName) external onlyOwner {
        require(issuer != address(0), "Invalid issuer address");
        require(bytes(institutionName).length > 0, "Institution name required");
        authorizedIssuers[issuer] = Institution({
            authorized: true,
            name: institutionName
        });
        emit IssuerAuthorized(issuer, institutionName);
    }

    /// @notice Remove an institution's authorization.
    function removeIssuer(address issuer) external onlyOwner {
        require(issuer != owner, "Cannot remove owner");
        authorizedIssuers[issuer].authorized = false;
        emit IssuerRevoked(issuer);
    }

    /// @notice Update the B2B per-credential minting fee (in wei).
    function setMintFee(uint256 newFeeWei) external onlyOwner {
        mintFee = newFeeWei;
        emit MintFeeUpdated(newFeeWei);
    }

    /// @notice Withdraw accumulated protocol fees to the platform owner's wallet.
    function withdrawFees() external onlyOwner {
        uint256 balance = address(this).balance;
        require(balance > 0, "No fees available to withdraw");
        (bool sent, ) = payable(owner).call{value: balance}("");
        require(sent, "AVAX withdrawal failed");
        emit FeesWithdrawn(owner, balance);
    }

    // --- Core Credential Issuance & Verification ---

    /**
     * @notice Issue a non-transferable (Soulbound) credential NFT to a recipient.
     * @param recipient Wallet address of the student/graduate/participant.
     * @param recipientName Full name of the recipient.
     * @param title Credential title (e.g., "BASECAMP 2026 Winner").
     * @param category Category (e.g., "Degree", "Hackathon", "Course").
     * @param docHash SHA-256 fingerprint of the certificate PDF/image.
     */
    function issueCredential(
        address recipient,
        string calldata recipientName,
        string calldata title,
        string calldata category,
        string calldata docHash
    ) external payable onlyAuthorizedIssuer returns (uint256) {
        require(recipient != address(0), "Invalid recipient address");
        require(bytes(recipientName).length > 0, "Recipient name required");
        require(bytes(title).length > 0, "Credential title required");
        require(bytes(docHash).length > 0, "Document hash required");

        // Owner/founding demo issuer can still test with >= mintFee; collect fee from all issuers
        // (Or owner can set mintFee = 0 for free tier)
        require(msg.value >= mintFee, "Insufficient AVAX for protocol mint fee");

        bytes32 hashKey = keccak256(bytes(docHash));
        require(_hashToTokenId[hashKey] == 0, "A credential with this document hash already exists");

        uint256 tokenId = _nextTokenId;
        _nextTokenId += 1;

        _credentials[tokenId] = Credential({
            id: tokenId,
            recipient: recipient,
            issuer: msg.sender,
            issuerName: authorizedIssuers[msg.sender].name,
            recipientName: recipientName,
            title: title,
            category: category,
            docHash: docHash,
            issuedAt: block.timestamp,
            revoked: false
        });

        _holderCredentials[recipient].push(tokenId);
        _balances[recipient] += 1;
        _hashToTokenId[hashKey] = tokenId;
        totalFeesCollected += msg.value;

        emit Transfer(address(0), recipient, tokenId);
        emit CredentialIssued(tokenId, recipient, msg.sender, title, docHash);

        return tokenId;
    }

    /// @notice Revoke a credential if issued in error or found invalid.
    function revokeCredential(uint256 tokenId) external {
        Credential storage cred = _credentials[tokenId];
        require(cred.id != 0, "Credential does not exist");
        require(
            msg.sender == cred.issuer || msg.sender == owner,
            "Only original issuer or owner can revoke"
        );
        require(!cred.revoked, "Credential is already revoked");

        cred.revoked = true;
        emit CredentialRevoked(tokenId, msg.sender);
    }

    // --- Public Read / Verification Functions (Free, 0 Gas) ---

    function verifyCredential(uint256 tokenId) external view returns (Credential memory) {
        require(_credentials[tokenId].id != 0, "Credential does not exist");
        return _credentials[tokenId];
    }

    function verifyByHash(string calldata docHash)
        external
        view
        returns (bool exists, uint256 tokenId, bool revoked)
    {
        bytes32 hashKey = keccak256(bytes(docHash));
        tokenId = _hashToTokenId[hashKey];
        if (tokenId == 0) {
            return (false, 0, false);
        }
        return (true, tokenId, _credentials[tokenId].revoked);
    }

    function getCredentialsByHolder(address holder) external view returns (uint256[] memory) {
        return _holderCredentials[holder];
    }

    function getStats()
        external
        view
        returns (
            uint256 totalIssued,
            uint256 currentMintFee,
            uint256 totalFeesEarned,
            uint256 contractBalance
        )
    {
        return (_nextTokenId - 1, mintFee, totalFeesCollected, address(this).balance);
    }

    // --- Minimal ERC-721 + Soulbound Interface ---

    function name() external pure returns (string memory) {
        return "VeriChain Soulbound Credential";
    }

    function symbol() external pure returns (string memory) {
        return "VCRED";
    }

    function balanceOf(address account) external view returns (uint256) {
        require(account != address(0), "Zero address query");
        return _balances[account];
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        address holder = _credentials[tokenId].recipient;
        require(holder != address(0), "Token does not exist");
        return holder;
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        require(_credentials[tokenId].id != 0, "Token does not exist");
        return string.concat(
            "data:application/json;utf8,{\"name\":\"VeriChain Credential #",
            _toString(tokenId),
            "\",\"soulbound\":true}"
        );
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return
            interfaceId == 0x01ffc9a7 || // ERC165
            interfaceId == 0x80ac58cd || // ERC721
            interfaceId == 0x5b5e139f;   // ERC721Metadata
    }

    // Soulbound Locks: Credentials cannot be transferred, sold, or approved
    function approve(address, uint256) external pure {
        revert("Soulbound: credentials cannot be transferred");
    }

    function setApprovalForAll(address, bool) external pure {
        revert("Soulbound: credentials cannot be transferred");
    }

    function getApproved(uint256) external pure returns (address) {
        return address(0);
    }

    function isApprovedForAll(address, address) external pure returns (bool) {
        return false;
    }

    function transferFrom(address, address, uint256) external pure {
        revert("Soulbound: credentials cannot be transferred");
    }

    function safeTransferFrom(address, address, uint256) external pure {
        revert("Soulbound: credentials cannot be transferred");
    }

    function safeTransferFrom(address, address, uint256, bytes calldata) external pure {
        revert("Soulbound: credentials cannot be transferred");
    }

    // Internal uint256 -> string helper
    function _toString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits++;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buffer);
    }
}