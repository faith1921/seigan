export class SyncProvider {
  async getStatus() { throw new Error('請由同步提供者實作 getStatus'); }
  async sync() { throw new Error('請由同步提供者實作 sync'); }
}

export class LocalSyncProvider extends SyncProvider {
  async getStatus() {
    return { mode: 'local-only', connected: false, remoteEnabled: false };
  }

  async sync(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new TypeError('本機資料快照格式無效');
    const recordCount = Object.values(snapshot).reduce((total, rows) => total + (Array.isArray(rows) ? rows.length : 0), 0);
    return { mode: 'local-only', synced: false, transmitted: false, recordCount };
  }
}

/** Stable future boundary for per-user Google Drive AppData; no OAuth or network calls exist yet. */
export class GoogleDriveAppDataSyncProvider extends SyncProvider {
  async getStatus() {
    return { mode: 'google-drive-appdata', connected: false, configured: false };
  }

  async sync() {
    throw new Error('Google Drive AppData 同步尚未啟用。');
  }
}
