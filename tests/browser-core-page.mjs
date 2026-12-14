const report = { status: 'running', checks: [] };
window.__v2StorageResult = report;

try {
  const storage = await import('../src/storage/indexeddb.mjs');
  const db = await storage.openTicketlyDb();
  const expectedStores = [
    'applications', 'deletedRecords', 'events', 'importBatches', 'members',
    'participation', 'settings', 'sourceLinks', 'ticketLots',
  ];
  const actualStores = Array.from(db.objectStoreNames).sort();
  if (JSON.stringify(actualStores) !== JSON.stringify(expectedStores)) {
    throw new Error(`schema stores mismatch: ${actualStores.join(',')}`);
  }
  report.checks.push('all nine object stores open');

  const readRevision = () => new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const request = tx.objectStore('settings').get('databaseRevision');
    request.onsuccess = () => resolve(request.result?.value ?? 0);
    request.onerror = () => reject(request.error);
    tx.onerror = () => reject(tx.error);
  });
  const readEvents = () => new Promise((resolve, reject) => {
    const tx = db.transaction('events', 'readonly');
    const request = tx.objectStore('events').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onerror = () => reject(tx.error);
  });
  const readAllStores = (targetDb = db) => new Promise((resolve, reject) => {
    const stores = [...expectedStores];
    const tx = targetDb.transaction(stores, 'readonly');
    const values = {};
    let pending = stores.length;
    for (const name of stores) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => {
        values[name] = request.result;
        pending -= 1;
        if (pending === 0) resolve(values);
      };
      request.onerror = () => reject(request.error);
    }
    tx.onerror = () => reject(tx.error);
  });

  const first = await storage.transact(db, ['events'], 0, tx => {
    tx.objectStore('events').put({ id: 'synthetic-event-1', name: '合成活動' });
    return 'saved';
  });
  if (first.result !== 'saved' || first.revision !== 1 || await readRevision() !== 1) {
    throw new Error('successful write did not increment the database revision');
  }
  report.checks.push('successful transaction increments revision');

  let staleError;
  try {
    await storage.transact(db, ['events'], 0, tx => {
      tx.objectStore('events').put({ id: 'stale-event', name: '不可寫入' });
    });
  } catch (error) { staleError = error; }
  if (staleError?.code !== 'REVISION_CONFLICT') throw new Error('stale revision was not rejected');
  if ((await readEvents()).length !== 1 || await readRevision() !== 1) throw new Error('stale write changed stored data');
  report.checks.push('stale revision rejected without changes');

  let abortError;
  const beforeAbort = await readAllStores();
  try {
    await storage.transact(db, expectedStores, 1, tx => {
      tx.objectStore('events').put({ id: 'aborted-event', name: '應回滾' });
      tx.objectStore('applications').put({ id: 'aborted-application' });
      tx.objectStore('deletedRecords').put({ id: 'aborted-deletion', originalId: 'aborted-event' });
      tx.objectStore('importBatches').put({ id: 'aborted-batch' });
      tx.objectStore('members').put({ id: 'aborted-member' });
      tx.objectStore('participation').put({ id: 'aborted-participation' });
      tx.objectStore('settings').put({ key: 'aborted-setting', value: true });
      tx.objectStore('sourceLinks').put({ id: 'aborted-source-link' });
      tx.objectStore('ticketLots').put({ id: 'aborted-lot' });
      throw new Error('synthetic abort');
    });
  } catch (error) { abortError = error; }
  if (abortError?.message !== 'synthetic abort') throw new Error('callback failure was not returned');
  if (JSON.stringify(await readAllStores()) !== JSON.stringify(beforeAbort) || await readRevision() !== 1) {
    throw new Error('aborted write changed an object store or the database revision');
  }
  report.checks.push('callback failure rolls back every store and revision');

  const imports = await import('../src/import/pipeline.mjs');
  const importText = [
    '電子チケット一覧', 'Test Member', '2ショット写真会（Test Hall/色紙サイン）',
    '抽選済み × 1', '未抽選 × 0', '推し増し × 0', '2026-01-10', '1部', '1枚', '未使用',
  ].join('\n');
  const prepared = await imports.prepareImport(importText);
  if (prepared.records.length !== 1 || !prepared.records[0].ticketLot) {
    throw new Error('import preview did not create one valid ticket lot');
  }
  const cancelled = await imports.confirmImport(db, prepared, [], 1);
  if (!cancelled.cancelled || await readRevision() !== 1) throw new Error('cancelled import wrote data');
  report.checks.push('cancelled import leaves revision unchanged');

  const invalidPreview = await imports.prepareImport([
    '電子チケット一覧', 'Test Member', '個別握手会（Test Hall/私物サイン）',
    '2026-01-10', '部別不明', '1枚', '利用済み',
  ].join('\n'));
  const invalidResult = await imports.confirmImport(db, invalidPreview,
    [invalidPreview.records[0].sourceRecordId], 1);
  if (invalidResult.rejected !== 1 || await readRevision() !== 1) {
    throw new Error('invalid import was not rejected without writing');
  }
  report.checks.push('invalid import is rejected without writing');

  const saved = await imports.confirmImport(db, prepared, undefined, 1);
  if (saved.saved !== 1 || saved.savedLots !== 1 || saved.revision !== 2) {
    throw new Error('confirmed import did not save one lot atomically');
  }
  const importedLot = prepared.records[0].ticketLot;
  const readLots = async () => new Promise((resolve, reject) => {
    const tx = db.transaction('ticketLots', 'readonly');
    const request = tx.objectStore('ticketLots').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.onerror = () => reject(tx.error);
  });
  if ((await readLots()).length !== 1) throw new Error('confirmed import did not create a ticket lot');
  report.checks.push('confirmed import saves the normalized lot');

  const duplicatePreview = await imports.prepareImport(importText, { existingRecords: prepared.records });
  const duplicateConfirm = await imports.confirmImport(db, duplicatePreview, undefined, 2);
  if (duplicateConfirm.cancelled || duplicateConfirm.savedLots !== 0 || duplicateConfirm.updatedLots !== 1
      || await readRevision() !== 3 || (await readLots()).length !== 1) {
    throw new Error('repeated import must refresh the stored ticket without adding a second one');
  }
  report.checks.push('exact reimport refreshes the stored ticket and never adds a duplicate');

  await storage.transact(db, ['deletedRecords', 'ticketLots'], 3, tx => {
    tx.objectStore('ticketLots').delete(importedLot.id);
    tx.objectStore('deletedRecords').put({
      id: 'tombstone-1', originalId: importedLot.id, deletedAt: '2026-01-11T00:00:00.000Z',
    });
  });
  const retry = await imports.prepareImport(importText.replace('未使用', '利用済み'));
  const retried = await imports.confirmImport(db, retry, undefined, 4);
  if (retried.skippedDeleted !== 1 || (await readLots()).length !== 0) {
    throw new Error('reimport revived a soft-deleted ticket');
  }
  report.checks.push('soft-delete tombstone blocks reimport');

  const shopText = await (await fetch('/tests/fixtures/official-shop-application.txt')).text();
  const shopPreview = await imports.prepareImport(shopText);
  const zeroWinApplication = shopPreview.records.find(row => row.wonQuantity === 0 && !row.ticketLot);
  if (!zeroWinApplication?.application) throw new Error('zero-win application fixture is missing');
  const applicationOnlyDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open('ticketly-application-only-count-test', version) });
  const savedApplication = await imports.confirmImport(applicationOnlyDb, shopPreview,
    [zeroWinApplication.sourceRecordId], 0);
  const repeatedApplication = await imports.confirmImport(applicationOnlyDb, await imports.prepareImport(shopText),
    [zeroWinApplication.sourceRecordId], 1);
  if (savedApplication.saved !== 1 || savedApplication.savedApplications !== 1
      || repeatedApplication.saved !== 0 || repeatedApplication.savedApplications !== 0
      || repeatedApplication.updatedApplications !== 1) {
    throw new Error('reimported application-only history was incorrectly reported as newly saved');
  }
  report.checks.push('application-only reimport is refreshed, not reported as newly saved');

  const tickets = await import('../src/services/tickets.mjs');
  const operationsDbName = 'ticketly-ticket-operations-test';
  const operationsDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(operationsDbName, version) });
  const operationRecord = prepared.records[0];
  const operationLot = {
    ...operationRecord.ticketLot,
    ownedQuantity: 5,
    attendedQuantity: 1,
    remainingQuantity: 4,
    participationStatus: 'partial',
  };
  await storage.transact(operationsDb, ['events', 'members', 'ticketLots'], 0, tx => {
    tx.objectStore('events').put(operationRecord.event);
    tx.objectStore('members').put(operationRecord.member);
    tx.objectStore('ticketLots').put(operationLot);
  });
  const editedRevision = await tickets.updateTicket(operationsDb, operationLot.id, {
    attendedQuantity: 3,
    notes: '使用者手動補充',
  }, 1);
  let operationsState = await readAllStores(operationsDb);
  let operationEditedLot = operationsState.ticketLots.find(row => row.id === operationLot.id);
  if (editedRevision !== 2 || operationEditedLot.attendedQuantity !== 3 || operationEditedLot.remainingQuantity !== 2
      || operationEditedLot.participationStatus !== 'partial' || operationEditedLot.notes !== '使用者手動補充'
      || operationEditedLot.userEdits.attendedQuantity?.previous !== 1 || operationEditedLot.userEdits.notes?.value !== '使用者手動補充') {
    throw new Error('ticket edit did not preserve a partial attendance and audit its changes');
  }
  report.checks.push('ticket edit recalculates partial attendance and records user edits');

  const deletedRevision = await tickets.softDeleteTicket(operationsDb, operationLot.id, editedRevision);
  operationsState = await readAllStores(operationsDb);
  const deletion = operationsState.deletedRecords.find(row => row.originalId === operationLot.id);
  if (deletedRevision !== 3 || !deletion || !operationsState.ticketLots.find(row => row.id === operationLot.id)?.deletedAt) {
    throw new Error('ticket soft-delete did not create a tombstone');
  }
  const retryPrepared = await imports.prepareImport(importText);
  const retryImport = await imports.confirmImport(operationsDb, retryPrepared, undefined, deletedRevision);
  operationsState = await readAllStores(operationsDb);
  operationEditedLot = operationsState.ticketLots.find(row => row.id === operationLot.id);
  if (retryImport.savedLots !== 0 || !operationEditedLot.deletedAt || operationEditedLot.attendedQuantity !== 3
      || !operationsState.deletedRecords.some(row => row.originalId === operationLot.id)) {
    throw new Error('reimport revived a ticket that the user moved to the recycle bin');
  }
  const restoredRevision = await tickets.restoreTicket(operationsDb, deletion.id, retryImport.revision);
  operationsState = await readAllStores(operationsDb);
  operationEditedLot = operationsState.ticketLots.find(row => row.id === operationLot.id);
  const restoredDeletion = operationsState.deletedRecords.find(row => row.id === deletion.id);
  if (restoredRevision !== 5 || operationEditedLot.deletedAt !== null
      || restoredDeletion?.status !== 'restored' || tickets.joinDeletedRows(operationsState).length !== 0
      || operationEditedLot.attendedQuantity !== 3 || operationEditedLot.notes !== '使用者手動補充') {
    throw new Error('ticket restore did not recover the edited ticket and close its recycle-bin entry');
  }
  report.checks.push('soft-delete tombstone blocks reimport and restores the edited ticket');

  const dateOperationsDbName = 'ticketly-date-confirmation-test';
  const dateOperationsDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(dateOperationsDbName, version) });
  const dateEvent = {
    id: 'date-confirm-event', name: '日期確認測試活動', date: null, dateText: '日期待確認',
    dateConfidence: 'unknown', venue: '東京', format: 'physical', activityType: 'handshake',
  };
  const dateLot = id => ({
    id, eventId: dateEvent.id, eventDate: null, eventDateText: '日期待確認', dateConfidence: 'unknown',
    memberId: operationRecord.member.id, part: 1, benefit: '通常', format: 'physical',
    activityType: 'handshake', ownedQuantity: 1, attendedQuantity: 0, remainingQuantity: 1,
    participationStatus: 'unattended', notes: '', source: { kind: 'manual', sourceRecordId: id },
    userEdits: {}, deletedAt: null,
  });
  await storage.transact(dateOperationsDb, ['deletedRecords', 'events', 'ticketLots'], 0, tx => {
    tx.objectStore('events').put(dateEvent);
    tx.objectStore('ticketLots').put(dateLot('date-confirm-target'));
    tx.objectStore('ticketLots').put(dateLot('date-confirm-active-sibling'));
    tx.objectStore('ticketLots').put({
      ...dateLot('date-confirm-preconfirmed-sibling'),
      eventDate: '2026-11-20', eventDateText: '2026-11-20', dateConfidence: 'confirmed',
      modifiedAt: '2026-11-19T12:00:00.000Z',
      userEdits: { notes: { previous: '', value: 'keep this audit', editedAt: '2026-11-19T12:00:00.000Z' } },
    });
    tx.objectStore('ticketLots').put({
      ...dateLot('date-confirm-deleted-sibling'), deletedAt: '2026-10-13T00:00:00.000Z',
    });
    tx.objectStore('deletedRecords').put({
      id: 'date-confirm-deletion', originalId: 'date-confirm-deleted-sibling',
      deletedAt: '2026-10-13T00:00:00.000Z', restoredAt: null, status: 'active', history: [],
    });
  });
  const dateRevision = await tickets.updateTicket(dateOperationsDb, 'date-confirm-target', {
    confirmEventDate: true, eventDate: '2026-11-20',
  }, 1);
  let dateState = await readAllStores(dateOperationsDb);
  const deletedSibling = dateState.ticketLots.find(row => row.id === 'date-confirm-deleted-sibling');
  const preconfirmedSibling = dateState.ticketLots.find(row => row.id === 'date-confirm-preconfirmed-sibling');
  if (dateRevision !== 2 || dateState.events.find(row => row.id === dateEvent.id)?.date !== '2026-11-20'
      || dateState.ticketLots.find(row => row.id === 'date-confirm-active-sibling')?.eventDate !== '2026-11-20'
      || preconfirmedSibling?.modifiedAt !== '2026-11-19T12:00:00.000Z'
      || preconfirmedSibling?.userEdits?.notes?.value !== 'keep this audit'
      || deletedSibling?.deletedAt !== '2026-10-13T00:00:00.000Z'
      || deletedSibling?.eventDate !== null || deletedSibling?.dateConfidence !== 'unknown'
      || deletedSibling?.userEdits?.eventDate) {
    throw new Error('confirming an event date modified an unrelated, already-confirmed, or soft-deleted ticket');
  }
  report.checks.push('event date confirmation preserves unrelated ticket audit and leaves soft-deleted siblings untouched');

  const reimportedRecord = {
    sourceRecordId: 'date-confirm-import-source',
    valid: true,
    event: { ...dateEvent },
    member: { ...operationRecord.member },
    ticketLot: {
      ...dateLot('date-confirm-imported-ticket'),
      source: { kind: 'withlive_physical', sourceRecordId: 'date-confirm-import-source' },
    },
  };
  const confirmedDateImport = await imports.confirmImport(dateOperationsDb, {
    source: 'withlive_physical',
    batch: { id: 'date-confirm-import-batch', source: 'withlive_physical', createdAt: '2026-10-14T00:00:00.000Z', recordCount: 1, warningCount: 0 },
    records: [reimportedRecord], warnings: [], duplicates: [],
  }, undefined, dateRevision);
  dateState = await readAllStores(dateOperationsDb);
  const importedDateLot = dateState.ticketLots.find(row => row.id === 'date-confirm-imported-ticket');
  const confirmedEvent = dateState.events.find(row => row.id === dateEvent.id);
  if (confirmedDateImport.revision !== 3 || confirmedEvent?.date !== '2026-11-20'
      || confirmedEvent?.dateConfidence !== 'confirmed'
      || confirmedEvent?.userEdits?.date?.value !== '2026-11-20'
      || importedDateLot?.eventDate !== '2026-11-20'
      || importedDateLot?.dateConfidence !== 'confirmed') {
    throw new Error('a later import overwrote the date confirmed by the user');
  }
  report.checks.push('later import preserves the confirmed event date and applies it to newly imported tickets');

  const dateRestoreRevision = await tickets.restoreTicket(dateOperationsDb, 'date-confirm-deletion', confirmedDateImport.revision);
  dateState = await readAllStores(dateOperationsDb);
  const restoredDateSibling = dateState.ticketLots.find(row => row.id === 'date-confirm-deleted-sibling');
  if (dateRestoreRevision !== 4 || restoredDateSibling?.deletedAt !== null
      || restoredDateSibling?.eventDate !== '2026-11-20'
      || restoredDateSibling?.dateConfidence !== 'confirmed'
      || restoredDateSibling?.userEdits?.eventDate?.value !== '2026-11-20') {
    throw new Error('restoring a deleted sibling did not adopt the event date already confirmed by the user');
  }
  report.checks.push('restored sibling adopts the event date previously confirmed by the user');
  dateOperationsDb.close();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dateOperationsDbName);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });

  operationsDb.close();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(operationsDbName);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });

  const backup = await import('../src/services/backup.mjs');

  const editedLot = { ...importedLot, id: 'backup-roundtrip-lot', notes: '手動修改備註', userEdits: { notes: true }, serialCode: 'SAMPLE_SERIAL_001' };
  await storage.transact(db, ['ticketLots', 'deletedRecords', 'settings'], await readRevision(), tx => {
    tx.objectStore('ticketLots').put(editedLot);
    tx.objectStore('deletedRecords').put({
      id: 'backup-tombstone', originalId: 'deleted-before-backup', deletedAt: '2026-01-12T00:00:00.000Z',
    });
    tx.objectStore('settings').put({ key: 'displayMode', value: 'compact' });
  });
  const backupDocument = await backup.exportJsonBackup(db);
  const backupText = JSON.stringify(backupDocument);
  const backupEvidence = {
    formatValid: backupDocument.format === 'ticketly-v2-json',
    versionValid: backupDocument.version === 1,
    tombstonePreserved: backupDocument.data.deletedRecords.some(row => row.id === 'backup-tombstone'),
    editedLotPreserved: backupDocument.data.ticketLots.some(row => row.notes === '手動修改備註' && row.userEdits?.notes),
    sensitiveOrControlDataPresent: /SAMPLE_SERIAL_001|databaseRevision|v1Migration|900000-/.test(backupText),
  };
  if (!backupEvidence.formatValid || !backupEvidence.versionValid || !backupEvidence.tombstonePreserved
      || !backupEvidence.editedLotPreserved
      || backupEvidence.sensitiveOrControlDataPresent) {
    throw new Error(`JSON backup invariant failed: ${JSON.stringify(backupEvidence)}`);
  }
  const preparedBackup = await backup.prepareBackupImport(backupText);
  const roundtripDbName = 'ticketly-backup-roundtrip-test';
  const roundtripDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(roundtripDbName, version) });
  try {
    const restored = await backup.restoreJsonBackup(roundtripDb, preparedBackup, 0);
    const roundtrip = await backup.exportJsonBackup(roundtripDb);
    if (!restored.verified || JSON.stringify(roundtrip.data) !== JSON.stringify(backupDocument.data)) {
      throw new Error('JSON backup round-trip changed user records');
    }
    report.checks.push('JSON backup round-trip restores edited, deleted, and source records');
  } finally {
    roundtripDb.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(roundtripDbName);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    });
  }

  // The round-trip lot was only needed for the backup above; later statistics checks count lots per member.
  await storage.transact(db, ['ticketLots'], await readRevision(), tx => { tx.objectStore('ticketLots').delete(editedLot.id); });

  const recycleDbName = 'ticketly-recycle-bin-contract-test';
  const recycleDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(recycleDbName, version) });
  try {
    const ticketApi = await import('../src/services/tickets.mjs');
    const readSnap = () => ticketApi.loadTicketSnapshot(recycleDb);
    const lot = (id, extra = {}) => ({
      id, eventId: 'rb-event', memberId: 'rb-member', eventDate: '2099-03-03', part: 1, ownedQuantity: 1,
      attendedQuantity: 0, remainingQuantity: 1, participationStatus: 'unattended', ticketComposition: [],
      format: 'physical', paymentStatus: 'paid', deletedAt: null, source: { kind: 'manual', sourceRecordId: id }, ...extra,
    });
    await storage.transact(recycleDb, ['events', 'members', 'ticketLots', 'deletedRecords'], 0, tx => {
      tx.objectStore('events').put({ id: 'rb-event', name: '回收桶合約', date: '2099-03-03', dateText: '2099-03-03', dateConfidence: 'confirmed', format: 'physical', activityType: 'handshake' });
      tx.objectStore('members').put({ id: 'rb-member', name: '回收桶成員' });
      for (const id of ['a/b', 'a_2Fb', 'z', 'long-' + 'x'.repeat(900), 'solo']) tx.objectStore('ticketLots').put(lot(id));
      // Legacy tombstone written by the old ID scheme for 'a/b'; it belongs to a restored deletion.
      tx.objectStore('deletedRecords').put({ id: 'deletion:a_2Fb', originalId: 'a/b', deletedAt: '2026-01-01T00:00:00.000Z', restoredAt: '2026-01-02T00:00:00.000Z', status: 'restored', history: [{ deletedAt: '2026-01-01T00:00:00.000Z' }, { restoredAt: '2026-01-02T00:00:00.000Z' }] });
      tx.objectStore('deletedRecords').put({ id: 'deletion:z', originalId: 'z', deletedAt: '2026-01-01T00:00:00.000Z', restoredAt: '2026-01-02T00:00:00.000Z', status: 'restored', history: [{ deletedAt: '2026-01-01T00:00:00.000Z' }, { restoredAt: '2026-01-02T00:00:00.000Z' }] });
    });
    const checkContract = async label => {
      const exported = await backup.exportJsonBackup(recycleDb);
      await backup.prepareBackupImport(JSON.stringify(exported)).catch(error => { throw new Error(`${label}: recycle-bin contract broken: ${error.message}`); });
    };
    // Codex P2-1: IDs whose old encoding collided must stay separate and individually restorable.
    for (const id of ['a/b', 'a_2Fb', 'long-' + 'x'.repeat(900)]) await ticketApi.softDeleteTicket(recycleDb, id, (await readSnap()).revision);
    let snap = await readSnap();
    const tombstoneIds = snap.deletedRecords.filter(row => row.status !== 'restored' || row.originalId === 'a/b').map(row => row.id);
    const activeOnes = snap.deletedRecords.filter(row => row.status === 'active');
    if (activeOnes.length !== 3 || new Set(snap.deletedRecords.map(row => row.id)).size !== snap.deletedRecords.length
        || new Set(activeOnes.map(row => row.originalId)).size !== 3
        || activeOnes.some(row => row.id.length > 1000) || ticketApi.joinDeletedRows(snap).length !== 3) {
      throw new Error(`tombstone IDs collided or were overwritten: ${JSON.stringify(tombstoneIds)}`);
    }
    // 'a/b' keeps its legacy record (history extended); 'a_2Fb' gets a different ID instead of overwriting it.
    if (!snap.deletedRecords.some(row => row.id === 'deletion:a_2Fb' && row.originalId === 'a/b' && row.status === 'active' && row.history.length === 3)
        || !snap.deletedRecords.some(row => row.id === 'deletion:v2:a_2Fb' && row.originalId === 'a_2Fb' && row.status === 'active')) {
      throw new Error('legacy colliding tombstone was overwritten or not reused for its own ticket');
    }
    await checkContract('after colliding deletes');
    const aTomb = activeOnes.find(row => row.originalId === 'a_2Fb');
    const bTomb = activeOnes.find(row => row.originalId === 'a/b');
    await ticketApi.restoreTicket(recycleDb, aTomb.id, (await readSnap()).revision);
    snap = await readSnap();
    if (snap.ticketLots.find(row => row.id === 'a_2Fb').deletedAt || !snap.ticketLots.find(row => row.id === 'a/b').deletedAt) {
      throw new Error('restoring one colliding ticket changed the other');
    }
    await ticketApi.restoreTicket(recycleDb, bTomb.id, (await readSnap()).revision);
    await ticketApi.softDeleteTicket(recycleDb, 'a/b', (await readSnap()).revision);
    snap = await readSnap();
    const again = snap.deletedRecords.find(row => row.originalId === 'a/b' && row.status === 'active');
    // 'a/b' already owned a legacy tombstone, so delete -> restore -> delete keeps one record and its full history.
    if (!again || again.id !== bTomb.id || again.history.length < 3
        || snap.deletedRecords.filter(row => row.originalId === 'a/b' && row.status === 'active').length !== 1) {
      throw new Error('delete/restore/delete lost history or duplicated the tombstone');
    }
    await ticketApi.softDeleteTicket(recycleDb, 'z', (await readSnap()).revision);
    snap = await readSnap();
    if (snap.deletedRecords.filter(row => row.originalId === 'z').length !== 1
        || snap.deletedRecords.find(row => row.originalId === 'z').id !== 'deletion:z') {
      throw new Error('legacy tombstone was not reused for its own ticket');
    }
    await checkContract('after delete/restore/delete');

    // Concurrent operations on one revision: exactly one wins and the recycle bin stays consistent.
    const raceRevision = (await readSnap()).revision;
    const race = await Promise.allSettled([
      ticketApi.softDeleteTicket(recycleDb, 'solo', raceRevision),
      ticketApi.updateTicket(recycleDb, 'solo', { ownedQuantity: 5 }, raceRevision),
      ticketApi.softDeleteTicket(recycleDb, 'solo', raceRevision),
      ticketApi.restoreTicket(recycleDb, 'deletion:v2:solo', raceRevision),
    ]);
    if (race.filter(item => item.status === 'fulfilled').length !== 1) {
      throw new Error(`concurrent operations did not serialize: ${JSON.stringify(race.map(item => item.status))}`);
    }
    await checkContract('after concurrent operations');

    // Concurrent duplicate imports: one write wins; the retry is skipped, never double-counted.
    const importPrepared = await imports.prepareImport(importText);
    const importRevision = (await readSnap()).revision;
    const importRace = await Promise.allSettled([
      imports.confirmImport(recycleDb, importPrepared, undefined, importRevision),
      imports.confirmImport(recycleDb, importPrepared, undefined, importRevision),
    ]);
    if (importRace.filter(item => item.status === 'fulfilled').length !== 1
        || importRace.find(item => item.status === 'rejected')?.reason?.code !== 'REVISION_CONFLICT') {
      throw new Error('parallel imports did not conflict cleanly');
    }
    const retry = await imports.confirmImport(recycleDb, importPrepared, undefined, (await readSnap()).revision);
    const importedCount = (await readSnap()).ticketLots.filter(row => row.id === importPrepared.records[0].ticketLot.id).length;
    if (retry.savedLots !== 0 || importedCount !== 1) throw new Error('parallel import retry double-counted a ticket');
    await checkContract('after parallel imports');

    // Backup round trip with deleted tickets, then contradictory archives must not touch the database.
    const exported = await backup.exportJsonBackup(recycleDb);
    const exportedText = JSON.stringify(exported);
    const target = 'ticketly-recycle-bin-target';
    const targetDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(target, version) });
    try {
      await backup.restoreJsonBackup(targetDb, await backup.prepareBackupImport(exportedText), 0);
      if (JSON.stringify((await backup.exportJsonBackup(targetDb)).data) !== JSON.stringify(exported.data)) {
        throw new Error('recycle-bin backup round trip changed data');
      }
      const before = JSON.stringify(await ticketApi.loadTicketSnapshot(targetDb));
      const contradictory = JSON.parse(exportedText);
      contradictory.data.deletedRecords = contradictory.data.deletedRecords.filter(row => row.originalId !== 'a/b');
      let rejection;
      try { await backup.prepareBackupImport(JSON.stringify(contradictory)); } catch (error) { rejection = error; }
      if (!/沒有對應紀錄/.test(rejection?.message || '')) throw new Error('case A (deletedAt without tombstone) was accepted');
      // Bypass the preview stage entirely: restore itself must also refuse, before clearing anything.
      let direct;
      try {
        await backup.restoreJsonBackup(targetDb, { kind: 'ticketly-v2-json', data: contradictory.data }, (await ticketApi.loadTicketSnapshot(targetDb)).revision);
      } catch (error) { direct = error; }
      const caseB = JSON.parse(exportedText);
      caseB.data.ticketLots.find(row => row.id === 'z').deletedAt = null;
      caseB.data.deletedRecords.find(row => row.originalId === 'z').status = 'active';
      caseB.data.deletedRecords.find(row => row.originalId === 'z').restoredAt = null;
      let rejectionB;
      try { await backup.prepareBackupImport(JSON.stringify(caseB)); } catch (error) { rejectionB = error; }
      if (!direct || !/未標記刪除/.test(rejectionB?.message || '')
          || JSON.stringify(await ticketApi.loadTicketSnapshot(targetDb)) !== before) {
        throw new Error('contradictory backup was accepted or changed the database');
      }
    } finally {
      targetDb.close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(target);
        request.onsuccess = resolve; request.onerror = () => reject(request.error);
      });
    }
    report.checks.push('recycle bin: colliding IDs stay separate, legacy tombstones reused, contradictory backups rejected, races serialize');
  } finally {
    recycleDb.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(recycleDbName);
      request.onsuccess = resolve; request.onerror = () => reject(request.error);
    });
  }

  const repairDbName = 'ticketly-recycle-repair-test';
  const repairDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(repairDbName, version) });
  try {
    const ticketApi = await import('../src/services/tickets.mjs');
    const bin = await import('../src/services/recycle-bin.mjs');
    const lot = (id, extra = {}) => ({
      id, eventId: 'rp-event', memberId: 'rp-member', eventDate: '2099-04-04', part: 1, ownedQuantity: 1,
      attendedQuantity: 0, remainingQuantity: 1, participationStatus: 'unattended', ticketComposition: [],
      format: 'physical', paymentStatus: 'paid', deletedAt: null, source: { kind: 'manual', sourceRecordId: id }, ...extra,
    });
    // State left behind by the previous importer: A = deleted without tombstone, B = active tombstone on a live ticket.
    await storage.transact(repairDb, ['events', 'members', 'ticketLots', 'deletedRecords'], 0, tx => {
      tx.objectStore('events').put({ id: 'rp-event', name: '修復', date: '2099-04-04', dateText: '2099-04-04', dateConfidence: 'confirmed', format: 'physical', activityType: 'handshake' });
      tx.objectStore('members').put({ id: 'rp-member', name: '修復成員' });
      tx.objectStore('ticketLots').put(lot('orphan-deleted', { deletedAt: '2026-02-02T00:00:00.000Z' }));
      tx.objectStore('ticketLots').put(lot('live-with-tombstone'));
      tx.objectStore('ticketLots').put(lot('healthy'));
      tx.objectStore('deletedRecords').put({ id: 'stray', originalId: 'live-with-tombstone', deletedAt: '2026-02-01T00:00:00.000Z', restoredAt: null, status: 'active', history: [] });
    });
    let snapshot = await ticketApi.loadTicketSnapshot(repairDb);
    const issues = bin.inspectRecycleBin(snapshot);
    if (issues.missingTombstone.length !== 1 || issues.strayActive.length !== 1) throw new Error('inspect did not find both contradictions');
    let exportError;
    try { await backup.exportJsonBackup(repairDb); } catch (error) { exportError = error; }
    if (exportError?.code !== 'RECYCLE_BIN_INCONSISTENT' || !/修復回收桶/.test(exportError.message)) {
      throw new Error('export produced (or mis-reported) a backup this version cannot restore');
    }
    const before = JSON.stringify(snapshot.ticketLots);
    const repaired = await bin.repairRecycleBin(repairDb, snapshot, snapshot.revision);
    snapshot = await ticketApi.loadTicketSnapshot(repairDb);
    if (repaired.repaired !== 2 || JSON.stringify(snapshot.ticketLots) !== before
        || bin.inspectRecycleBin(snapshot).count !== 0
        || !snapshot.deletedRecords.some(row => row.originalId === 'orphan-deleted' && row.status === 'active')
        || snapshot.deletedRecords.find(row => row.id === 'stray')?.status !== 'restored'
        || ticketApi.joinDeletedRows(snapshot).length !== 1) {
      throw new Error('repair changed tickets or left the recycle bin inconsistent');
    }
    const repairedBackup = await backup.exportJsonBackup(repairDb);
    await backup.prepareBackupImport(JSON.stringify(repairedBackup));
    // The recreated tombstone is restorable and a second repair is a no-op.
    const noop = await bin.repairRecycleBin(repairDb, snapshot, snapshot.revision);
    if (noop.repaired !== 0) throw new Error('second repair was not a no-op');
    await ticketApi.restoreTicket(repairDb, snapshot.deletedRecords.find(row => row.originalId === 'orphan-deleted').id, snapshot.revision);
    // Duplicate active tombstones are refused, never guessed at.
    snapshot = await ticketApi.loadTicketSnapshot(repairDb);
    await storage.transact(repairDb, ['ticketLots', 'deletedRecords'], snapshot.revision, tx => {
      tx.objectStore('ticketLots').put(lot('dup', { deletedAt: '2026-02-03T00:00:00.000Z' }));
      for (const id of ['dup-a', 'dup-b']) tx.objectStore('deletedRecords').put({ id, originalId: 'dup', deletedAt: '2026-02-03T00:00:00.000Z', restoredAt: null, status: 'active', history: [] });
      tx.objectStore('ticketLots').put(lot('needs-repair', { deletedAt: '2026-02-04T00:00:00.000Z' }));
    });
    snapshot = await ticketApi.loadTicketSnapshot(repairDb);
    const frozen = JSON.stringify(snapshot.deletedRecords);
    let refused;
    try { await bin.repairRecycleBin(repairDb, snapshot, snapshot.revision); } catch (error) { refused = error; }
    if (!refused || JSON.stringify((await ticketApi.loadTicketSnapshot(repairDb)).deletedRecords) !== frozen) {
      throw new Error('repair guessed at duplicate active tombstones or changed data before refusing');
    }
    report.checks.push('recycle bin repair: export refuses unrestorable state, additive explicit repair, duplicates refused');
  } finally {
    repairDb.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(repairDbName);
      request.onsuccess = resolve; request.onerror = () => reject(request.error);
    });
  }

  const verificationDbName = 'ticketly-backup-verification-rollback-test';
  const verificationDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(verificationDbName, version) });
  try {
    await storage.transact(verificationDb, ['events', 'settings'], 0, tx => {
      tx.objectStore('events').put({ id: 'keep-after-verification-failure', name: '還原核對失敗時保留' });
      tx.objectStore('settings').put({ key: 'v1Migration', value: { sourceDigest: 'preserve-this-marker' } });
    });
    const beforeVerificationFailure = await backup.exportJsonBackup(verificationDb);
    let verificationReads = 0;
    let verificationError;
    try {
      await backup.restoreJsonBackup(verificationDb, preparedBackup, 1, {
        snapshotReader: async targetDb => {
          const snapshot = await readAllStores(targetDb);
          verificationReads += 1;
          if (verificationReads === 1) snapshot.importBatches = [];
          return snapshot;
        },
      });
    } catch (error) { verificationError = error; }
    const afterVerificationFailure = await backup.exportJsonBackup(verificationDb);
    const restoredRawState = await readAllStores(verificationDb);
    if (verificationError?.code !== 'BACKUP_RESTORE_VERIFICATION_FAILED' || verificationError.rolledBack !== true
        || JSON.stringify(afterVerificationFailure.data) !== JSON.stringify(beforeVerificationFailure.data)
        || !restoredRawState.settings.some(row => row.key === 'v1Migration' && row.value.sourceDigest === 'preserve-this-marker')) {
      throw new Error('backup verification failure did not restore the prior database state');
    }
    report.checks.push('backup verification failure rolls back to the prior database state');
  } finally {
    verificationDb.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(verificationDbName);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    });
  }

  const rollbackDbName = 'ticketly-backup-rollback-test';
  const rollbackDb = await storage.openTicketlyDb({ open: (_, version) => indexedDB.open(rollbackDbName, version) });
  try {
    await storage.transact(rollbackDb, ['events'], 0, tx => {
      tx.objectStore('events').put({ id: 'keep-event', name: '保留原資料' });
    });
    const beforeFailedRestore = await backup.exportJsonBackup(rollbackDb);
    let restoreConflict;
    try { await backup.restoreJsonBackup(rollbackDb, preparedBackup, 0); }
    catch (error) { restoreConflict = error; }
    const afterFailedRestore = await backup.exportJsonBackup(rollbackDb);
    if (restoreConflict?.code !== 'REVISION_CONFLICT'
        || JSON.stringify(afterFailedRestore.data) !== JSON.stringify(beforeFailedRestore.data)) {
      throw new Error('failed JSON restore changed the destination database');
    }
    report.checks.push('failed JSON restore leaves the destination database unchanged');
  } finally {
    rollbackDb.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(rollbackDbName);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    });
  }

  const statistics = await import('../src/services/statistics.mjs');
  const analytics = statistics.calculateStatistics({
    events: [],
    members: [{ id: 'analytics-member', name: '測試成員' }],
    deletedRecords: [],
    ticketLots: [{
      id: 'analytics-lot', eventId: 'analytics-event', eventDate: '2020-12-31', importedAt: '2026-10-13T00:00:00Z',
      memberId: 'analytics-member', part: 1, format: 'physical', source: { kind: 'withlive_physical' },
      wonQuantity: null, ownedQuantity: 5, attendedQuantity: 2, remainingQuantity: 3, participationStatus: 'partial',
    }],
  });
  if (analytics.daily[0]?.date !== '2020-12-31' || analytics.summary.ownedQuantity !== 5
      || analytics.summary.attendedQuantity !== 2 || analytics.summary.participationParts !== 1) {
    throw new Error('statistics failed to preserve event-date and ticket-versus-part totals');
  }
  report.checks.push('event-date statistics preserve 2020 dates and count one attended part separately from five tickets');

  const linkedAnalytics = statistics.calculateStatistics({
    events: [], members: [{ id: 'linked-member', name: '測試成員' }], deletedRecords: [],
    sourceLinks: [{ leftId: 'shop-lot', rightId: 'live-lot', canonicalId: 'live-lot', status: 'confirmed' }],
    ticketLots: [
      { id: 'shop-lot', eventDate: '2025-05-01', memberId: 'linked-member', part: 1, format: 'physical', source: { kind: 'official_shop_details' }, wonQuantity: 5, ownedQuantity: null, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown' },
      { id: 'live-lot', eventDate: '2025-05-01', memberId: 'linked-member', part: 1, format: 'physical', source: { kind: 'withlive_physical' }, wonQuantity: null, ownedQuantity: 5, attendedQuantity: 2, remainingQuantity: 3, participationStatus: 'partial' },
    ],
  });
  if (linkedAnalytics.summary.wonQuantity !== 5 || linkedAnalytics.summary.ownedQuantity !== 5
      || linkedAnalytics.summary.attendedQuantity !== 2 || linkedAnalytics.summary.lots !== 1) {
    throw new Error('confirmed source link changed unified statistics');
  }
  report.checks.push('confirmed source links combine complementary shop and WithLIVE statistics once');

  const sales = await import('../src/sales/adapter.mjs');
  const salesFixtures = Object.fromEntries(await Promise.all(['members', 'places', 'membersecs', 'entmasters'].map(async name => [
    name,
    await (await fetch(`/tests/fixtures/sales/${name}.json`, { credentials: 'omit', referrerPolicy: 'no-referrer' })).json(),
  ])));
  const salesCalls = [];
  const salesSnapshot = await sales.getSalesSnapshot('akb48-69th', async (url, options) => {
    salesCalls.push({ url: new URL(url, location.href), options });
    const resource = new URL(url, location.href).pathname.split('/').pop();
    return new Response(JSON.stringify(salesFixtures[resource]), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-ticketly-fetched-at': '2026-10-14T12:00:00.000Z' },
    });
  }, () => Date.parse('2026-10-14T12:00:00Z'), { cache: new Map() });
  const salesRows = sales.mapSalesRows(salesSnapshot);
  if (salesSnapshot.status !== 'fresh' || salesRows.length !== 4
      || JSON.stringify(salesRows.map(row => row.status)) !== JSON.stringify(['available', 'remaining_few', 'sold_out', 'unknown'])
      || Object.hasOwn(salesRows[0], 'remainingCount')
      || !salesCalls.every(call => call.url.origin === location.origin && call.options.credentials === 'omit')) {
    throw new Error('sales adapter did not preserve same-origin, public-only availability semantics');
  }
  report.checks.push('sales adapter uses same-origin requests and maps availability without remaining counts');

  let linkSnapshot = await tickets.loadTicketSnapshot(db);
  if (!Array.isArray(linkSnapshot.sourceLinks)) throw new Error('main ticket snapshot omitted persisted source links');
  const linkWrite = await storage.transact(db, ['events', 'members', 'sourceLinks', 'ticketLots'], linkSnapshot.revision, tx => {
    tx.objectStore('events').put({ id: 'source-link-event', name: '合成活動', date: '2025-05-01', dateConfidence: 'confirmed' });
    tx.objectStore('members').put({ id: 'source-link-member', name: '合成成員', group: 'AKB48' });
    tx.objectStore('ticketLots').put({ id: 'shop-source-lot', eventId: 'source-link-event', eventDate: '2025-05-01', dateConfidence: 'confirmed', memberId: 'source-link-member', part: 1, source: { kind: 'official_shop_details' }, wonQuantity: 2, ownedQuantity: null, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown', deletedAt: null });
    tx.objectStore('ticketLots').put({ id: 'live-source-lot', eventId: 'source-link-event', eventDate: '2025-05-01', dateConfidence: 'confirmed', memberId: 'source-link-member', part: 1, source: { kind: 'withlive_physical' }, wonQuantity: null, ownedQuantity: 2, attendedQuantity: 1, remainingQuantity: 1, participationStatus: 'partial', deletedAt: null });
  });
  linkSnapshot = await tickets.loadTicketSnapshot(db);
  const unlinkedStats = statistics.calculateStatistics(linkSnapshot, { memberId: 'source-link-member' });
  if (unlinkedStats.summary.lots !== 2) throw new Error('unlinked sources must stay separate in statistics');
  // A confirmed link written by an earlier build still merges the two sources once.
  await storage.transact(db, ['sourceLinks'], linkWrite.revision, tx => {
    tx.objectStore('sourceLinks').put({ id: 'browser-confirmed-link', leftId: 'shop-source-lot', rightId: 'live-source-lot', canonicalId: 'live-source-lot', status: 'confirmed' });
  });
  linkSnapshot = await tickets.loadTicketSnapshot(db);
  const confirmedStats = statistics.calculateStatistics(linkSnapshot, { memberId: 'source-link-member' });
  if (confirmedStats.summary.lots !== 1 || confirmedStats.summary.wonQuantity !== 2
      || confirmedStats.summary.ownedQuantity !== 2 || confirmedStats.summary.attendedQuantity !== 1) {
    throw new Error('user-confirmed Shop/WithLIVE link was not merged once in statistics');
  }
  report.checks.push('previously confirmed source links still merge the two sources once');

  db.close();
  report.status = 'pass';
} catch (error) {
  report.status = 'fail';
  report.message = String(error?.stack || error);
}
