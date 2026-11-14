import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { InboxController } from '../inbox/inbox.controller';
import { CommunicationController } from './communication.controller';

describe('communication controller permission contract', () => {
  it('separates settings, sending and approval permissions', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        CommunicationController.prototype.listPolicies,
      ),
    ).toEqual(['settings.read']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        CommunicationController.prototype.upsertPolicy,
      ),
    ).toEqual(['settings.manage']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        CommunicationController.prototype.listEmailIdentities,
      ),
    ).toEqual(['communication.send']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        CommunicationController.prototype.composeOperationalEmail,
      ),
    ).toEqual(['inbox.write', 'communication.send']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InboxController.prototype.sendReply,
      ),
    ).toEqual(['inbox.write', 'communication.send']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InboxController.prototype.addNote,
      ),
    ).toEqual(['inbox.write']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InboxController.prototype.updateDraft,
      ),
    ).toEqual(['inbox.write', 'communication.send']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InboxController.prototype.approveDraft,
      ),
    ).toEqual(['inbox.write', 'communication.approve']);
  });
});
