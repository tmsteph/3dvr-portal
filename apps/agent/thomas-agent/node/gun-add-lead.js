const { leadsNode, slugify, waitForPeer, verifyOnWire, leadPath } = require('./gun-db');

const [name, link = '', contact = ''] = process.argv.slice(2);

if (!name) {
  console.error('Usage: node gun-add-lead.js "Business Name" "https://site.com" "https://site.com/contact"');
  process.exit(1);
}

const id = slugify(name);
const now = new Date().toISOString().slice(0, 10);

const lead = {
  id,
  name,
  link,
  contact,
  status: 'new',
  date: now,
  updatedAt: Date.now(),
};

const hardTimeout = setTimeout(() => {
  console.error('Timed out writing lead');
  process.exit(1);
}, 30000);

(async () => {
  // Peer gate + cross-process read-back (2026-12-11 Gun writer audit):
  // a local put ack is not delivery, so "Saved lead" is only printed after
  // a separate process reads the lead back from the relay.
  await waitForPeer();
  await new Promise((resolve, reject) => {
    leadsNode().get(id).put(lead, (ack) => {
      if (ack && ack.err) reject(new Error(ack.err));
      else resolve(ack || {});
    });
  });
  const outcome = await verifyOnWire([{ path: leadPath(id), field: 'updatedAt', equals: lead.updatedAt }]);
  if (!outcome.ok) {
    throw new Error(`lead write for ${id} was not verified on the relay (cross-process read-back failed)`);
  }
  console.log(`Saved lead: ${name} (${id})`);
  clearTimeout(hardTimeout);
  process.exit(0);
})().catch((error) => {
  console.error(`Failed to save lead: ${error.message || error}`);
  clearTimeout(hardTimeout);
  process.exit(1);
});
