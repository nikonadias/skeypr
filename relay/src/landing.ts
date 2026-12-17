/**
 * What a person sees when they open mcp.skeypr.com in a browser. Before this
 * the root answered {"error":"not_found"}, which Eli read as "a weird
 * JavaScript thing" (2026-10-31). The connector itself lives at /mcp and only
 * speaks JSON-RPC; this page says so, and where to go.
 */
export function landingHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Skeypr Connect</title>
<meta name="description" content="Point your AI assistant at your own Skeypr week and contacts. The connector endpoint is https://mcp.skeypr.com/mcp.">
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #000; color: #f2f2f2; font-family: Georgia, 'Times New Roman', serif; }
  main { max-width: 560px; margin: 0 auto; padding: 72px 20px 48px; }
  h1 { font-size: 34px; font-weight: 600; margin: 0 0 8px; letter-spacing: 0.01em; }
  p { font-size: 17px; line-height: 1.5; color: #c9c9c9; margin: 0 0 18px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 15px; background: #141414; border: 1px solid #262626; border-radius: 8px; padding: 10px 12px; display: block; color: #fff; word-break: break-all; }
  ol { padding-left: 20px; color: #c9c9c9; line-height: 1.6; font-size: 17px; }
  a { color: #4cd964; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .mark { width: 44px; height: 44px; margin-bottom: 28px; }
  .quiet { color: #8a8a8a; font-size: 14px; margin-top: 40px; }
</style>
</head>
<body>
<main>
  <svg class="mark" viewBox="0 0 100 100" aria-hidden="true"><polygon points="50,4 90,24 98,66 70,96 30,96 2,66 10,24" fill="none" stroke="#fff" stroke-width="3"/></svg>
  <h1>Skeypr Connect</h1>
  <p>This is the server your AI assistant talks to when you connect it to Skeypr. There is nothing to click here. The endpoint is:</p>
  <code>https://mcp.skeypr.com/mcp</code>
  <p style="margin-top:18px">To connect an assistant:</p>
  <ol>
    <li>Open Skeypr on your iPhone, go to Utilities, then Connect.</li>
    <li>In your assistant (Claude, Grok, Cursor or anything that speaks MCP except OpenAI's) add a connector with the address above.</li>
    <li>Approve the request on your phone with Face ID. You can pause, narrow or remove it there any time.</li>
  </ol>
  <p><a href="https://skeypr.com">skeypr.com</a> has the app, and <a href="https://skeypr.com/privacy">the privacy policy</a> says what an assistant can and cannot reach.</p>
  <p class="quiet">Skeypr is free on the App Store.</p>
</main>
</body>
</html>`;
}
