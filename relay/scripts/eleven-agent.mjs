#!/usr/bin/env node
/**
 * Sets up (or updates) the Skeypr Voice agent on ElevenLabs Agents.
 *
 *   ELEVENLABS_API_KEY=... node scripts/eleven-agent.mjs [--agent agent_x] [--voice VOICE_ID] [--llm gemini-3.8-flash] [--dry]
 *
 * The calendar tools come from the app's docs/voice-tools.json (a test there
 * keeps it equal to AGENT_TOOLS). Each becomes an ElevenLabs client tool, so
 * every call runs on the phone, behind the phone's Confirm card. The agent:
 * signed URLs only, a hard ten minute ceiling, 16 kHz audio in and 24 kHz
 * out (what the app's audio engine plays), and only the system prompt and
 * the first message overridable per conversation, no recording, and the
 * transcript gone after two days (docs/PRIVACY-POLICY.md in the app says so). Tools, voice, model and
 * the ceiling are not, so a phone cannot change what the agent may do.
 *
 * Prints the agent id. Then, from this folder:
 *   npx wrangler secret put ELEVENLABS_API_KEY
 *   npx wrangler secret put ELEVENLABS_AGENT_ID
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.elevenlabs.io/v1/convai';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const dry = args.includes('--dry');
const key = process.env.ELEVENLABS_API_KEY;
if (!key && !dry) {
  console.error('Set ELEVENLABS_API_KEY first (or pass --dry to print what would be sent).');
  process.exit(1);
}
const toolsPath = resolve(flag('tools', resolve(here, '../../skeypr-app/docs/voice-tools.json')));
const catalog = JSON.parse(readFileSync(toolsPath, 'utf8'));
const agentId = flag('agent', process.env.ELEVENLABS_AGENT_ID);
const voiceId = flag('voice', process.env.ELEVENLABS_VOICE_ID);
const llm = flag('llm', 'gemini-3.8-flash');

async function call(method, path, body) {
  if (dry) {
    console.log(`${method} ${API}${path}`);
    if (body) console.log(JSON.stringify(body, null, 2));
    return {};
  }
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

async function existingTools() {
  const byName = new Map();
  if (dry) return byName;
  let cursor = null;
  do {
    const page = await call('GET', `/tools${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const t of page.tools ?? []) if (t.tool_config?.name) byName.set(t.tool_config.name, t.id);
    cursor = page.next_cursor ?? null;
  } while (cursor);
  return byName;
}

const have = await existingTools();
const toolIds = [];
for (const tool of catalog) {
  const id = have.get(tool.name);
  if (id) {
    await call('PATCH', `/tools/${id}`, { tool_config: tool });
    toolIds.push(id);
    console.log(`updated tool ${tool.name}`);
  } else {
    const made = await call('POST', '/tools', { tool_config: tool });
    toolIds.push(made.id ?? `(new ${tool.name})`);
    console.log(`created tool ${tool.name}`);
  }
}

const agent = {
  name: 'Skeypr Voice',
  conversation_config: {
    agent: {
      first_message: '',
      language: 'en',
      // Replaced per conversation by the phone with the person's own system text.
      prompt: { prompt: 'You are Skeypr, a calendar assistant. Speak briefly.', llm, tool_ids: toolIds },
    },
    tts: { agent_output_audio_format: 'pcm_24000', ...(voiceId ? { voice_id: voiceId } : {}) },
    asr: { user_input_audio_format: 'pcm_16000' },
    conversation: {
      max_duration_seconds: 600,
      client_events: ['conversation_initiation_metadata', 'audio', 'interruption', 'user_transcript', 'agent_response', 'agent_response_correction', 'client_tool_call', 'ping'],
    },
  },
  platform_settings: {
    auth: { enable_auth: true },
    // No recording; the text goes after two days, kept that long only so the relay can bill the real minutes.
    privacy: { record_voice: false, delete_audio: true, retention_days: 2 },
    overrides: { conversation_config_override: { agent: { prompt: { prompt: true }, first_message: true } } },
  },
};

const out = agentId ? await call('PATCH', `/agents/${agentId}`, agent) : await call('POST', '/agents/create', agent);
console.log(`\nagent: ${agentId ?? out.agent_id ?? '(dry run)'}${agentId ? ' (updated)' : ' (created)'}`);
