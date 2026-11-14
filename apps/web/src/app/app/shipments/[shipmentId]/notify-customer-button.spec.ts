import { isCurrentNotificationResponse, parseNotificationResults, parseRecordedNotificationResults, preserveNotificationDraftDuringOwnerCheck, readPendingNotification, requireOkJson, sameNotificationOwner } from './notify-customer-button';

describe('shipment notification loading', () => {
  it('rejects an HTTP error instead of treating its JSON body as an empty success', async () => {
    const response = new Response(JSON.stringify({ message: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });

    await expect(requireOkJson(response)).rejects.toThrow('HTTP 403');
  });

  it('returns a successful JSON payload', async () => {
    const response = new Response(JSON.stringify({ items: [{ id: 'channel-1' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

    await expect(requireOkJson(response)).resolves.toEqual({
      items: [{ id: 'channel-1' }],
    });
  });
});

describe('shipment notification pending identity', () => {
  const ownerA = { tenantId: 'tenant-a', userId: 'actor-a' };
  const ownerB = { tenantId: 'tenant-a', userId: 'actor-b' };
  const shipmentId = 'shipment-1';
  const pending = {
    owner: ownerA, shipmentId, key: 'exact-operation-key',
    channels: [{ id: 'channel-a', platform: 'telegram', externalId: 'chat-a', label: null, capabilities: ['order_status'] }],
    body: { channelIds: ['channel-a'], message: 'Exact message' },
  };

  function storage() {
    const values = new Map<string, string>([[`shipment-notification-pending-v1:${shipmentId}`, JSON.stringify(pending)]]);
    return {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => { values.delete(key); },
      setItem: (key: string, value: string) => { values.set(key, value); },
    } as Storage;
  }

  it('keeps the exact same-tab key and payload for the original actor', () => {
    expect(readPendingNotification(storage(), shipmentId, ownerA)).toEqual(pending);
    expect(sameNotificationOwner(ownerA, ownerB)).toBe(false);
  });

  it('removes the previous actor’s pending payload after an account switch', () => {
    const tab = storage();
    expect(readPendingNotification(tab, shipmentId, ownerB)).toBeNull();
    expect(tab.getItem(`shipment-notification-pending-v1:${shipmentId}`)).toBeNull();
  });

  it('rejects a late lookup after a new identity generation even if the old actor returns', () => {
    expect(isCurrentNotificationResponse(ownerA, ownerA, 1, 2)).toBe(false);
    expect(isCurrentNotificationResponse(ownerA, ownerB, 2, 2)).toBe(false);
    expect(isCurrentNotificationResponse(ownerA, ownerA, 2, 2)).toBe(true);
  });

  it('keeps an open unsent draft mounted during same-owner focus revalidation', () => {
    // The open state must not toggle: that would rerun channel loading and
    // reset the operator's selected channels and email sender.
    expect(preserveNotificationDraftDuringOwnerCheck(true)).toBe(true);
    expect(preserveNotificationDraftDuringOwnerCheck(false)).toBe(false);
  });
});

describe('shipment notification response validation', () => {
  const channels = [
    { id: 'email-1', platform: 'email', externalId: 'buyer@example.test', label: null, capabilities: ['order_status'] },
    { id: 'telegram-1', platform: 'telegram', externalId: 'chat-42', label: null, capabilities: ['order_status'] },
  ];

  it('accepts one exact result for each selected channel', () => {
    const sent = [
      { platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' },
      { platform: 'telegram', externalId: 'chat-42', ok: false, state: 'failed_before_submission' },
    ];
    expect(parseNotificationResults({ sent }, channels)).toEqual(sent);
  });

  it.each([
    [{ sent: [{ platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' }] }, 'missing selected channel'],
    [{ sent: [
      { platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' },
      { platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' },
    ] }, 'duplicate channel instead of selected channel'],
    [{ sent: [
      { platform: 'email', externalId: 'buyer@example.test', state: 'sent' },
      { platform: 'telegram', externalId: 'chat-42', ok: true, state: 'sent' },
    ] }, 'missing success field'],
    [{ sent: [
      { platform: 'email', externalId: 'buyer@example.test', ok: false, state: 'sent' },
      { platform: 'telegram', externalId: 'chat-42', ok: true, state: 'sent' },
    ] }, 'contradictory success field'],
  ])('rejects %s (%s)', (payload) => {
    expect(parseNotificationResults(payload, channels)).toBeNull();
  });

  it('accepts a partial persisted lookup without treating the missing channel as sent', () => {
    expect(parseRecordedNotificationResults({ status: 'pending', sent: [
      { platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' },
    ] }, channels)).toMatchObject({ status: 'pending', results: [
      { platform: 'email', state: 'sent' },
    ] });
  });

  it('rejects a falsely complete or contradictory lookup receipt', () => {
    expect(parseRecordedNotificationResults({ status: 'recorded', sent: [
      { platform: 'email', externalId: 'buyer@example.test', ok: true, state: 'sent' },
    ] }, channels)).toBeNull();
    expect(parseRecordedNotificationResults({ status: 'pending', sent: [
      { platform: 'telegram', externalId: 'chat-42', ok: false, state: 'sent' },
    ] }, channels)).toBeNull();
  });
});
