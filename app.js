// ============================================================================
// VeriChain Frontend (Ethers.js v6 + Avalanche Fuji C-Chain + Core Wallet)
// ============================================================================

// Deployed CredentialRegistry contract on Avalanche Fuji C-Chain:
const DEFAULT_CONTRACT_ADDRESS = "0xea102350f6B146528360550Bb113e39947D9D272";

const FUJI_CHAIN_ID_HEX = "0xa869"; // 43113 in hex
const FUJI_RPC_URLS = [
  "https://api.avax-test.network/ext/bc/C/rpc",
  "https://avalanche-fuji-c-chain-rpc.publicnode.com"
];
const FUJI_RPC_URL = FUJI_RPC_URLS[0];
const FUJI_EXPLORER_BASE = "https://explorer-test.avax.network/c-chain";

const CONTRACT_ABI = [
  "function owner() view returns (address)",
  "function mintFee() view returns (uint256)",
  "function authorizedIssuers(address) view returns (bool authorized, string name)",
  "function authorizeIssuer(address issuer, string institutionName)",
  "function removeIssuer(address issuer)",
  "function setMintFee(uint256 newFeeWei)",
  "function withdrawFees()",
  "function transferOwnership(address newOwner)",
  "function issueCredential(address recipient, string title, string category, string docHash) payable returns (uint256)",
  "function batchIssueCredentials(address[] recipients, string[] titles, string[] categories, string[] docHashes) payable returns (uint256[])",
  "function revokeCredential(uint256 tokenId)",
  "function verifyCredential(uint256 tokenId) view returns (tuple(uint256 id, address recipient, address issuer, string issuerName, string title, string category, string docHash, uint256 issuedAt, bool revoked))",
  "function verifyByHash(string docHash) view returns (bool exists, uint256 tokenId, bool revoked)",
  "function getCredentialsByHolder(address holder) view returns (uint256[])",
  "function getStats() view returns (uint256 totalIssued, uint256 currentMintFee, uint256 totalFeesEarned, uint256 contractBalance)",
  "event CredentialIssued(uint256 indexed tokenId, address indexed recipient, address indexed issuer, string title, string docHash)"
];

// App state
const fujiNetwork = ethers.Network.from(43113);
let activeRpcIndex = 0;
let readProvider = new ethers.JsonRpcProvider(FUJI_RPC_URLS[0], fujiNetwork, { staticNetwork: fujiNetwork });
let discoveredProviders = [];
let browserProvider = null;
let signer = null;
let userAddress = null;
// Dev mode (?dev in the URL) re-enables the contract settings bar; normal visitors always use the hardcoded contract.
const IS_DEV = new URLSearchParams(window.location.search).has("dev");
let contractAddress = (IS_DEV && localStorage.getItem("verichain_contract_address")) || DEFAULT_CONTRACT_ADDRESS;
let currentMintFeeWei = 0n;
let selectedIssueFileHash = "";
let activeCertData = null;
const NAME_PACK_KEY = "verichain_name_pack_v2";

function getNamePack() {
  try {
    return JSON.parse(localStorage.getItem(NAME_PACK_KEY) || "{}");
  } catch (_) {
    return {};
  }
}

function saveNamePackEntry(tokenId, recipientName) {
  const pack = getNamePack();
  pack[String(tokenId)] = { recipientName: String(recipientName).trim() };
  localStorage.setItem(NAME_PACK_KEY, JSON.stringify(pack));
}

function getOffchainName(cred) {
  return getNamePack()[String(cred.id)]?.recipientName || "Name on file with issuer";
}

// Discover EIP-6963 wallets (lets us pick Core Wallet cleanly even if MetaMask is installed)
window.addEventListener("eip6963:announceProvider", (event) => {
  discoveredProviders.push(event.detail);
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

// DOM Helpers
const $ = (id) => document.getElementById(id);

function showBanner(message, isError = false) {
  const banner = $("statusBanner");
  banner.textContent = message;
  banner.classList.remove("hidden");
  banner.style.borderColor = isError ? "rgba(239,68,68,0.6)" : "rgba(34,197,94,0.5)";
  banner.style.color = isError ? "#fca5a5" : "#86efac";
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function makeQR(el, text, size) {
  try {
    new QRCode(el, { text, width: size, height: size });
  } catch (_) {
    el.textContent = "QR unavailable";
  }
}

function shortenAddr(addr) {
  if (!addr) return "";
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function assertValidContractAddress() {
  if (!ethers.isAddress(contractAddress)) {
    throw new Error("Please deploy CredentialRegistry.sol in Remix and load a valid contract address above.");
  }
}

function isNetworkFetchError(err) {
  const text = `${err?.message || ""} ${err?.shortMessage || ""} ${err?.info?.error?.message || ""}`;
  return /failed to fetch|network|fetch|econnrefused|timeout/i.test(text);
}

async function withReadFallback(fn) {
  assertValidContractAddress();

  // 1. If wallet is connected, try its provider first
  if (browserProvider) {
    try {
      return await fn(new ethers.Contract(contractAddress, CONTRACT_ABI, browserProvider));
    } catch (err) {
      if (!isNetworkFetchError(err)) throw err;
    }
  }

  // 2. Try public Fuji RPC endpoints in order
  let lastErr;
  for (let i = 0; i < FUJI_RPC_URLS.length; i++) {
    const idx = (activeRpcIndex + i) % FUJI_RPC_URLS.length;
    const provider =
      idx === activeRpcIndex
        ? readProvider
        : new ethers.JsonRpcProvider(FUJI_RPC_URLS[idx], fujiNetwork, { staticNetwork: fujiNetwork });
    try {
      const res = await fn(new ethers.Contract(contractAddress, CONTRACT_ABI, provider));
      activeRpcIndex = idx;
      readProvider = provider;
      return res;
    } catch (err) {
      lastErr = err;
      if (!isNetworkFetchError(err)) throw err;
    }
  }
  throw lastErr;
}

function getWriteContract() {
  if (!signer) {
    throw new Error("Please connect your Core Wallet first.");
  }
  if (!ethers.isAddress(contractAddress)) {
    throw new Error("Please load a valid deployed contract address above.");
  }
  return new ethers.Contract(contractAddress, CONTRACT_ABI, signer);
}

async function computeSha256Hex(arrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", arrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Text(text) {
  const enc = new TextEncoder().encode(text);
  return computeSha256Hex(enc.buffer);
}

// Prefer Core Wallet if multiple wallets exist
function pickWalletProvider() {
  const core6963 = discoveredProviders.find((p) =>
    p.info?.name?.toLowerCase().includes("core")
  );
  if (core6963) return core6963.provider;
  if (window.avalanche) return window.avalanche;
  if (window.ethereum) return window.ethereum;
  return null;
}

async function ensureFujiNetwork(rawProvider) {
  const chainId = await rawProvider.request({ method: "eth_chainId" });
  if (chainId?.toLowerCase() === FUJI_CHAIN_ID_HEX) return;

  try {
    await rawProvider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: FUJI_CHAIN_ID_HEX }]
    });
  } catch (err) {
    // 4902 = chain not added yet
    if (err.code === 4902) {
      await rawProvider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: FUJI_CHAIN_ID_HEX,
            chainName: "Avalanche Fuji C-Chain",
            nativeCurrency: { name: "Avalanche", symbol: "AVAX", decimals: 18 },
            rpcUrls: [FUJI_RPC_URL],
            blockExplorerUrls: [FUJI_EXPLORER_BASE]
          }
        ]
      });
    } else {
      throw err;
    }
  }
}

async function connectWallet() {
  try {
    const rawProvider = pickWalletProvider();
    if (!rawProvider) {
      showBanner("No wallet found. Install Core Wallet (core.app) and refresh the page.", true);
      return;
    }

    await rawProvider.request({ method: "eth_requestAccounts" });
    await ensureFujiNetwork(rawProvider);

    browserProvider = new ethers.BrowserProvider(rawProvider);
    signer = await browserProvider.getSigner();
    userAddress = await signer.getAddress();

    $("connectWalletBtn").textContent = shortenAddr(userAddress);
    $("connectWalletBtn").classList.replace("btn-primary","btn-secondary");
    $("networkBadge").textContent = "Connected · Fuji";
    $("networkBadge").className = "pill pill-ok";

    if (!$("holderAddressInput").value) {
      $("holderAddressInput").value = userAddress;
    }

    showBanner(`Connected wallet ${userAddress} on Avalanche Fuji Testnet.`);
    await refreshDashboard();
  } catch (err) {
    showBanner(`Wallet connection failed: ${err.shortMessage || err.message}`, true);
  }
}

async function refreshDashboard() {
  $("contractAddressInput").value = contractAddress;
  if (ethers.isAddress(contractAddress)) {
    const explorerUrl = `${FUJI_EXPLORER_BASE}/address/${contractAddress}`;
    $("explorerContractLink").href = explorerUrl;
    $("footerExplorerLink").href = explorerUrl;
  } else {
    $("statIssued").textContent = "—";
    $("statFee").textContent = "—";
    $("statRevenue").textContent = "—";
    $("treasuryBalance").textContent = "—";
    return;
  }

  try {
    const [totalIssued, feeWei, totalEarned, balance] = await withReadFallback((c) => c.getStats());
    currentMintFeeWei = feeWei;

    const feeAvax = ethers.formatEther(feeWei);
    $("statIssued").textContent = totalIssued.toString();
    $("statFee").textContent = `${feeAvax} AVAX`;
    $("statRevenue").textContent = `${ethers.formatEther(totalEarned)} AVAX`;
    $("treasuryBalance").textContent = `${ethers.formatEther(balance)} AVAX`;
    $("issueFeeNote").textContent = `Issue fee: ${feeAvax} AVAX, plus network gas.`;

    if (userAddress) {
      const [ownerAddr, issuerInfo] = await withReadFallback((c) =>
        Promise.all([c.owner(), c.authorizedIssuers(userAddress)])
      );
      const roles = [];
      if (ownerAddr.toLowerCase() === userAddress.toLowerCase()) roles.push("Owner");
      if (issuerInfo.authorized) roles.push(`Issuer (${issuerInfo.name})`);
      $("statRole").textContent = roles.length ? roles.join(" · ") : "Student or verifier";
    }
  } catch (err) {
    let detail = err.shortMessage || err.message;
    if (err.code === "CALL_EXCEPTION") {
      try {
        const code = await readProvider.getCode(contractAddress);
        detail = !code || code === "0x"
          ? "No contract exists at this address on Avalanche Fuji. It was deployed on another network, or the address is wrong."
          : "A contract exists at this address, but it does not match the current CredentialRegistry.sol (getStats() is missing). Redeploy the latest contract in Remix and update DEFAULT_CONTRACT_ADDRESS in app.js.";
      } catch (_) {}
    }
    const hint = String(detail).includes("Failed to fetch")
      ? " (Check your internet/Wi-Fi or click 'Connect Core Wallet' to read through Core's RPC.)"
      : "";
    showBanner(`Could not read contract on Fuji: ${detail}${hint}`, true);
  }
}

function getVerifyUrl(tokenId) {
  return `${window.location.origin}${window.location.pathname}?id=${tokenId}`;
}

function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text).split(/\s+/);
  let line = "";
  let currentY = y;
  for (let i = 0; i < words.length; i++) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      ctx.fillText(line, x, currentY);
      line = words[i];
      currentY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) ctx.fillText(line, x, currentY);
  return currentY;
}

function openCertificateModal(cred) {
  activeCertData = cred;
  const offchainName = getOffchainName(cred);
  const issuedDate = new Date(Number(cred.issuedAt) * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric"
  });

  $("certIssuerName").textContent = cred.issuerName;
  $("certTokenBadge").textContent = `Token #${cred.id}`;
  $("certRecipientName").textContent = offchainName;
  $("certCredTitle").textContent = cred.title;
  $("certCategory").textContent = cred.category;
  $("certIssuedDate").textContent = issuedDate;
  $("certRecipientWallet").textContent = cred.recipient;
  $("certDocHash").textContent = cred.docHash;
  $("certContractAddr").textContent = contractAddress;

  const qrHost = $("certModalQr");
  qrHost.innerHTML = "";
  makeQR(qrHost, getVerifyUrl(cred.id), 108);

  $("certModal").classList.remove("hidden");
}

function closeCertificateModal() {
  $("certModal").classList.add("hidden");
}

function downloadCertificatePng(cred) {
  const offchainName = getOffchainName(cred);
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 1120;
  const ctx = canvas.getContext("2d");

  // Cream diploma background
  const bgGrad = ctx.createLinearGradient(0, 0, 1600, 1120);
  bgGrad.addColorStop(0, "#fffdf7");
  bgGrad.addColorStop(1, "#f3efe2");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, 1600, 1120);

  // Outer & inner frames
  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 8;
  ctx.strokeRect(42, 42, 1516, 1036);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  ctx.strokeRect(62, 62, 1476, 996);

  // Seal badge
  const sealGrad = ctx.createLinearGradient(100, 100, 184, 184);
  sealGrad.addColorStop(0, "#14b8a6");
  sealGrad.addColorStop(1, "#38bdf8");
  ctx.fillStyle = sealGrad;
  ctx.fillRect(104, 102, 82, 82);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 34px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("VC", 145, 155);

  // Institution & chain tag
  ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 32px system-ui, sans-serif";
  ctx.fillText(cred.issuerName, 208, 138);
  ctx.fillStyle = "#475569";
  ctx.font = "22px system-ui, sans-serif";
  ctx.fillText("Verified Soulbound Credential · Avalanche C-Chain (Fuji)", 208, 174);

  // Token pill
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(1280, 112, 210, 52);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 24px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`Token #${cred.id}`, 1385, 147);

  // Divider
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(104, 218);
  ctx.lineTo(1496, 218);
  ctx.stroke();

  // Body
  ctx.textAlign = "center";
  ctx.fillStyle = "#0f766e";
  ctx.font = "bold 24px system-ui, sans-serif";
  ctx.fillText("C E R T I F I C A T E   O F   C R E D E N T I A L", 800, 315);

  ctx.fillStyle = "#475569";
  ctx.font = "26px system-ui, sans-serif";
  ctx.fillText("This certifies that", 800, 382);

  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 66px Georgia, serif";
  const nameBottomY = wrapCanvasText(ctx, offchainName, 800, 470, 1280, 74);

  ctx.fillStyle = "#475569";
  ctx.font = "26px system-ui, sans-serif";
  ctx.fillText("has been awarded the verified credential", 800, nameBottomY + 62);

  ctx.fillStyle = "#1e293b";
  ctx.font = "bold 42px system-ui, sans-serif";
  const titleBottomY = wrapCanvasText(ctx, cred.title, 800, nameBottomY + 126, 1260, 52);

  ctx.fillStyle = "#115e59";
  ctx.font = "bold 22px system-ui, sans-serif";
  ctx.fillText(`[ ${cred.category.toUpperCase()} ]`, 800, titleBottomY + 56);

  // Footer divider
  ctx.strokeStyle = "#cbd5e1";
  ctx.beginPath();
  ctx.moveTo(104, 805);
  ctx.lineTo(1496, 805);
  ctx.stroke();

  // Metadata left
  const issuedDate = new Date(Number(cred.issuedAt) * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric"
  });
  ctx.textAlign = "left";
  ctx.fillStyle = "#334155";
  ctx.font = "22px ui-monospace, monospace";
  ctx.fillText(`Issued On : ${issuedDate}`, 104, 860);
  ctx.fillText(`Holder    : ${cred.recipient}`, 104, 902);
  ctx.fillText(`Contract  : ${contractAddress}`, 104, 944);
  ctx.fillText(`SHA-256   : ${String(cred.docHash).slice(0, 46)}...`, 104, 986);

  // QR code right
  const qrHost = $("certModalQr");
  const qrSource = qrHost.querySelector("canvas") || qrHost.querySelector("img");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(1288, 822, 200, 200);
  try {
    if (qrSource) ctx.drawImage(qrSource, 1300, 834, 176, 176);
  } catch (_) {}
  ctx.fillStyle = "#475569";
  ctx.font = "bold 18px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Scan to Verify On-Chain", 1388, 1045);

  const link = document.createElement("a");
  link.download = `VeriChain-Credential-${cred.id}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

function renderCredentialCard(cred, targetEl, allowRevoke = false) {
  const offchainName = getOffchainName(cred);
  const issuedDate = new Date(Number(cred.issuedAt) * 1000).toLocaleString();
  const statusPill = cred.revoked
    ? `<span class="pill pill-bad">REVOKED / INVALID</span>`
    : `<span class="pill pill-ok">VERIFIED ON AVALANCHE</span>`;

  const verifyUrl = getVerifyUrl(cred.id);

  const wrapper = document.createElement("div");
  wrapper.className = `result-box ${cred.revoked ? "invalid" : "valid"}`;
  wrapper.innerHTML = `
    <div class="cred-header">
      <div>
        <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
          <h3>#${cred.id} — ${escapeHtml(cred.title)}</h3>
          ${statusPill}
          <span class="pill pill-muted">Soulbound</span>
        </div>
        <p class="hint">Category: ${escapeHtml(cred.category)} · Issued: ${escapeHtml(issuedDate)}</p>
      </div>
      <div class="qr-wrap" data-qr></div>
    </div>
    <div class="cred-meta">
      <div><span>Recipient (off-chain name)</span><strong>${escapeHtml(offchainName)}</strong><div class="mono-small">${cred.recipient}</div></div>
      <div><span>Authorized Issuer</span><strong>${escapeHtml(cred.issuerName)}</strong><div class="mono-small">${cred.issuer}</div></div>
      <div><span>Document SHA-256 Hash</span><div class="mono-small">${escapeHtml(cred.docHash)}</div></div>
    </div>
    <div style="margin-top:0.85rem; display:flex; gap:0.5rem; flex-wrap:wrap;">
      ${!cred.revoked ? `<button type="button" class="btn btn-primary" data-download-cert>Download Certificate</button>` : ""}
      <a class="btn btn-ghost" href="${FUJI_EXPLORER_BASE}/address/${contractAddress}" target="_blank" rel="noopener">View Contract on Fuji Explorer ↗</a>
      <button type="button" class="btn btn-secondary" data-copy-link>Copy Verification Link</button>
      ${allowRevoke && !cred.revoked ? `<button type="button" class="btn btn-danger" data-revoke-id="${cred.id}">Revoke Credential</button>` : ""}
    </div>
  `;

  targetEl.appendChild(wrapper);

  // Render QR code pointing to verification URL
  makeQR(wrapper.querySelector("[data-qr]"), verifyUrl, 84);

  const downloadBtn = wrapper.querySelector("[data-download-cert]");
  if (downloadBtn) {
    downloadBtn.addEventListener("click", () => openCertificateModal(cred));
  }

  wrapper.querySelector("[data-copy-link]").addEventListener("click", async () => {
    await navigator.clipboard.writeText(verifyUrl);
    showBanner(`Copied verification link for Credential #${cred.id}`);
  });

  const revokeBtn = wrapper.querySelector("[data-revoke-id]");
  if (revokeBtn) {
    revokeBtn.addEventListener("click", async () => {
      try {
        const contract = getWriteContract();
        revokeBtn.disabled = true;
        revokeBtn.textContent = "Revoking...";
        const tx = await contract.revokeCredential(cred.id);
        await tx.wait();
        showBanner(`Credential #${cred.id} revoked on-chain.`);
        await verifyById(cred.id);
      } catch (err) {
        showBanner(`Revoke failed: ${err.shortMessage || err.message}`, true);
        revokeBtn.disabled = false;
        revokeBtn.textContent = "Revoke Credential";
      }
    });
  }
}

async function verifyById(tokenId) {
  const box = $("verifyResult");
  box.innerHTML = "";
  box.classList.remove("hidden", "valid", "invalid");

  try {
    const cred = await withReadFallback((c) => c.verifyCredential(BigInt(tokenId)));
    const canRevoke =
      userAddress &&
      (cred.issuer.toLowerCase() === userAddress.toLowerCase() ||
        (await withReadFallback((c) => c.owner())).toLowerCase() === userAddress.toLowerCase());
    renderCredentialCard(cred, box, canRevoke);
  } catch (err) {
    box.classList.add("invalid");
    box.innerHTML = `<strong>Verification Failed:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
}

async function handleVerifyFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const hash = await computeSha256Hex(buf);
  $("verifyFileHashPreview").textContent = `Computed SHA-256: ${hash}`;

  const box = $("verifyResult");
  box.innerHTML = "";
  box.classList.remove("hidden", "valid", "invalid");

  try {
    const [exists, tokenId] = await withReadFallback((c) => c.verifyByHash(hash));
    if (!exists) {
      box.classList.add("invalid");
      box.innerHTML = `<strong>TAMPERED OR UNREGISTERED FILE!</strong><p class="hint">No credential on Avalanche Fuji matches SHA-256 <code>${hash}</code>.</p>`;
      return;
    }
    await verifyById(tokenId);
  } catch (err) {
    box.classList.add("invalid");
    box.innerHTML = `<strong>Verification Error:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
}

async function handleIssueSubmit(e) {
  e.preventDefault();
  const box = $("issueResult");
  box.classList.add("hidden");

  try {
    const contract = getWriteContract();
    const recipient = $("recipientAddress").value.trim();
    const recipientName = $("recipientName").value.trim();
    const title = $("credTitle").value.trim();
    const category = $("credCategory").value;

    const docHash =
      selectedIssueFileHash ||
      (await sha256Text(`${recipient.toLowerCase()}|${recipientName}|${title}|${category}|${Date.now()}`));

    // Pre-flight checks: the public RPC returns readable revert reasons, whereas some wallets
    // only report "missing revert data" when a require() fails.
    if (!ethers.isAddress(recipient)) {
      throw new Error("Recipient wallet address is not a valid 0x... address.");
    }
    const code = await browserProvider.getCode(contractAddress);
    if (!code || code === "0x") {
      throw new Error("No contract found at this address on the network your wallet is using. Switch Core Wallet to Avalanche Fuji (Testnet Mode).");
    }
    const issuerInfo = await withReadFallback((c) => c.authorizedIssuers(userAddress));
    if (!issuerInfo.authorized) {
      throw new Error(`Wallet ${shortenAddr(userAddress)} is not an authorized issuer. Switch to the deployer wallet, or ask the platform owner to approve it under Admin settings.`);
    }
    const [hashExists, existingId] = await withReadFallback((c) => c.verifyByHash(docHash));
    if (hashExists) {
      throw new Error(`This exact certificate file is already registered as credential #${existingId}. Upload a different file, or clear the file field to auto-generate a unique hash.`);
    }
    const requiredFee = await withReadFallback((c) => c.mintFee());
    const walletBalance = await browserProvider.getBalance(userAddress);
    if (walletBalance < requiredFee) {
      throw new Error(`Not enough test AVAX: need more than ${ethers.formatEther(requiredFee)} AVAX plus gas. Get some from the Fuji faucet.`);
    }

    const btn = $("issueSubmitBtn");
    btn.disabled = true;
    btn.textContent = "Confirm in Core Wallet...";

    const feeToPay = await contract.mintFee();
    currentMintFeeWei = feeToPay;
    const tx = await contract.issueCredential(recipient, title, category, docHash, {
      value: feeToPay
    });
    btn.textContent = "Confirming on Fuji...";
    const receipt = await tx.wait();

    // Extract CredentialIssued tokenId from logs
    let mintedId = null;
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog(log);
        if (parsed?.name === "CredentialIssued") {
          mintedId = parsed.args.tokenId.toString();
        }
      } catch (_) {}
    }

    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `
      <strong>Credential Minted!</strong>
      <p class="hint">Token ID: <strong>#${mintedId ?? "Confirmed"}</strong> · SHA-256: <code>${docHash}</code></p>
      <div style="margin-top:0.6rem; display:flex; gap:0.5rem; flex-wrap:wrap;">
        ${mintedId ? `<button type="button" class="btn btn-primary" id="mintDownloadCertBtn">Download Certificate</button>` : ""}
        <a class="btn btn-ghost" href="${FUJI_EXPLORER_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">View Transaction on Fuji Explorer ↗</a>
        ${mintedId ? `<button type="button" class="btn btn-secondary" id="quickVerifyBtn">Verify #${mintedId} Now</button>` : ""}
      </div>
    `;

    if (mintedId) {
      saveNamePackEntry(mintedId, recipientName);
      $("mintDownloadCertBtn").addEventListener("click", async () => {
        try {
          const cred = await withReadFallback((c) => c.verifyCredential(BigInt(mintedId)));
          openCertificateModal(cred);
        } catch (err) {
          showBanner(`Could not load certificate #${mintedId}: ${err.shortMessage || err.message}`, true);
        }
      });
      $("quickVerifyBtn").addEventListener("click", () => {
        switchTab("verifyTab");
        $("verifyIdInput").value = mintedId;
        verifyById(mintedId);
      });
    }

    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Minting Failed:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  } finally {
    $("issueSubmitBtn").disabled = false;
    $("issueSubmitBtn").textContent = "Issue credential";
  }
}

async function loadHolderCredentials() {
  const list = $("holderCredentialsList");
  list.innerHTML = "";
  const holder = ($("holderAddressInput").value.trim() || userAddress || "").trim();
  if (!ethers.isAddress(holder)) {
    list.innerHTML = `<p class="hint">Enter a valid 0x... wallet address.</p>`;
    return;
  }

  try {
    const ids = await withReadFallback((c) => c.getCredentialsByHolder(holder));
    if (!ids.length) {
      list.innerHTML = `<p class="hint">No credentials found for ${escapeHtml(holder)}.</p>`;
      return;
    }
    for (const id of ids) {
      const cred = await withReadFallback((c) => c.verifyCredential(id));
      renderCredentialCard(cred, list, false);
    }
  } catch (err) {
    list.innerHTML = `<p class="hint">Error loading credentials: ${escapeHtml(err.shortMessage || err.message)}</p>`;
  }
}

function switchTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabId);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === tabId);
  });
}

function openTabFromHero(tabId) {
  switchTab(tabId);
  $(tabId).scrollIntoView({ behavior: "smooth", block: "start" });
}

// Event Listeners
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

$("heroVerifyBtn").addEventListener("click", () => openTabFromHero("verifyTab"));
$("heroIssueBtn").addEventListener("click", () => openTabFromHero("issueTab"));

$("connectWalletBtn").addEventListener("click", connectWallet);

$("saveContractBtn").addEventListener("click", async () => {
  const addr = $("contractAddressInput").value.trim();
  if (!ethers.isAddress(addr)) {
    showBanner("Invalid contract address. Copy the 0x... address from Remix Deploy.", true);
    return;
  }
  contractAddress = addr;
  localStorage.setItem("verichain_contract_address", addr);
  showBanner(`Loaded contract ${addr} on Avalanche Fuji.`);
  await refreshDashboard();
});

$("verifyIdBtn").addEventListener("click", () => {
  const id = $("verifyIdInput").value.trim();
  if (!id) return;
  verifyById(id);
});

$("verifyFileInput").addEventListener("change", (e) => handleVerifyFile(e.target.files[0]));

$("issueFileInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) {
    selectedIssueFileHash = "";
    $("issueHashPreview").textContent = "No file selected; metadata hash will be used.";
    return;
  }
  selectedIssueFileHash = await computeSha256Hex(await file.arrayBuffer());
  $("issueHashPreview").textContent = `File SHA-256 fingerprint ready: ${selectedIssueFileHash}`;
});

$("fillMyAddressBtn").addEventListener("click", () => {
  if (!userAddress) {
    showBanner("Connect Core Wallet first.", true);
    return;
  }
  $("recipientAddress").value = userAddress;
});

$("issueForm").addEventListener("submit", handleIssueSubmit);
$("loadHolderBtn").addEventListener("click", loadHolderCredentials);

let pendingBatchRows = [];

function parseCsv(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const cells = line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, ""));
    return cells;
  });
}

$("batchCsvInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  pendingBatchRows = [];
  if (!file) {
    $("batchPreview").textContent = "";
    return;
  }
  const rows = parseCsv(await file.text());
  const hasHeader = /recipient/i.test(rows[0]?.[0] || "") || /address/i.test(rows[0]?.[0] || "");
  pendingBatchRows = hasHeader ? rows.slice(1) : rows;
  pendingBatchRows = pendingBatchRows.filter((row) => row.length >= 5);
  $("batchPreview").textContent = `${pendingBatchRows.length} valid CSV row(s) ready.`;
});

$("batchIssueBtn").addEventListener("click", async () => {
  const box = $("issueResult");
  box.classList.add("hidden");
  if (!pendingBatchRows.length) {
    showBanner("Choose a CSV with at least one credential row.", true);
    return;
  }
  if (pendingBatchRows.length > 100) {
    showBanner("Batch minting is limited to 100 credentials.", true);
    return;
  }

  const recipients = [];
  const names = [];
  const titles = [];
  const categories = [];
  const docHashes = [];
  for (const row of pendingBatchRows) {
    const [recipient, name, title, category, docHash] = row;
    if (!ethers.isAddress(recipient) || !name || !title || !/^[a-fA-F0-9]{64}$/.test(docHash)) {
      showBanner("CSV rows require a valid wallet, name, title, and 64-character SHA-256 hash.", true);
      return;
    }
    recipients.push(recipient);
    names.push(name);
    titles.push(title);
    categories.push(category || "Other");
    docHashes.push(docHash.toLowerCase());
  }

  try {
    const contract = getWriteContract();
    const fee = await contract.mintFee();
    const totalFee = fee * BigInt(recipients.length);
    $("batchIssueBtn").disabled = true;
    $("batchIssueBtn").textContent = "Confirm Batch in Core Wallet...";
    const tx = await contract.batchIssueCredentials(recipients, titles, categories, docHashes, { value: totalFee });
    $("batchIssueBtn").textContent = "Confirming Batch on Fuji...";
    const receipt = await tx.wait();

    let mintedIds = [];
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog(log);
        if (parsed?.name === "CredentialIssued") mintedIds.push(parsed.args.tokenId.toString());
      } catch (_) {}
    }
    mintedIds.forEach((id, index) => saveNamePackEntry(id, names[index]));

    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Batch Minted ${mintedIds.length} Credential(s)!</strong><p class="hint">Token IDs: ${mintedIds.map((id) => `#${id}`).join(", ")}</p><a class="btn btn-ghost" href="${FUJI_EXPLORER_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">View Transaction ↗</a>`;
    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Batch Minting Failed:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  } finally {
    $("batchIssueBtn").disabled = false;
    $("batchIssueBtn").textContent = "Issue batch";
  }
});

$("downloadNamePackBtn").addEventListener("click", () => {
  const pack = getNamePack();
  const rows = [["tokenId", "recipientName"], ...Object.entries(pack).map(([tokenId, value]) => [tokenId, value.recipientName])];
  const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "verichain-submission-pack.csv";
  link.click();
  URL.revokeObjectURL(link.href);
  showBanner("Downloaded the off-chain names submission pack.");
});

$("authorizeIssuerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const box = $("adminResult");
  box.classList.add("hidden");
  try {
    const contract = getWriteContract();
    const tx = await contract.authorizeIssuer($("newIssuerAddr").value.trim(), $("newIssuerName").value.trim());
    await tx.wait();
    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Issuer Authorized!</strong> <a href="${FUJI_EXPLORER_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">View Tx ↗</a>`;
    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Error:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
});

$("transferOwnerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const box = $("adminResult");
  box.classList.add("hidden");
  try {
    const newOwner = $("newOwnerAddr").value.trim();
    if (!ethers.isAddress(newOwner)) throw new Error("Enter a valid new owner wallet address.");
    if (!window.confirm(`Transfer VeriChain platform ownership to ${newOwner}? This cannot be undone automatically.`)) return;
    const contract = getWriteContract();
    const tx = await contract.transferOwnership(newOwner);
    await tx.wait();
    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Platform Ownership Transferred!</strong> <a href="${FUJI_EXPLORER_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">View Tx ↗</a>`;
    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Ownership Transfer Failed:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
});

$("feeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const box = $("adminResult");
  box.classList.add("hidden");
  try {
    const contract = getWriteContract();
    const wei = ethers.parseEther($("newMintFeeInput").value.trim());
    const tx = await contract.setMintFee(wei);
    await tx.wait();
    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Mint Fee Updated!</strong>`;
    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Error:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
});

$("withdrawFeesBtn").addEventListener("click", async () => {
  const box = $("adminResult");
  box.classList.add("hidden");
  try {
    const contract = getWriteContract();
    const tx = await contract.withdrawFees();
    await tx.wait();
    box.className = "result-box valid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Protocol Fees Withdrawn!</strong> <a href="${FUJI_EXPLORER_BASE}/tx/${tx.hash}" target="_blank" rel="noopener">View Tx ↗</a>`;
    await refreshDashboard();
  } catch (err) {
    box.className = "result-box invalid";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Error:</strong> ${escapeHtml(err.shortMessage || err.message)}`;
  }
});

$("toggleConfigBtn").addEventListener("click", () => {
  $("configBar").classList.toggle("hidden");
});

$("downloadCertPngBtn").addEventListener("click", () => {
  if (activeCertData) downloadCertificatePng(activeCertData);
});

$("printCertPdfBtn").addEventListener("click", () => window.print());
$("closeCertModalBtn").addEventListener("click", closeCertificateModal);

$("certModal").addEventListener("click", (e) => {
  if (e.target.id === "certModal") closeCertificateModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("certModal").classList.contains("hidden")) {
    closeCertificateModal();
  }
});

// On Load: collapse dev config bar if default contract is configured, refresh stats, auto-verify ?id=
(async function init() {
  if (ethers.isAddress(DEFAULT_CONTRACT_ADDRESS) && !IS_DEV) {
    $("configBar").classList.add("hidden");
    $("devSettings").classList.add("hidden");
  }
  await refreshDashboard();
  const params = new URLSearchParams(window.location.search);
  const idParam = params.get("id");
  if (idParam && ethers.isAddress(contractAddress)) {
    $("verifyIdInput").value = idParam;
    await verifyById(idParam);
  }
})();