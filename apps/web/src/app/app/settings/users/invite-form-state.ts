export interface InviteFormState {
  isOpen: boolean;
  inviteLink: string | null;
}

export type InviteFormAction =
  | { type: 'open' }
  | { type: 'close' }
  | { type: 'created'; inviteLink: string };

export const INITIAL_INVITE_FORM_STATE: InviteFormState = {
  isOpen: false,
  inviteLink: null,
};

export function inviteFormReducer(
  state: InviteFormState,
  action: InviteFormAction,
): InviteFormState {
  switch (action.type) {
    case 'open':
      return { isOpen: true, inviteLink: null };
    case 'close':
      return INITIAL_INVITE_FORM_STATE;
    case 'created':
      return { isOpen: true, inviteLink: action.inviteLink };
    default:
      return state;
  }
}
