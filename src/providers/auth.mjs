export class AuthProvider {
  async getCurrentUser() { throw new Error('請由登入提供者實作 getCurrentUser'); }
  async signIn() { throw new Error('請由登入提供者實作 signIn'); }
  async signOut() { throw new Error('請由登入提供者實作 signOut'); }
}

export class LocalOnlyProvider extends AuthProvider {
  async getCurrentUser() { return null; }
  async signIn() { throw new Error('Ticketly 目前採免登入模式，無需提供帳號或密碼。'); }
  async signOut() { return null; }
}

/** Interface placeholder only. OAuth credentials and endpoints are not configured. */
export class GoogleAuthProvider extends AuthProvider {
  async getCurrentUser() { throw new Error('Google 登入尚未啟用。'); }
  async signIn() { throw new Error('Google 登入尚未啟用。'); }
  async signOut() { throw new Error('Google 登入尚未啟用。'); }
}
