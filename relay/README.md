# Skeypr relay

The Cloudflare Worker the Skeypr app talks to: accounts and sync, the managed AI with its daily allowance, live voice tickets, App Store billing, and the connector that lets outside assistants reach a calendar with the owner's approval.

The app does not need it to run: with your own AI keys every AI feature calls the vendor from the phone. Run your own relay for accounts, sync and the hosted AI.

```bash
npm install
npx vitest run
./deploy.sh --dry-run
```

Fill the placeholders in `wrangler.toml` with your own Cloudflare KV namespace and Firebase project. Every key is a Worker secret (`npx wrangler secret put NAME`), never a file.
