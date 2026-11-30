import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const logs = await realpath(await mkdtemp(join(tmpdir(), "sekundanten-demo-")));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [
    fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    "--bundle",
    fileURLToPath(
      new URL("../examples/delivery-fixture/manifest.json", import.meta.url),
    ),
    "--log-dir",
    logs,
  ],
  env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(logs, "state") },
  stderr: "inherit",
});
const client = new Client({ name: "sekundanten-demo", version: "1" });
try {
  await client.connect(transport);
  const tools = await client.listTools();
  const discoveryReply = await client.callTool({ name: "support_discover", arguments: {} });
  assert.equal(Object.hasOwn(discoveryReply, 'structuredContent'), false);
  assert.equal(discoveryReply.content.length, 1);
  const discovery = JSON.parse(discoveryReply.content[0].text);
  assert.equal(discovery.ok, true);
  const deliveryReply = await client.callTool({
    name: "support_prepare",
    arguments: {
      id: "part",
      releaseIdentity: discovery.releaseIdentity,
    },
  });
  assert.equal(Object.hasOwn(deliveryReply, 'structuredContent'), false);
  assert.equal(deliveryReply.content.length, 1);
  const delivery = JSON.parse(deliveryReply.content[0].text);
  assert.equal(delivery.ok, true);
  assert.deepEqual(
    delivery.texts.map((text) => text.id),
    ["foundation", "parent", "part"],
  );
  const files = (await readdir(logs)).filter(name => /^delivery-[a-f0-9-]{36}\.jsonl$/.test(name));
  assert.equal(files.length, 1);
  const rows = (await readFile(join(logs, files[0]), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(rows.length, 2);
  console.log(
    "Sekundanten software demonstration — fabricated texts, no AI or learner trial.",
  );
  console.log(
    JSON.stringify(
      {
        server: delivery.server,
        tools: tools.tools.map((tool) => tool.name),
        releaseIdentity: delivery.releaseIdentity,
        purpose: delivery.purpose,
        prepared: delivery.texts.map(({ id, version, sha256, bytes }) => ({
          id,
          version,
          sha256,
          bytes,
        })),
        totalBytes: delivery.totalBytes,
        logEntries: rows.length,
        diagnostics: delivery.diagnostics,
      },
      null,
      2,
    ),
  );
  for (const text of delivery.texts) console.log(text.body);
} finally {
  await client.close();
}
