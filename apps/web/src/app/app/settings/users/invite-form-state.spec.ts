import {
  INITIAL_INVITE_FORM_STATE,
  inviteFormReducer,
} from './invite-form-state';

describe('inviteFormReducer', () => {
  it('clears the completed invitation when the form is closed and reopened', () => {
    const completed = inviteFormReducer(INITIAL_INVITE_FORM_STATE, {
      type: 'created',
      inviteLink: 'https://northwind.toplegen.com/invite/example',
    });

    const closed = inviteFormReducer(completed, { type: 'close' });
    const reopened = inviteFormReducer(closed, { type: 'open' });

    expect(closed).toEqual({ isOpen: false, inviteLink: null });
    expect(reopened).toEqual({ isOpen: true, inviteLink: null });
  });

  it('starts a fresh invitation directly from the completed state', () => {
    const completed = inviteFormReducer(INITIAL_INVITE_FORM_STATE, {
      type: 'created',
      inviteLink: 'https://northwind.toplegen.com/invite/example',
    });

    expect(inviteFormReducer(completed, { type: 'open' })).toEqual({
      isOpen: true,
      inviteLink: null,
    });
  });
});
