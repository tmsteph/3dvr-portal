const { leadsNode, slugify, waitForPeer, verifyOnWire, leadPath } = require('./gun-db');

const [status, name] = process.argv.slice(2);

if (!status || !name) {
  console.error('Usage: node gun-track-lead.js "contacted" "Business Name"');
  process.exit(1);
}

const allowed = new Set(['new', 'contacted', 'replied', 'closed']);
if (!allowed.has(status)) {
  console.error('Status must be one of: new, contacted, replied, closed');
  process.exit(1);
}

const id = slugify(name);

const hardTimeout = setTimeout(() => {
  console.error('Timed out updating lead');
  process.exit(1);
}, 30000);

function fail(error) {
  console.error(`Failed to update lead: ${error.message || error}`);
  clearTimeout(hardTimeout);
  process.exit(1);
}

(async () => {
  // Peer gate first (2026-12-11 Gun writer audit): without a connected
  // relay peer, the read below would answer from the local graph only and
  // the write would be a phantom write reported as success.
  await waitForPeer();

  const existing = await new Promise((resolve) => {
    leadsNode().get(id).once((data) => resolve(data));
  });
  if (!existing || !existing.name) {
    console.error(`Lead not found: ${name} (${id})`);
    clearTimeout(hardTimeout);
    process.exit(1);
  }

  const updatedAt = Date.now();
  await new Promise((resolve, reject) => {
    leadsNode().get(id).put(
      {
        ...existing,
        status,
        updatedAt,
      },
      (ack) => {
        if (ack && ack.err) reject(new Error(ack.err));
        else resolve(ack || {});
      }
    );
  });

  const outcome = await verifyOnWire([
    { path: leadPath(id), field: 'status', equals: status },
    { path: leadPath(id), field: 'updatedAt', equals: updatedAt },
  ]);
  if (!outcome.ok) {
    throw new Error(`lead update for ${id} was not verified on the relay (cross-process read-back failed)`);
  }
  console.log(`Updated lead: ${name} -> ${status}`);
  clearTimeout(hardTimeout);
  process.exit(0);
})().catch(fail);
