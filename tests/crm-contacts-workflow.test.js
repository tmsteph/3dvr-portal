import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

async function read(relativePath) {
  return fs.readFile(path.join(root, relativePath), 'utf8');
}

test('CRM page exposes workflow filters and import controls for fast lead retrieval', async () => {
  const html = await read('crm/index.html');
  assert.match(html, /id="quickConversationCapture"/);
  assert.match(html, /id="openConversationCapture"/);
  assert.match(html, /\+ Intake form/);
  assert.match(html, /id="conversationCapturePanel"/);
  assert.match(html, /id="conversationCaptureForm"/);
  assert.match(html, /id="conversationCaptureName"/);
  assert.match(html, /name="conversationRelationship"/);
  assert.match(html, /name="conversationProjectType"/);
  assert.match(html, /name="conversationPainPoints"/);
  assert.match(html, /name="conversationInterestedPlan"/);
  assert.match(html, /name="conversationInterestLevel"/);
  assert.match(html, /name="conversationNextAction"/);
  assert.match(html, /id="conversationFollowUpCustom"/);
  assert.match(html, /id="conversationCaptureSummary"/);
  assert.match(html, /id="conversationCapturesList"/);
  assert.match(html, /id="conversationCapturePlanFilter"/);
  assert.match(html, /id="conversationCaptureActionFilter"/);
  assert.match(html, /id="conversationCaptureInterestFilter"/);
  assert.match(html, /Start with the fallback note\./);
  assert.match(html, /Save intake/);
  assert.match(html, /id="quickConversationForm"/);
  assert.match(html, /id="quickConversationNote"/);
  assert.match(html, /id="quickConversationPerson"/);
  assert.match(html, /id="quickConversationChannel"/);
  assert.match(html, /id="quickConversationNextStep"/);
  assert.match(html, /Fastest path: write the messy note/);
  assert.ok(
    html.indexOf('id="quickConversationForm"') < html.indexOf('id="conversationCapturePanel"'),
    'expected the fallback note to appear before the intake form'
  );
  assert.match(html, /overflow-x: hidden/);
  assert.match(html, /overflow-wrap: anywhere/);
  assert.match(html, /#crmFloatingIdentity/);
  assert.match(html, /\.crm-card \.truncate/);
  assert.match(html, /id="crmPrimaryActions"/);
  assert.match(html, /href="https:\/\/portal\.3dvr\.tech\/index\.html"/);
  assert.match(html, /← Portal/);
  assert.match(html, /data-install-link/);
  assert.match(html, /Install CRM/);
  assert.doesNotMatch(html, /data-install-banner/);
  assert.doesNotMatch(html, /data-install-dismiss/);
  assert.match(html, /Add person/);
  assert.match(html, /Open contacts/);
  assert.match(html, /Search people and saved notes/);
  assert.match(html, /id="crmAdvancedTools"/);
  assert.match(html, /id="crmSalesMovesPanel"/);
  assert.match(html, /id="filterAllRecords"/);
  assert.match(html, /id="filterWarmLeads"/);
  assert.match(html, /id="personWorkflowFilter"/);
  assert.match(html, /Today's Sales Moves/);
  assert.match(html, /id="salesMovesFollowUpCount"/);
  assert.match(html, /id="salesMovesHotDraftCount"/);
  assert.match(html, /id="salesMovesWarmStaleCount"/);
  assert.match(html, /id="salesMovesRepliesCount"/);
  assert.match(html, /id="warmth"/);
  assert.match(html, /id="fit"/);
  assert.match(html, /id="urgency"/);
  assert.match(html, /id="lastContacted"/);
  assert.match(html, /id="nextBestAction"/);
  assert.match(html, /id="objection"/);
  assert.match(html, /id="crmDetailDrafts"/);
  assert.match(html, /id="crmDetailTimeline"/);
  assert.match(html, /id="crmPickDeviceContacts"/);
  assert.match(html, /id="crmImportFile"/);
  assert.match(html, /id="crmImportGoogleContacts"/);
  assert.match(html, /id="crmImportMicrosoftContacts"/);
  assert.match(html, /id="crmImportStatus"/);
  assert.match(html, /Phone contact import/);
  assert.match(html, /Import Google contacts/);
  assert.match(html, /Import Microsoft contacts/);
  assert.match(html, /Import VCF \/ CSV/);
  assert.match(html, /id="crmResearchProfessionalServices"/);
  assert.match(html, /id="crmResearchLocalServices"/);
  assert.match(html, /id="crmResearchSupportTeams"/);
  assert.match(html, /id="crmTaxonomyTags"/);
  assert.match(html, /segment\/pro-services/);
  assert.match(html, /offer\/embedded/);
  assert.match(html, /data-contacts-link/);
  assert.doesNotMatch(html, /space=org-3dvr/);
  assert.match(html, /value="linked"/);
  assert.match(html, /value="unlinked"/);
  assert.match(html, /value="overdue"/);
  assert.match(html, /value="stale-14"/);
  assert.ok(
    html.indexOf('id="crmPrimaryActions"') < html.indexOf("Today's Sales Moves"),
    'expected CRM primary actions to appear before sales moves'
  );
});

test('CRM app includes keyboard search shortcut, workflow filters, and import wiring', async () => {
  const js = await read('crm/app.js');
  assert.match(js, /portalRoot\.get\('crm'\)\.get\('conversationCaptures'\)/);
  assert.match(js, /function handleConversationCaptureSubmit\(event\)/);
  assert.match(js, /buildConversationCaptureRecord/);
  assert.match(js, /buildGunConversationCapturePayload\(sanitized\)/);
  assert.match(js, /source\/mobile-conversation/);
  assert.match(js, /putConversationCapture\(capture\)/);
  assert.match(js, /conversationCapturesRoot\.get\(sanitized\.id\)\.put\(payload/);
  assert.match(js, /conversationCapturesRoot\.map\(\)\.on/);
  assert.match(js, /conversationCaptureForm\?\.addEventListener\('submit', handleConversationCaptureSubmit\)/);
  assert.match(js, /openConversationCapture\?\.addEventListener\('click', openConversationCapturePanel\)/);
  assert.match(js, /conversationCapturePlanFilter\?\.addEventListener\('change', renderConversationCaptures\)/);
  assert.match(js, /handleQuickConversationSubmit/);
  assert.match(js, /findQuickConversationRecord/);
  assert.match(js, /appendConversationNote/);
  assert.match(js, /source: 'Fast fallback note'/);
  assert.match(js, /touchType: getQuickConversationTouchType\(channel\)/);
  assert.match(js, /quickConversationForm\?\.addEventListener\('submit', handleQuickConversationSubmit\)/);
  assert.match(js, /personWorkflowFilter\?\.addEventListener\('change', applyFilter\)/);
  assert.match(js, /event\.key === '\/' && !isTypingContext/);
  assert.match(js, /data-contact-id=/);
  assert.match(js, /workflowFilter === 'linked'/);
  assert.match(js, /crm-outreach-drafts/);
  assert.match(js, /renderSalesMoves/);
  assert.match(js, /saveLeadDraft/);
  assert.match(js, /renderTimeline/);
  assert.match(js, /supportsDeviceContactPicker\(window\.navigator\)/);
  assert.match(js, /pickDeviceContacts\(/);
  assert.match(js, /parseContactFileText\(/);
  assert.match(js, /function handleImportPicker\(\)/);
  assert.match(js, /function handleImportFiles\(event\)/);
  assert.match(js, /function importOauthContacts\(provider\)/);
  assert.match(js, /runtime\.listContacts/);
});

test('CRM saves records locally before waiting on Gun mobile relay acknowledgements', async () => {
  const js = await read('crm/app.js');
  assert.match(js, /const CRM_LOCAL_RECORDS_KEY = 'portal-crm-local-records-v1'/);
  assert.match(js, /const CRM_LOCAL_CONVERSATION_CAPTURES_KEY = 'portal-crm-local-conversation-captures-v1'/);
  assert.match(js, /function hydrateLocalCrmCache\(\)/);
  assert.match(js, /function syncCachedCrmRecordsToGun\(\)/);
  assert.match(js, /function putCrmRecord\(record\) \{\s+const sanitized = \{ \.\.\.sanitizeCrmRecord\(record\), id: record\.id \};[\s\S]*?crmIndex\[sanitized\.id\]/);
  // Sealed-form fix (Codex P1, PR #4147): the local save and the Gun sync
  // carry the sealed form, never a hydrated (decrypted) record.
  assert.match(js, /const sealed = sealedForm\(sanitized\);\s+cacheCrmRecord\(sealed\);\s+scheduleRender\(\);\s+syncCrmRecordToGun\(sealed\);\s+return Promise\.resolve\(sanitized\);/);
  assert.match(js, /function putConversationCapture\(capture\) \{\s+const sanitized = sanitizeConversationCaptureRecord\(capture\);/);
  assert.match(js, /cacheConversationCapture\(sanitized\);\s+renderConversationCaptures\(\);\s+syncConversationCaptureToGun\(sanitized\);\s+return Promise\.resolve\(sanitized\);/);
  assert.match(js, /CRM record saved locally; Gun sync will retry after refresh or the next edit\./);
  assert.match(js, /hydrateLocalCrmCache\(\);\s+updateFilterButtons\(\);/);
});

test('CRM PWA source launch does not auto-open the add lead overlay', async () => {
  const js = await read('crm/app.js');

  assert.match(js, /const \{ source, \.\.\.draftFields \} = draft;/);
  assert.match(js, /Object\.values\(draftFields\)\.some\(value => Boolean\(value\)\)/);
  assert.doesNotMatch(js, /Object\.values\(draft\)\.some\(value => Boolean\(value\)\)/);
});

test('Contacts page exposes CRM link filter and phone import controls', async () => {
  const html = await read('contacts/index.html');
  assert.match(html, /id="filterCrmLink"/);
  assert.match(html, /value="linked"/);
  assert.match(html, /value="unlinked"/);
  assert.match(html, /id="btnPickDeviceContacts"/);
  assert.match(html, /id="btnImportGoogleContacts"/);
  assert.match(html, /id="btnImportMicrosoftContacts"/);
  assert.match(html, /id="contactsImportStatus"/);
  assert.match(html, /Phone import/);
  assert.match(html, /Cloud import/);
  assert.match(html, /Import VCF \/ CSV/);
});

test('CRM and Contacts preserve space-aware link context', async () => {
  const crmJs = await read('crm/app.js');
  const contactsHtml = await read('contacts/index.html');
  assert.match(crmJs, /function getPreferredContactsSpace()/);
  assert.match(crmJs, /return signedIn \? 'personal' : ORG_CONTACTS_SPACE/);
  assert.match(crmJs, /url\.searchParams\.set\('space', space\)/);
  assert.match(crmJs, /url\.searchParams\.set\('contact', contactId\)/);
  assert.match(contactsHtml, /function crmContactHref\(contactId = ''\)/);
  assert.match(contactsHtml, /\?contact=\$\{encodeURIComponent\(id\)\}/);
});

test('Contacts app wires shared import helpers and status messaging', async () => {
  const html = await read('contacts/index.html');
  assert.match(html, /id="contactsPrimaryActions"/);
  assert.match(html, /Add contact/);
  assert.match(html, /Search contacts/);
  assert.match(html, /Search CRM/);
  assert.match(html, /CONTACT_IMPORT_ACCEPT/);
  assert.match(html, /buildContactCrmRecord/);
  assert.match(html, /bulkImport\.accept = CONTACT_IMPORT_ACCEPT/);
  assert.match(html, /supportsDeviceContactPicker\(window\.navigator\)/);
  assert.match(html, /pickDeviceContacts\(/);
  assert.match(html, /parseContactFileText\(/);
  assert.match(html, /source\/contacts-workspace/);
  assert.match(html, /function setContactsImportStatus\(message = '', tone = 'info'\)/);
  assert.match(html, /function importContactsIntoWorkspace\(records, \{ sourceLabel = 'Phone import' \} = \{\}\)/);
  assert.match(html, /function importProviderContacts\(provider\)/);
  assert.match(html, /runtime\.listContacts/);
  assert.ok(
    html.indexOf('id="contactsPrimaryActions"') < html.indexOf('id="filterStatus"'),
    'expected contacts primary actions to appear before secondary filters'
  );
});
