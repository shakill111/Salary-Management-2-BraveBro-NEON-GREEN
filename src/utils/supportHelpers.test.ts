import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_REPLY_TEMPLATES,
  SUPPORT_PRESETS,
  VALID_SUPPORT_CATEGORIES,
  buildTicketSeenSignature,
  buildWorkerSupportNotifications,
  composeTicketMessage,
  computeAdminSupportCounts,
  computeSupportMetrics,
  computeWorkerSupportKpis,
  computeWorkerUnreadSummary,
  formatTicketAge,
  getAffectedPageLabel,
  getFeatureFlagKeyForWorkerPath,
  getPriorityRank,
  getSupportCategoryGroup,
  getSupportTicketDeepLink,
  isMaintenanceWindowActive,
  normalizeSupportCategory,
  parseTicketMessage,
  sanitizeClientErrorMessage,
  sanitizeRoutePath,
  splitCmsParagraphs,
  validateSupportTicketInput,
} from './supportHelpers';

test('supportHelpers: validates ticket subject, message, category, and normalizes priority', () => {
  const invalid = validateSupportTicketInput({
    category: 'invalid_cat',
    priority: 'super_urgent',
    subject: 'Hi',
    message: 'short',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errors.category, 'invalid');
  assert.equal(invalid.errors.subject, 'too_short');
  assert.equal(invalid.errors.message, 'too_short');

  const valid = validateSupportTicketInput({
    category: 'bug_report',
    priority: 'unknown_prio',
    subject: '  PaySlip   total mismatch  ',
    message: 'When I open December payslip, snack bill is not included in summary.',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.sanitized?.subject, 'PaySlip total mismatch');
  assert.equal(valid.sanitized?.priority, 'normal');
  assert.equal(valid.sanitized?.category, 'bug_report');
});

test('supportHelpers: normalizes route tab aliases for support categories', () => {
  assert.equal(normalizeSupportCategory('bug'), 'bug_report');
  assert.equal(normalizeSupportCategory('bug-report'), 'bug_report');
  assert.equal(normalizeSupportCategory('feature'), 'feature_request');
  assert.equal(normalizeSupportCategory('feedback'), 'feedback');
  assert.equal(normalizeSupportCategory('unknown'), 'support');
});

test('supportHelpers: evaluates maintenance windows accurately', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.equal(isMaintenanceWindowActive(null, now), false);
  assert.equal(
    isMaintenanceWindowActive(
      { enabled: false, message_en: '', message_bn: '', start_at: '', end_at: '' },
      now
    ),
    false
  );
  assert.equal(
    isMaintenanceWindowActive(
      {
        enabled: true,
        message_en: 'Down',
        message_bn: '',
        start_at: '2026-12-26T14:00:00Z',
        end_at: '2026-12-26T16:00:00Z',
      },
      now
    ),
    false
  );
  assert.equal(
    isMaintenanceWindowActive(
      {
        enabled: true,
        message_en: 'Down',
        message_bn: '',
        start_at: '2026-12-26T11:00:00Z',
        end_at: '2026-12-26T13:00:00Z',
      },
      now
    ),
    true
  );
  assert.equal(
    isMaintenanceWindowActive(
      {
        enabled: true,
        message_en: 'Down',
        message_bn: '',
        start_at: '2026-12-26T09:00:00Z',
        end_at: '2026-12-26T11:00:00Z',
      },
      now
    ),
    false
  );
});

test('supportHelpers: sanitizes client errors, strips query params, splits CMS paragraphs, and maps routes', () => {
  const msg = sanitizeClientErrorMessage(
    'Failed for worker@example.com id 123e4567-e89b-12d3-a456-426614174000 token=secret123'
  );
  assert.ok(!msg.includes('worker@example.com'));
  assert.ok(!msg.includes('123e4567-e89b-12d3-a456-426614174000'));
  assert.ok(!msg.includes('secret123'));

  assert.equal(sanitizeRoutePath('/payslip?month=12&token=abc#top'), '/payslip');
  assert.deepEqual(splitCmsParagraphs('Line 1\n\n  Line 2  \r\n\r\n\nLine 3'), [
    'Line 1',
    'Line 2',
    'Line 3',
  ]);
  assert.equal(getFeatureFlagKeyForWorkerPath('/calculator'), 'calculator');
  assert.equal(getFeatureFlagKeyForWorkerPath('/info?tab=laws'), 'info_hub');
  assert.equal(getFeatureFlagKeyForWorkerPath('/'), null);
  assert.equal(getFeatureFlagKeyForWorkerPath('/support'), null);
});

test('supportHelpers: composes and parses structured preset, page, and diagnostic metadata cleanly', () => {
  assert.ok(SUPPORT_PRESETS.filter((p) => p.tab === 'bug_report').length >= 5);
  assert.ok(ADMIN_REPLY_TEMPLATES.length >= 5);

  const composed = composeTicketMessage({
    presetLabel: 'PaySlip / Salary Mismatch',
    affectedPage: 'PaySlip',
    body: 'Snack bill missing on December slip.',
    attachDiagnostics: false,
  });
  const withDiag = `${composed}\n\n--- Device Diagnostic ---\nScreen: 390x844\nNetwork: Online`;
  const parsed = parseTicketMessage(withDiag);
  assert.equal(parsed.preset, 'PaySlip / Salary Mismatch');
  assert.equal(parsed.affectedPage, 'PaySlip');
  assert.equal(parsed.body, 'Snack bill missing on December slip.');
  assert.deepEqual(parsed.diagnostics, ['Screen: 390x844', 'Network: Online']);

  // Legacy plain message still parses cleanly
  const plain = parseTicketMessage('Just a normal support question.');
  assert.equal(plain.preset, null);
  assert.equal(plain.affectedPage, null);
  assert.equal(plain.body, 'Just a normal support question.');
  assert.deepEqual(plain.diagnostics, []);
});

test('supportHelpers: computes real ticket metrics, priority ranks, and relative ages', () => {
  const summary = computeSupportMetrics([
    { status: 'new', priority: 'urgent', admin_response: '' },
    { status: 'in_progress', priority: 'high', admin_response: 'Checking now' },
    { status: 'resolved', priority: 'normal', admin_response: 'Fixed' },
    { status: 'closed', priority: 'urgent', admin_response: 'Done' },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.newCount, 1);
  assert.equal(summary.activeCount, 2);
  assert.equal(summary.resolvedCount, 2);
  assert.equal(summary.urgentOpenCount, 2);
  assert.equal(summary.repliedCount, 3);
  assert.ok(getPriorityRank('urgent') > getPriorityRank('high'));

  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.equal(formatTicketAge('2026-12-26T11:59:45Z', false, now), 'Just now');
  assert.equal(formatTicketAge('2026-12-26T10:00:00Z', false, now), '2h ago');
  assert.equal(formatTicketAge('2026-12-23T12:00:00Z', true, now), '3 দিন আগে');

  assert.equal(getAffectedPageLabel('PaySlip', true), 'পে-স্লিপ ও বেতন');
  assert.equal(getAffectedPageLabel('PaySlip', false), 'PaySlip & Salary');
  assert.equal(getAffectedPageLabel('CustomPage', true), 'CustomPage');
  assert.equal(getAffectedPageLabel(null, false), '');
});

test('supportHelpers: tracks worker unread replies/updates and computes admin category counts', () => {
  const t1 = { id: 't1', status: 'in_progress' as const, admin_response: 'We are fixing it', updated_at: '2026-12-26T10:00:00Z' };
  const t2 = { id: 't2', status: 'resolved' as const, admin_response: '', updated_at: '2026-12-26T11:00:00Z' };
  const t3 = { id: 't3', status: 'new' as const, admin_response: '', updated_at: '2026-12-26T12:00:00Z' };
  const t4 = { id: 't4', status: 'open' as const, admin_response: 'Old reply', updated_at: '2026-12-25T10:00:00Z' };

  const seenMap = { t4: buildTicketSeenSignature(t4) };
  const unread = computeWorkerUnreadSummary([t1, t2, t3, t4], seenMap);
  assert.equal(unread.unreadReplies, 1);
  assert.equal(unread.unreadUpdates, 1);
  assert.equal(unread.totalUnread, 2);
  assert.deepEqual(unread.unreadReplyIds, ['t1']);
  assert.deepEqual(unread.unreadUpdateIds, ['t2']);

  // New reply changes signature so ticket becomes unread again
  const t4Updated = { ...t4, admin_response: 'Old reply + follow-up', updated_at: '2026-12-26T13:00:00Z' };
  assert.equal(computeWorkerUnreadSummary([t4Updated], seenMap).unreadReplies, 1);

  const adminCounts = computeAdminSupportCounts([
    { category: 'support', status: 'new' },
    { category: 'contact', status: 'open' },
    { category: 'feedback', status: 'new' },
    { category: 'feature_request', status: 'in_progress' },
    { category: 'bug_report', status: 'new' },
    { category: 'bug_report', status: 'new' },
    { category: 'bug_report', status: 'resolved' },
  ]);
  assert.deepEqual(adminCounts, {
    allNew: 4,
    allOpen: 6,
    supportNew: 1,
    supportOpen: 2,
    feedbackNew: 1,
    feedbackOpen: 2,
    bugNew: 2,
    bugOpen: 2,
  });
});

test('supportHelpers: computes worker KPI breakdown, rates, category groups, and latest activity', () => {
  const empty = computeWorkerSupportKpis([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.resolutionRate, 0);
  assert.equal(empty.responseRate, 0);
  assert.equal(empty.lastUpdatedAt, null);

  const kpis = computeWorkerSupportKpis([
    {
      category: 'support',
      status: 'resolved',
      priority: 'normal',
      admin_response: 'Done',
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-24T12:00:00Z',
    },
    {
      category: 'contact',
      status: 'open',
      priority: 'high',
      admin_response: 'Reviewing',
      created_at: '2026-12-21T10:00:00Z',
      updated_at: '2026-12-25T15:00:00Z',
    },
    {
      category: 'feature_request',
      status: 'closed',
      priority: 'low',
      admin_response: 'Added to roadmap',
      created_at: '2026-12-22T10:00:00Z',
      updated_at: '2026-12-26T09:00:00Z',
    },
    {
      category: 'bug_report',
      status: 'new',
      priority: 'urgent',
      admin_response: '',
      created_at: '2026-12-26T13:30:00Z',
      updated_at: '2026-12-26T13:30:00Z',
    },
  ]);

  assert.equal(kpis.total, 4);
  assert.equal(kpis.newCount, 1);
  assert.equal(kpis.activeCount, 2);
  assert.equal(kpis.resolvedCount, 2);
  assert.equal(kpis.repliedCount, 3);
  assert.equal(kpis.urgentOpenCount, 2);
  assert.equal(kpis.resolutionRate, 50);
  assert.equal(kpis.responseRate, 75);
  assert.equal(kpis.supportCount, 2);
  assert.equal(kpis.feedbackCount, 1);
  assert.equal(kpis.bugCount, 1);
  assert.equal(kpis.lastUpdatedAt, '2026-12-26T13:30:00Z');
});

test('supportHelpers: builds category-routed worker support notifications sorted unread-first', () => {
  assert.equal(getSupportCategoryGroup('bug_report'), 'bug_report');
  assert.equal(getSupportCategoryGroup('feedback'), 'group_feedback');
  assert.equal(getSupportCategoryGroup('feature_request'), 'group_feedback');
  assert.equal(getSupportCategoryGroup('support'), 'group_support');
  assert.equal(getSupportCategoryGroup('contact'), 'group_support');

  assert.equal(
    getSupportTicketDeepLink({ id: 'abc 1', category: 'bug_report' }),
    '/support?tab=my_tickets&category=bug_report&ticket=abc%201'
  );
  assert.equal(
    getSupportTicketDeepLink({ id: 'fb1', category: 'feature_request' }),
    '/support?tab=my_tickets&category=group_feedback&ticket=fb1'
  );

  const readReply = {
    id: 'r1',
    category: 'support' as const,
    subject: 'Already read reply',
    status: 'resolved' as const,
    admin_response: 'All sorted!',
    updated_at: '2026-12-26T14:00:00Z',
  };
  const unreadBug = {
    id: 'b1',
    category: 'bug_report' as const,
    subject: 'PaySlip bug',
    status: 'in_progress' as const,
    admin_response: 'Fixing   now',
    updated_at: '2026-12-26T12:00:00Z',
  };
  const unreadFeedbackStatus = {
    id: 'f1',
    category: 'feedback' as const,
    subject: 'Add dark chart',
    status: 'waiting' as const,
    admin_response: '',
    updated_at: '2026-12-26T13:00:00Z',
  };
  const brandNewIgnored = {
    id: 'n1',
    category: 'contact' as const,
    subject: 'Just sent',
    status: 'new' as const,
    admin_response: '',
    updated_at: '2026-12-26T14:10:00Z',
  };

  const seenMap = { r1: buildTicketSeenSignature(readReply) };
  const list = buildWorkerSupportNotifications(
    [readReply, unreadBug, unreadFeedbackStatus, brandNewIgnored],
    seenMap
  );

  assert.equal(list.length, 3);
  assert.equal(list[0].id, 'f1'); // unread newest
  assert.equal(list[0].kind, 'status_update');
  assert.equal(list[0].categoryGroup, 'group_feedback');
  assert.equal(list[1].id, 'b1'); // unread second newest
  assert.equal(list[1].kind, 'reply');
  assert.equal(list[1].previewText, 'Fixing now');
  assert.equal(list[1].href, '/support?tab=my_tickets&category=bug_report&ticket=b1');
  assert.equal(list[2].id, 'r1'); // read comes after unread
  assert.equal(list[2].isUnread, false);
});

test('supportHelpers: guarantees 100% category, preset, reply template, and count parity across app and admin', () => {
  const validStatuses = new Set(['new', 'open', 'in_progress', 'waiting', 'resolved', 'closed']);

  // Every worker preset must map to a valid DB category and consistent group bucket
  for (const preset of SUPPORT_PRESETS) {
    assert.ok(
      VALID_SUPPORT_CATEGORIES.includes(preset.category),
      `Preset ${preset.id} uses unknown category ${preset.category}`
    );
    const group = getSupportCategoryGroup(preset.category);
    if (preset.tab === 'bug_report') assert.equal(group, 'bug_report');
    if (preset.tab === 'feedback') assert.equal(group, 'group_feedback');
    if (preset.tab === 'support') assert.equal(group, 'group_support');
  }

  // Every admin quick reply template suggestedStatus must be valid
  for (const tpl of ADMIN_REPLY_TEMPLATES) {
    if (tpl.suggestedStatus) {
      assert.ok(
        validStatuses.has(tpl.suggestedStatus),
        `Template ${tpl.id} has invalid suggestedStatus ${tpl.suggestedStatus}`
      );
    }
  }

  // Worker KPI groups and Admin sidebar counts must match identically for all open tickets
  const sample = VALID_SUPPORT_CATEGORIES.map((category, idx) => ({
    category,
    status: (idx % 2 === 0 ? 'new' : 'open') as 'new' | 'open',
    priority: 'normal' as const,
    admin_response: '',
  }));
  const adminCounts = computeAdminSupportCounts(sample);
  const workerKpis = computeWorkerSupportKpis(sample);

  assert.equal(adminCounts.supportOpen, workerKpis.supportCount);
  assert.equal(adminCounts.feedbackOpen, workerKpis.feedbackCount);
  assert.equal(adminCounts.bugOpen, workerKpis.bugCount);
  assert.equal(
    adminCounts.supportOpen + adminCounts.feedbackOpen + adminCounts.bugOpen,
    adminCounts.allOpen
  );
  assert.equal(adminCounts.allOpen, workerKpis.total);
});

