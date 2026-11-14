export interface InternalStaffUser {
  id: string;
  login: string;
  displayName: string;
  role: string;
}

export interface InternalLoginRequest {
  login: string;
  password: string;
}

export interface InternalLoginResponse {
  token: string;
  user: InternalStaffUser;
}
