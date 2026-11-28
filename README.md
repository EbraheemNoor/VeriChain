# VeriChain

**Tamper-evident academic and event credentials on Avalanche.**

VeriChain is a prototype credential registry for universities, bootcamps, training providers and event organizers. Authorized issuers can issue non-transferable ERC-721 credentials; verifiers can inspect a credential record or compare the SHA-256 fingerprint of an original certificate file with the value registered on-chain.

> **Network:** Avalanche C-Chain Fuji Testnet  
> **Chain ID:** `43113`  
> **Contract address configured in the frontend:** `0xea102350f6B146528360550Bb113e39947D9D272`  
> **Status:** Hackathon prototype / testnet deployment. Not intended for production use.

## Features in the current frontend

- Core Wallet / injected EVM wallet connection using ethers.js v6.
- Fuji network detection and contract interaction.
- Issuer authorization and removal (subject to contract permissions).
- Credential issuance and CSV-based batch issuance.
- SHA-256 certificate fingerprinting in the browser.
- Verification by credential ID and by file fingerprint.
- Credential revocation and holder credential lookup.
- QR-code generation for verification links.
- Administrative views for contract statistics, mint fees and treasury operations.
- Responsive interface with a dark, black-and-crimson visual theme.

Some displayed recipient-name information is kept in the issuing browser's `localStorage`; it is not part of the on-chain credential record. QR codes encode verification URLs; this frontend does not provide an in-page camera QR scanner.

## Repository layout

```text
verichain/
├── index.html             # Frontend markup
├── style.css              # Styling and dark/crimson theme
├── app.js                 # Wallet, ethers.js and credential workflows
├── README.md
├── .gitignore
├── SECURITY.md
├── docs/
│   ├── ARCHITECTURE.md
│   └── DEMO.md
├── contracts/
│   └── README.md          # Notes on adding the verified Solidity source
└── assets/
    └── screenshots/      # Add project screenshots here
```

## Run locally

No frontend build step is required. From the repository root:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

Use `http://localhost:8000/?dev` to expose the development contract-address configuration bar, if supported by the current frontend. Wallet extensions generally need an `http://` or `https://` origin; opening the HTML file directly with `file://` may prevent provider injection.

## Network and contract

The frontend is configured for Avalanche Fuji C-Chain:

- Chain ID: `43113` (`0xa869`)
- RPC: `https://api.avax-test.network/ext/bc/C/rpc`
- Explorer: <https://testnet.snowtrace.io/>
- Contract address: `0xea102350f6B146528360550Bb113e39947D9D272`
- Contract interface: see the ABI declarations in `app.js`.

Confirm the address and deployed bytecode on the explorer before relying on this deployment. Testnet state and RPC availability can change. Use test AVAX only.

## Tech stack

- Solidity smart contract (deployed separately; source should be committed under `contracts/`)
- HTML, CSS and vanilla JavaScript
- ethers.js `6.13.4` (loaded from jsDelivr CDN)
- QRCode.js `1.0.0` (loaded from jsDelivr with a CDN fallback)
- Avalanche C-Chain Fuji Testnet
- Core Wallet / injected EVM wallet
- Remix IDE for contract compilation and deployment

## Smart contract source

The frontend and README supplied for this package contain the deployed contract address and ABI, but the original `CredentialRegistry.sol` source file was not among the supplied project files. The `contracts/README.md` explains what to add. **Before presenting this as a fully reproducible public repository, add the exact Solidity source used for the deployment** (not a newly reconstructed substitute), and include its compiler settings and deployment transaction hash.

## Security and privacy

- Never commit private keys, seed phrases, wallet exports, `.env` files, or API secrets.
- This is a testnet hackathon prototype. Do not use real funds or production credentials.
- A certificate hash proves that a file matches a previously registered hash; it does not independently prove that the issuer's original claims are true.
- Avoid putting sensitive personal data or certificate contents directly on a public blockchain. Public chain data is persistent.
- Review `SECURITY.md` before accepting real users or institutions.

## License

No license is included yet. Add a license only after deciding how you want others to use, modify and distribute this project.

## Acknowledgements

Built for the Avalanche blockchain hackathon under the **NFTs & Digital Ownership** and **Open Innovation** tracks.
