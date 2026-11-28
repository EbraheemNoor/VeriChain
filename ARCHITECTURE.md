# Architecture overview

```text
Issuer / Verifier browser
        |
        | HTML + CSS + JavaScript
        v
app.js -- ethers.js v6 -- injected wallet (Core / EVM wallet)
        |
        v
Avalanche C-Chain Fuji (chain ID 43113)
        |
        v
CredentialRegistry contract
```

## Issuance flow

1. An issuer connects an injected wallet and switches to Fuji.
2. The frontend hashes the selected certificate file with SHA-256.
3. The frontend calls the contract's credential issuance method, passing recipient and credential metadata plus the file fingerprint.
4. The transaction is signed by the wallet and recorded on Fuji.

## Verification flow

- **By ID:** The frontend asks the contract for the credential record and checks its status.
- **By file:** The frontend computes the uploaded file's SHA-256 fingerprint and asks the contract whether that fingerprint is registered and whether the credential has been revoked.
- **QR:** QR codes encode a verification URL. The user opens that URL in a browser to reach the relevant verification flow.

## Trust boundary and limitations

The chain records the issuer address, credential metadata and fingerprint according to the deployed contract. A hash comparison demonstrates file integrity relative to the registered fingerprint; it does not prove that the issuing institution is legitimate unless issuer authorization is correctly administered. The frontend's locally stored display-name helper is not authoritative on-chain data.
