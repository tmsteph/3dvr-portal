import test from 'node:test';
import assert from 'node:assert/strict';
import { correlateFreeSiteBounce } from '../src/outreach/free-site-bounce-correlation.js';
const dsn = { action: 'failed', status: '5.1.1', originalMessageId: '<request-1@3dvr.tech>', recipient: 'a+b@example.invalid' };
const confirmation = { purpose: 'free-site-confirmation', messageId: dsn.originalMessageId, recipient: dsn.recipient, requestId: 'req-1', leadId: 'lead-collision' };
const lead = { id: 'lead-collision', email: dsn.recipient };

const cases = [
  [
    "permanent matching failure",
    {},
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "flag",
      "leadId": "lead-collision",
      "touchId": "free-site-bounce-req-1"
    }
  ],
  [
    "punctuation collision",
    {},
    [
      {}
    ],
    [
      {
        "email": "a.b@example.invalid"
      }
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "domain case only",
    {
      "recipient": "a+b@EXAMPLE.INVALID"
    },
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "flag",
      "leadId": "lead-collision",
      "touchId": "free-site-bounce-req-1"
    }
  ],
  [
    "local case mismatch",
    {
      "recipient": "A+b@example.invalid"
    },
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "duplicate DSN",
    {},
    [
      {}
    ],
    [
      {}
    ],
    [
      "free-site-bounce-req-1"
    ],
    {
      "outcome": "duplicate",
      "touchId": "free-site-bounce-req-1"
    }
  ],
  [
    "unrelated message",
    {
      "originalMessageId": "<other@3dvr.tech>"
    },
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "transient delay",
    {
      "action": "delayed",
      "status": "4.2.0"
    },
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "ignored"
    }
  ],
  [
    "missing lead",
    {},
    [
      {}
    ],
    [],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "duplicate confirmation records",
    {},
    [
      {},
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "other mail purpose",
    {},
    [
      {
        "purpose": "outreach"
      }
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "ambiguous lead records",
    {},
    [
      {}
    ],
    [
      {},
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "truncation collision",
    {
      "recipient": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaax@example.invalid"
    },
    [
      {
        "recipient": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaax@example.invalid"
      }
    ],
    [
      {
        "email": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaay@example.invalid"
      }
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ],
  [
    "malformed message ID",
    {
      "originalMessageId": "request-1"
    },
    [
      {}
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "ignored"
    }
  ],
  [
    "missing correlation request ID",
    {},
    [
      {
        "requestId": ""
      }
    ],
    [
      {}
    ],
    [],
    {
      "outcome": "unresolved"
    }
  ]
];
for (const [name, d, cs, ls, seen, expected] of cases) {
  test(name, () => assert.deepEqual(correlateFreeSiteBounce({ ...dsn, ...d }, cs.map(c => ({ ...confirmation, ...c })), ls.map(l => ({ ...lead, ...l })), seen), expected));
}

test('request ID collision across different outbound messages fails closed', () => {
  assert.deepEqual(correlateFreeSiteBounce(dsn, [confirmation, { ...confirmation, messageId: '<other@3dvr.tech>', recipient: 'other@example.invalid', leadId: 'other' }], [lead]), { outcome: 'unresolved' });
});
test('request ID collision does not get reported as a harmless duplicate', () => {
  assert.deepEqual(correlateFreeSiteBounce(dsn, [confirmation, { ...confirmation, messageId: '<other@3dvr.tech>' }], [lead], ['free-site-bounce-req-1']), { outcome: 'unresolved' });
});
