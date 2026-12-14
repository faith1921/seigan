import { buildYearReview } from '../../services/year-review/build.mjs';
import { defaultTier } from '../../services/year-review/records.mjs';
import { say } from '../../services/year-review/wording.mjs';
import { assignColors } from '../../services/year-review/colors.mjs';
import { attachPhotos, officialPhotoPath, photoKey, squarePhoto } from './photos.mjs';
import { MEMBER_PHOTOS } from './photo-manifest.mjs';
import { availablePages, formatLongDate, treasureChoices } from './slides.mjs';
import { OUTRO_MODES, outroMode } from '../../services/year-review/picks.mjs';
import { availableQuips } from '../../services/year-review/picks.mjs';
import { createRace, supportedVideoType } from './race.mjs';
import { svgToPngBlob, canvasToBlob, deliverFile } from './export.mjs';
import { fmt, text } from './svg.mjs';
import { normalizeShareQuote, recommendedShareType, sharePolicy, SHARE_TYPE_CHOICES } from './share-policy.mjs';
import { buildMonthGrid, EMPTY_MONTH_NOTES, memberFromPick, monthNoteCandidates, normalizeMonthNote, pickKey } from '../../services/year-review/month-grid.mjs';
import { buildMonthReviewPost, defaultMonthReviewTag, japanToday, MONTH_REVIEW_TAGS } from '../../services/year-review/share-copy.mjs';

/**
 * Full-screen story player for #review/2026. The generated review is saved on this device and replayed as it was
 * until the user asks to regenerate it. The only writes are that saved copy and the per-member preferences (colour, 完売級別, photo).
 */

const STYLE_KEY = 'reviewMemberStyle';
const SAVED_VERSION = 5;   // main.mjs checks the same number; bump both when the model changes
const savedKey = year => `reviewSaved:${year}`;
const SHARE_TYPE_COPY = Object.freeze({ solo: 'share.typeSolo', lean: 'share.typeLean', dd: 'share.typeDD', box: 'share.typeBox' });
let current = null;

function shareCardDraft(value = {}) {
  const saved = value?.shareCard || value || {};
  return {
    quote: normalizeShareQuote(saved.quote),
    typeChoice: SHARE_TYPE_CHOICES.includes(saved.typeChoice) ? saved.typeChoice : 'auto',
    showDraws: saved.showDraws !== false,
    quip: ['dry', 'legs'].includes(saved.quip) ? saved.quip : 'off',
  };
}

/** The player's own words and picks that ride along with the saved review (never counted anywhere). */
function extrasDraft(value) {
  const saved = value || {};
  const clip = (text, limit) => Array.from(String(text || '').replace(/[\r\n\t ]+/g, ' ').trim()).slice(0, limit).join('');
  const favorite = saved.favorite && /^\d{4}-\d{2}-\d{2}$/.test(saved.favorite.date || '') && saved.favorite.name
    ? { date: saved.favorite.date, name: String(saved.favorite.name) } : null;
  return { nextYear: clip(saved.nextYear, 60), keyword: clip(saved.keyword, 36), outroText: clip(saved.outroText, 36), favorite };
}

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function button(label, className, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function readPreferences(db, year) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['importBatches', 'settings'], 'readonly');
    const batches = transaction.objectStore('importBatches').getAll();
    const styles = transaction.objectStore('settings').get(STYLE_KEY);
    const saved = transaction.objectStore('settings').get(savedKey(year));
    transaction.oncomplete = () => resolve({
      importBatches: batches.result || [], memberStyles: styles.result?.value || {},
      saved: saved.result?.value?.version === SAVED_VERSION ? saved.result.value.model : null,
    });
    transaction.onerror = () => reject(transaction.error);
  });
}

/** Review settings are display-only, so they skip the data revision counter (no false "changed in another tab"). */
function savePreference(db, key, value) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['settings'], 'readwrite');
    transaction.objectStore('settings').put({ key, value });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

/** Review drafts already live in reviewSaved; strip photo URLs, which are loaded again from settings on replay. */
function saveReviewDraft(db, year, model) {
  const { audit: _audit, ...withoutAudit } = model;
  const saved = {
    ...withoutAudit,
    members: (model.members || []).map(({ photo: _photo, ...member }) => member),
    signOnlyMembers: (model.signOnlyMembers || []).map(({ photo: _photo, ...member }) => member),
  };
  return savePreference(db, savedKey(year), { version: SAVED_VERSION, model: saved });
}

/** A saved review keeps its numbers; colours, 完売級別 and photos follow the current settings. */
function replay(saved, memberStyles) {
  assignColors(saved.members, memberStyles);
  for (const member of saved.members) member.tier = defaultTier(member.name);   // 級別 is built in; an old saved custom tier is ignored
  return saved;
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Count the numbers up. Returns a function that settles them on their real values immediately. */
function rollNumbers(svg) {
  const targets = [...svg.querySelectorAll('[data-count]')];
  let frame = 0;
  let timer = 0;
  const settle = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    for (const target of targets) target.textContent = target.dataset.final;
  };
  if (reducedMotion() || document.hidden) return settle;
  const start = performance.now();
  const tick = now => {
    const t = Math.min(1, (now - start) / 900);
    if (t >= 1) { settle(); return; }
    const eased = 1 - (1 - t) ** 3;
    for (const target of targets) target.textContent = `${target.dataset.prefix}${fmt(Math.round(Number(target.dataset.count) * eased))}${target.dataset.suffix}`;
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  // A throttled tab may stop delivering animation frames; never leave a half-counted number on screen.
  timer = setTimeout(settle, 1100);
  return settle;
}

export function closeYearReview() {
  if (!current) return;
  current.dispose();
  current = null;
}

export async function openYearReview({ db, snapshot, year = 2026, regenerate = false, initialPageId = 'cover', onClose = () => {}, onGenerated = () => {} }) {
  closeYearReview();
  const overlay = element('div', 'yr');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', say('player.label', { 年: year }));
  const progress = element('div', 'yr-progress');
  const stage = element('div', 'yr-stage');
  const toolbar = element('div', 'yr-toolbar');
  const status = element('p', 'yr-status');
  status.setAttribute('role', 'status');
  const panel = element('div', 'yr-panel');
  panel.hidden = true;
  const picker = element('div', 'yr-panel yr-picker');   // the member chooser for a 12 格 cell
  picker.hidden = true;
  const top = element('div', 'yr-top');
  const closeButton = button('✕', 'yr-close', () => onClose());
  closeButton.setAttribute('aria-label', say('player.close'));
  top.append(progress, closeButton);
  overlay.append(top, stage, status, toolbar, panel, picker);
  // Swipes inside the review must not reach the app's pull-to-refresh or drawer gestures.
  for (const type of ['touchstart', 'touchmove', 'touchend']) overlay.addEventListener(type, event => event.stopPropagation(), { passive: true });
  document.body.append(overlay);
  document.documentElement.classList.add('yr-open');

  let race = null;
  let stopRolling = () => {};
  let recording = false;
  let showTicketCounts = false;
  let signPick = 0;   // 簽名收藏 picker survives a hide-switch redraw
  /** Hidden counts is a global mode: every page, export and race frame renders the hidden version. */
  const privatePolicy = () => (showTicketCounts ? undefined : sharePolicy(false));
  let videoCache = null;
  let index = 0;
  let monthlySaveTimer = 0;
  let shareSaveTimer = 0;
  let flushMonthlyNotes = () => {};
  let flushShareCard = () => {};
  const instance = {
    dispose() {
      race?.destroy();
      flushMonthlyNotes();
      flushShareCard();
      stopRolling();
      document.removeEventListener('keydown', onKey);
      document.documentElement.classList.remove('yr-open');
      overlay.remove();
    },
  };
  current = instance;

  let preferences;
  let model;
  try {
    preferences = await readPreferences(db, year);
    if (preferences.saved && !regenerate) model = replay(preferences.saved, preferences.memberStyles);
    else {
      model = buildYearReview({ ...snapshot, importBatches: preferences.importBatches }, { year, memberStyles: preferences.memberStyles });
      if (model.totals.tickets) {
        model.monthlyNotes = { ...(preferences.saved?.monthlyNotes || {}) };
        model.monthlyPicks = { ...(preferences.saved?.monthlyPicks || {}) };
        model.extras = extrasDraft(preferences.saved?.extras);
        model.shareCard = shareCardDraft(preferences.saved?.shareCard);
        await saveReviewDraft(db, year, model);
        onGenerated();
      }
    }
  } catch (error) {
    stage.append(element('p', 'yr-empty', say('player.buildError', { 原因: error?.message || String(error) })));
    return overlay;
  }
  if (current !== instance) return overlay;
  model.monthlyNotes = { ...(model.monthlyNotes || {}) };
  model.extras = extrasDraft(model.extras || preferences.saved?.extras);
  model.monthlyPicks = { ...(model.monthlyPicks || {}) };   // hand-picked faces for the 12 格 card, saved with the notes
  // Runtime-only: the loaded faces of people picked by hand who are not in this year's records (never saved).
  // Runtime view switches (never saved): 顯示結語 is on by default.
  Object.defineProperty(model, 'view', { value: { outroMode: 'auto' }, enumerable: false, writable: true });
  Object.defineProperty(model, 'pickMembers', { value: new Map(), enumerable: false, writable: true });
  model.shareCard = shareCardDraft(model.shareCard || preferences.saved?.shareCard);
  if (!model.totals.tickets) {
    stage.append(element('p', 'yr-empty', say('player.noData', { 年: year })));
    return overlay;
  }
  // Every face is loaded before the first page, so none pops in halfway through the race.
  stage.append(element('p', 'yr-empty', say('player.loading')));
  await attachPhotos([...model.members, ...(model.signOnlyMembers || [])], preferences.memberStyles);
  if (current !== instance) return overlay;
  let pages = availablePages(model);

  /** Make sure a hand-picked person has a face (official photo or own upload) to draw. */
  async function ensurePickMember(pick) {
    const base = memberFromPick(model, pick);
    if (!base || model.members.includes(base) || model.pickMembers.has(pickKey(pick.name))) return;
    await attachPhotos([base], preferences.memberStyles);
    model.pickMembers.set(pickKey(pick.name), base);
  }
  for (const pick of Object.values(model.monthlyPicks)) await ensurePickMember(pick);

  /** Everyone who can be put into a month: this year's people, the app's member directory, the official-photo members. */
  function memberChoices() {
    const seen = new Map();
    const add = (name, id) => { const key = photoKey(name); if (name && !seen.has(key)) seen.set(key, { name, id: id || null }); };
    for (const member of model.members) add(member.name, member.id);
    const own = [...seen.keys()];
    for (const member of snapshot?.members || []) add(member.name, member.id);
    for (const name of Object.keys(MEMBER_PHOTOS)) add(name, null);
    const rest = [...seen.entries()].filter(([key]) => !own.includes(key)).map(([, value]) => value).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    return [...own.map(key => seen.get(key)), ...rest];
  }

  function announce(message) { status.textContent = message; }

  function eventDayCount() {
    const dates = new Set();
    const yearText = String(model.year);
    for (const day of model.days || []) {
      const date = String(day.date || '');
      const members = day.activityMemberIds || (day.dateBasis === 'event' ? day.members?.map(member => member.id) : []);
      if (date.startsWith(`${yearText}-`) && date <= model.todayJapan && members?.length) dates.add(date);
    }
    return dates.size;
  }

  function createMonthsComposer() {
    const months = buildMonthGrid(model);
    for (const month of months) {
      const key = String(month.month);
      if (!Object.hasOwn(model.monthlyNotes, key)) model.monthlyNotes[key] = month.note;
    }

    const composer = element('section', 'yr-month-composer');
    composer.setAttribute('aria-label', say('months.composerLabel'));
    const controls = element('div', 'yr-month-copy-options');
    const language = element('select', 'yr-month-language');
    language.setAttribute('aria-label', say('months.languageLabel'));
    for (const [value, label] of [['zh', say('months.languageZh')], ['ja', say('months.languageJa')]]) {
      const option = element('option', '', label);
      option.value = value;
      language.append(option);
    }
    const languageLabel = element('label', 'yr-month-field');
    languageLabel.append(element('span', '', say('months.languageLabel')), language);

    const tag = element('select', 'yr-month-tag');
    tag.setAttribute('aria-label', say('months.tagLabel'));
    for (const value of [MONTH_REVIEW_TAGS.early, MONTH_REVIEW_TAGS.late]) {
      const option = element('option', '', value);
      option.value = value;
      tag.append(option);
    }
    tag.value = defaultMonthReviewTag(japanToday());
    const tagLabel = element('label', 'yr-month-field yr-month-tag-field');
    tagLabel.append(element('span', '', say('months.tagLabel')), tag);
    const newTag = element('small', 'yr-month-new-tag', say('months.newTag'));

    const post = element('textarea', 'yr-month-post');
    post.rows = 2;
    post.maxLength = 1000;
    post.setAttribute('aria-label', say('months.postLabel'));
    // The "answer me" sentence at the end of the post: on by default; text only, never in an image or a video.
    const inviteSwitch = element('label', 'yr-action-extra yr-invite-switch');
    const inviteBox = element('input', 'yr-invite');
    inviteBox.type = 'checkbox';
    inviteBox.checked = true;
    inviteSwitch.append(inviteBox, element('span', '', say('months.inviteLabel')));
    inviteBox.addEventListener('change', () => setPost());
    const setPost = () => {
      newTag.hidden = language.value !== 'ja';
      tagLabel.hidden = language.value !== 'ja';
      post.value = buildMonthReviewPost({
        language: language.value, year: model.year, eventDays: eventDayCount(), tag: tag.value, addDryLine: Boolean(dryToggle?.checked), invite: inviteBox.checked,
      });
    };
    language.addEventListener('change', setPost);
    tag.addEventListener('change', setPost);
    controls.append(languageLabel, tagLabel, newTag);

    const dryLine = model.draws?.longestDrySlots > 0 ? element('label', 'yr-month-dry-line') : null;
    let dryToggle = null;
    if (dryLine) {
      dryToggle = element('input', 'yr-month-dry-toggle');
      dryToggle.type = 'checkbox';
      dryToggle.checked = false;
      dryToggle.addEventListener('change', () => {
        const value = buildMonthReviewPost({ language: language.value, year: model.year, eventDays: eventDayCount(), tag: tag.value, addDryLine: dryToggle.checked, invite: inviteBox.checked });
        post.value = value;
      });
      dryLine.append(dryToggle, element('span', '', say('months.dryLineOptIn')));
    }
    setPost();
    composer.append(element('p', 'yr-note yr-pick-hint', say('months.pickHint')), controls, post);
    if (dryLine) composer.append(dryLine);

    const noteEditor = element('details', 'yr-month-notes-editor');
    noteEditor.append(element('summary', '', say('months.editNotes')));
    const noteFields = element('div', 'yr-month-note-fields');
    let card = null;
    const saveDebounced = () => {
      clearTimeout(monthlySaveTimer);
      monthlySaveTimer = setTimeout(() => { void flushMonthlyNotes(); }, 250);
    };
    const refreshCard = () => {
      if (!card) return;
      const next = pages.find(item => item.id === 'months').render(model);
      next.classList.add('yr-frame', 'yr-month-frame');
      card.replaceWith(next);
      card = next;
      bindCells(next);
    };

    /** Every cell opens the member chooser: tap, or Enter on a focused cell. */
    function bindCells(svg) {
      svg.dataset.noNav = 'true';
      for (const cell of svg.querySelectorAll('[data-month]')) {
        const month = Number(cell.dataset.month);
        cell.setAttribute('role', 'button');
        cell.setAttribute('tabindex', '0');
        cell.setAttribute('aria-label', say('months.pickCell', { 月: month }));
        cell.style.cursor = 'pointer';
        cell.addEventListener('click', () => openPicker(month));
        cell.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPicker(month); } });
      }
    }

    function syncNoteInputs() {
      for (const input of noteFields.querySelectorAll('[data-month-note]')) input.value = model.monthlyNotes[input.dataset.monthNote] ?? '';
    }

    async function choosePick(month, choice) {
      const key = String(month);
      const picks = { ...model.monthlyPicks };
      if (choice) {
        picks[key] = { id: choice.id || null, name: choice.name };
        model.monthlyPicks = picks;
        await ensurePickMember(picks[key]);
        // The "save money / stay in" suggestion belongs to an empty month: a month with a face in it does not keep it.
        if (EMPTY_MONTH_NOTES.includes(model.monthlyNotes[key])) model.monthlyNotes = { ...model.monthlyNotes, [key]: '' };
      } else {
        delete picks[key];
        model.monthlyPicks = picks;
        if (!model.monthlyNotes[key]) {
          const auto = buildMonthGrid(model, { notes: {} })[month - 1]?.note || '';
          model.monthlyNotes = { ...model.monthlyNotes, [key]: auto };
        }
      }
      syncNoteInputs();
      refreshCard();
      saveDebounced();
    }

    function openPicker(month) {
      picker.textContent = '';
      const head = element('div', 'yr-panel-head');
      const close = button('✕', 'yr-panel-close', () => { picker.hidden = true; });
      close.setAttribute('aria-label', say('months.pickClose'));
      head.append(element('h2', '', say('months.pickTitle', { 月: month })), close);
      const search = element('input', 'yr-pick-search');
      search.type = 'search';
      search.placeholder = say('months.pickSearch');
      search.setAttribute('aria-label', say('months.pickSearch'));
      const list = element('div', 'yr-pick-list');
      const current = model.monthlyPicks[String(month)];
      const norm = value => photoKey(value).toLowerCase();
      const fill = () => {
        list.textContent = '';
        if (current) list.append(button(say('months.pickAuto'), 'yr-button yr-pick-auto', async () => { picker.hidden = true; await choosePick(month, null); }));
        const wanted = norm(search.value);
        const matches = memberChoices().filter(choice => !wanted || norm(choice.name).includes(wanted));
        for (const choice of matches) {
          const row = button(choice.name, 'yr-pick-row', async () => { picker.hidden = true; await choosePick(month, choice); });
          if (current && norm(current.name) === norm(choice.name)) row.classList.add('yr-pick-current');
          list.append(row);
        }
        if (!matches.length) list.append(element('p', 'yr-note', say('months.pickNone')));
      };
      search.addEventListener('input', fill);
      fill();
      picker.append(head, search, list);
      picker.hidden = false;
      search.focus();
    }

    const candidates = monthNoteCandidates(model);
    for (const month of months) {
      const key = String(month.month);
      const label = element('label', 'yr-month-note-field');
      label.append(element('span', '', say('months.month', { 月: month.month })));
      const input = element('input', 'yr-month-note');
      input.type = 'text';
      input.maxLength = 36;
      input.value = model.monthlyNotes[key];
      input.placeholder = month.empty ? say('months.notePlaceholderEmpty') : say('months.notePlaceholder');
      input.setAttribute('aria-label', say('months.noteLabel', { 月: month.month }));
      input.dataset.monthNote = key;
      const suggestions = candidates[month.month - 1] || [];
      if (suggestions.length) {
        const list = element('datalist', '');
        list.id = `yr-month-candidates-${month.month}`;
        for (const suggestion of suggestions) { const option = element('option', ''); option.value = suggestion; list.append(option); }
        input.setAttribute('list', list.id);
        label.append(list);
      }
      input.addEventListener('input', () => {
        const value = normalizeMonthNote(input.value);
        if (value !== input.value) input.value = value;
        model.monthlyNotes = { ...model.monthlyNotes, [key]: value };
        refreshCard();
        saveDebounced();
      });
      label.append(input);
      noteFields.append(label);
    }
    noteEditor.append(noteFields);
    composer.append(noteEditor);

    flushMonthlyNotes = () => {
      clearTimeout(monthlySaveTimer);
      monthlySaveTimer = 0;
      return saveReviewDraft(db, year, model).catch(error => {
        announce(error?.message || say('months.draftSaveFailed'));
      });
    };

    const copyButton = button(say('months.copyPost'), 'yr-button yr-month-copy', async () => {
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(post.value);
        else {
          const fallback = element('textarea', 'yr-copy-fallback');
          fallback.value = post.value;
          fallback.style.position = 'fixed';
          fallback.style.opacity = '0';
          document.body.append(fallback);
          fallback.select();
          const copied = document.execCommand('copy');
          fallback.remove();
          if (!copied) throw new Error(say('months.copyFailed'));
        }
        announce(say('months.copied'));
      } catch (error) { announce(error?.message || say('months.copyFailed')); }
    });
    return { composer, copyButton, inviteSwitch, setCard(value) { card = value; bindCells(value); } };
  }

  async function save(makeBlob, filename) {
    announce(say('player.making'));
    try {
      const result = await deliverFile(await makeBlob(), filename);
      announce(result === 'cancelled' ? '' : say('player.saved'));
    } catch (error) { announce(error?.message || say('player.saveFailed')); }
  }

  function exportGroup(page, exportButtons) {
    const group = element('div', 'yr-export-group');
    group.append(...exportButtons);
    const control = element('div', 'yr-share-control');
    const label = element('label', '');
    const hide = element('input', 'yr-share-hide');
    hide.type = 'checkbox';
    hide.checked = !showTicketCounts;
    hide.setAttribute('aria-label', say('player.hideTicketCounts'));
    const state = element('span', 'yr-share-state');
    const refresh = () => {
      state.textContent = hide.checked ? say('player.ticketCountsHidden') : say('player.ticketCountsPublic');
      state.classList.toggle('yr-share-warning', !hide.checked);
    };
    refresh();
    label.append(hide, element('span', '', say('player.hideTicketCounts')));
    hide.addEventListener('change', () => {
      showTicketCounts = !hide.checked;
      videoCache = null;
      for (const videoButton of overlay.querySelectorAll('.yr-video')) videoButton.textContent = say('player.video');
      refresh();
      // Every page redraws at once in the new mode (the 12 格 card is identical in both, so it is left alone).
      if (!recording && page.id !== 'months') show(index);
    });
    const switches = element('div', 'yr-switch-row');
    switches.append(label);
    if (page.outro) {
      // One more switch for the pages that end on a closing line (推しレース, 修羅場, 修羅場卡, 單推).
      const mode = element('select', 'yr-outro-mode');
      mode.setAttribute('aria-label', say('player.outroAuto'));
      for (const value of OUTRO_MODES) {
        const option = element('option', '', say(`player.outro${value[0].toUpperCase()}${value.slice(1)}`));
        option.value = value;
        mode.append(option);
      }
      mode.value = outroMode(model);
      mode.addEventListener('change', () => {
        model.view.outroMode = mode.value;
        videoCache = null;
        for (const videoButton of overlay.querySelectorAll('.yr-video')) videoButton.textContent = say('player.video');
        if (!recording) show(index);
      });
      switches.append(mode);
    }
    control.append(switches, state);
    group.append(control);
    return group;
  }

  function createShareCardComposer(page, initialCard) {
    let card = initialCard;
    const composer = element('section', 'yr-share-composer');
    composer.setAttribute('aria-label', say('share.composerLabel'));

    const quote = element('textarea', 'yr-share-quote');
    quote.rows = 1;
    quote.maxLength = 72;
    quote.value = model.shareCard.quote;
    quote.placeholder = say('share.quotePlaceholder');
    quote.setAttribute('aria-label', say('share.quoteLabel'));
    const quoteField = element('label', 'yr-share-quote-field');
    quoteField.append(element('span', '', say('share.quoteLabel')), quote);

    const type = element('select', 'yr-share-type');
    type.setAttribute('aria-label', say('share.typeLabel'));
    const suggested = recommendedShareType(model) || 'box';
    for (const choice of SHARE_TYPE_CHOICES) {
      let label;
      if (choice === 'auto') label = say('share.typeAuto', { 類型: say(SHARE_TYPE_COPY[suggested]) });
      else if (choice === 'off') label = say('share.typeOff');
      else label = say(SHARE_TYPE_COPY[choice]);
      const option = element('option', '', label);
      option.value = choice;
      type.append(option);
    }
    type.value = model.shareCard.typeChoice;
    const typeField = element('label', 'yr-share-field');
    typeField.append(element('span', '', say('share.typeLabel')), type);

    const refreshCard = () => {
      const next = page.render(model, sharePolicy(showTicketCounts));
      next.classList.add('yr-frame', 'yr-share-frame');
      card.replaceWith(next);
      card = next;
    };
    const saveDebounced = () => {
      clearTimeout(shareSaveTimer);
      shareSaveTimer = setTimeout(() => { void flushShareCard(); }, 250);
    };
    flushShareCard = () => {
      clearTimeout(shareSaveTimer);
      shareSaveTimer = 0;
      return saveReviewDraft(db, year, model).catch(error => {
        announce(error?.message || say('share.draftSaveFailed'));
      });
    };

    quote.addEventListener('input', () => {
      const value = normalizeShareQuote(quote.value);
      if (value !== quote.value) quote.value = value;
      model.shareCard = { ...model.shareCard, quote: value };
      refreshCard();
      saveDebounced();
    });
    type.addEventListener('change', () => {
      model.shareCard = { ...model.shareCard, typeChoice: type.value };
      refreshCard();
      saveDebounced();
    });
    const draws = element('input', 'yr-share-draws');
    draws.type = 'checkbox';
    draws.checked = model.shareCard.showDraws;
    const drawsField = element('label', 'yr-share-field yr-share-check');
    drawsField.append(draws, element('span', '', say('share.drawsToggle')));
    draws.addEventListener('change', () => {
      model.shareCard = { ...model.shareCard, showDraws: draws.checked };
      refreshCard();
      saveDebounced();
    });
    drawsField.hidden = !(model.draws?.wins > 0);

    const quip = element('select', 'yr-share-quip');
    quip.setAttribute('aria-label', say('share.quipLabel'));
    const quips = availableQuips(model);
    for (const [value, key] of [['off', 'share.quipOff'], ...quips.map(name => [name, name === 'dry' ? 'share.quipDry' : 'share.quipLegs'])]) {
      const option = element('option', '', say(key));
      option.value = value;
      quip.append(option);
    }
    quip.value = quips.includes(model.shareCard.quip) ? model.shareCard.quip : 'off';
    const quipField = element('label', 'yr-share-field');
    quipField.append(element('span', '', say('share.quipLabel')), quip);
    quipField.hidden = quips.length === 0;
    quip.addEventListener('change', () => {
      model.shareCard = { ...model.shareCard, quip: quip.value };
      refreshCard();
      saveDebounced();
    });

    composer.append(quoteField, typeField, drawsField, quipField);
    return composer;
  }

  /**
   * One fixed layout on every page: an action row (save, video, play… and 設定, equal buttons) over a nav row
   * (‹, the hide-counts switch, ›; ‹ and › are the same size). Nothing changes size between pages or states.
   */
  function arrangeToolbar(previous, following) {
    const control = toolbar.querySelector('.yr-share-control');
    const actions = [...toolbar.querySelectorAll('button, .yr-action-extra')].filter(node => node !== previous && node !== following);
    const actionRow = element('div', 'yr-action-row');
    actionRow.append(...actions);
    const navRow = element('div', 'yr-nav-row');
    navRow.append(previous, control || element('div', 'yr-share-control'), following);
    toolbar.textContent = '';
    toolbar.append(actionRow, navRow);
  }

  function show(next) {
    if (recording) return;
    index = Math.max(0, Math.min(pages.length - 1, next));
    const page = pages[index];
    if (overlay.dataset.page === 'months' && page.id !== 'months') void flushMonthlyNotes();
    if (overlay.dataset.page === 'share' && page.id !== 'share') void flushShareCard();
    race?.destroy();
    race = null;
    stopRolling();
    announce('');
    stage.textContent = '';
    toolbar.textContent = '';
    overlay.dataset.page = page.id;
    progress.textContent = '';
    pages.forEach((_, i) => progress.append(element('span', i <= index ? 'yr-dot yr-dot-done' : 'yr-dot')));
    const filename = `星願_${year}回顧_${page.id}.png`;
    const previous = button('‹', 'yr-button', () => show(index - 1));
    previous.setAttribute('aria-label', say('player.previous'));
    previous.disabled = index === 0;
    const following = button('›', 'yr-button', () => show(index + 1));
    following.setAttribute('aria-label', say('player.next'));
    following.disabled = index === pages.length - 1;
    const settings = button(say('player.settings'), 'yr-button yr-settings', () => { panel.hidden = !panel.hidden; if (!panel.hidden) renderPanel(); });
    toolbar.append(previous);

    if (page.id === 'months') {
      const svg = page.render(model);
      svg.classList.add('yr-frame', 'yr-month-frame');
      stage.append(svg);
      const composer = createMonthsComposer();
      composer.setCard(svg);
      stage.append(composer.composer);
      const saveImage = button(say('player.save'), 'yr-button yr-save', () => {
        stopRolling();
        void save(() => svgToPngBlob(page.render(model)), `星願_${year}回顧_12格.png`);
      });
      toolbar.append(exportGroup(page, [saveImage, composer.copyButton, composer.inviteSwitch]));
    } else if (page.canvas) {
      const canvas = element('canvas', 'yr-frame');
      canvas.setAttribute('aria-label', say('race.label', { 年: year, 名字: model.members[0].name }));
      stage.append(canvas);
      const toggle = button(say('player.play'), 'yr-button yr-play', () => (race.isPlaying() ? race.pause() : race.play()));
      const replay = button(say('player.restart'), 'yr-button', () => race.restart());
      race = createRace({ model, canvas, sharePolicy: showTicketCounts ? null : sharePolicy(false), onState: state => { toggle.textContent = say(state === 'playing' ? 'player.pause' : 'player.play'); } });
      const raceNow = race;
      const saveImage = button(say('player.save'), 'yr-button yr-save', () => {
        const policy = sharePolicy(showTicketCounts);
        const exportCanvas = document.createElement('canvas');
        const exporter = createRace({ model, canvas: exportCanvas, sharePolicy: policy });
        exporter.drawFinal();
        void save(async () => {
          try { return await canvasToBlob(exportCanvas); }
          finally { exporter.destroy(); }
        }, filename);
      });
      toolbar.append(toggle, replay);
      if (supportedVideoType()) {
        const videoButton = button(say('player.video'), 'yr-button yr-video', async () => {
          const policy = sharePolicy(showTicketCounts);
          const key = `${page.id}:${policy.showTicketCounts ? 'show' : 'hide'}`;
          const videoFilename = `星願_${year}回顧_${page.id}.${videoCache?.blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
          if (videoCache?.key === key) { await save(async () => videoCache.blob, videoFilename); return; }
          videoCache = null;
          recording = true;
          for (const other of overlay.querySelectorAll('.yr-toolbar button')) other.disabled = true;
          announce(say('player.rendering', { 百分比: 0 }));
          const recordingCanvas = document.createElement('canvas');
          const recorderRace = createRace({ model, canvas: recordingCanvas, sharePolicy: policy });
          let recorded = null;
          try {
            let mode = 'render';
            recorded = await recorderRace.record({
              onMode: next => { mode = next; },
              // Direct rendering shows a percentage. The fallback draws the frames first (percentage), then plays them into the recorder.
              onProgress: fraction => {
                const drawing = mode === 'render' ? fraction : fraction * 2;
                announce(mode === 'record' && fraction >= 0.5 ? say('player.recording') : say('player.rendering', { 百分比: Math.min(99, Math.floor(drawing * 100)) }));
              },
            });
            if (recorded && policy.showTicketCounts === showTicketCounts) {
              videoCache = { key, blob: recorded };
              videoButton.textContent = say('player.videoSave');
              announce(say('player.recorded'));
            } else {
              announce(recorded ? say('player.recordPolicyChanged') : '');
            }
          } catch (error) { announce(error?.message || say('player.recordFailed')); }
          finally { recorderRace.destroy(); }
          recording = false;
          for (const other of overlay.querySelectorAll('.yr-toolbar button')) other.disabled = false;
          previous.disabled = index === 0;
          following.disabled = index === pages.length - 1;
        });
        toolbar.append(exportGroup(page, [saveImage, videoButton]));
      } else {
        toolbar.append(exportGroup(page, [saveImage]));
      }
      if (reducedMotion()) race.drawFinal(); else race.play();
    } else if (page.id === 'share') {
      const svg = page.render(model, sharePolicy(showTicketCounts));
      svg.classList.add('yr-frame', 'yr-share-frame');
      stage.append(svg, createShareCardComposer(page, svg));
      const saveImage = button(say('player.save'), 'yr-button yr-save', () => {
        stopRolling();
        void save(async () => {
          await flushShareCard();
          return svgToPngBlob(page.render(model, sharePolicy(showTicketCounts)));
        }, `星願_${year}分享卡.png`);
      });
      const monthOpen = button(say('months.open'), 'yr-button yr-month-open', () => {
        const monthPage = pages.findIndex(item => item.id === 'months');
        if (monthPage >= 0) show(monthPage);
      });
      toolbar.append(exportGroup(page, [saveImage, monthOpen]));
    } else if (page.renderExport) {
      // 簽名收藏: the export is the whole list (pick 0) or one keepsake card for one chosen signature.
      const choices = treasureChoices(model);
      let pick = Math.min(signPick, choices.length);   // 0 = the whole list; n = person n (per-person totals, never split by entry)
      const view = element('div', 'yr-sign-view');
      const choose = element('select', 'yr-sign-pick');
      choose.setAttribute('aria-label', say('treasure.pick'));
      for (const [value, label] of [[0, say('treasure.all')], ...choices.map((label, i) => [i + 1, label])]) {
        const option = element('option', '', label);
        option.value = String(value);
        choose.append(option);
      }
      const paint = () => {
        view.textContent = '';
        stopRolling();
        const svg = pick === 0 ? page.render(model, privatePolicy()) : page.renderExport(model, sharePolicy(showTicketCounts), { pick: pick - 1 });
        svg.classList.add('yr-frame');
        if (pick !== 0) svg.classList.add('yr-share-frame');
        view.append(svg);
        if (pick === 0) stopRolling = rollNumbers(svg);
      };
      const saveImage = button(say('player.save'), 'yr-button yr-save', () => {
        if (pick === 0) {
          void save(() => svgToPngBlob(page.render(model, sharePolicy(showTicketCounts))), `星願_${year}簽名收藏_全部.png`);
          return;
        }
        const exportSvg = page.renderExport(model, sharePolicy(showTicketCounts), { pick: pick - 1 });
        void save(() => svgToPngBlob(exportSvg), `星願_${year}簽名寶物_${pick}.png`);
      });
      choose.value = String(pick);
      choose.addEventListener('change', () => { pick = Number(choose.value); signPick = pick; paint(); });
      const field = element('label', 'yr-share-field yr-sign-field');
      field.append(element('span', '', say('treasure.pick')), choose);
      const composer = element('section', 'yr-share-composer');
      composer.append(field);
      stage.append(view, composer);
      paint();
      toolbar.append(exportGroup(page, [saveImage]));
    } else {
      // Pages meant to be posted ("live") preview exactly the share version; the others preview the private view.
      const previewPolicy = page.live ? sharePolicy(showTicketCounts) : privatePolicy();
      const svg = page.render(model, previewPolicy);
      if (!page.live && svg.querySelector('image[data-official]')) svg.append(text(say('common.credit'), 1066, 1908, { size: 28, weight: 500, anchor: 'end', fill: '#ffe3ee', minor: true }));
      svg.classList.add('yr-frame');
      if (page.live) svg.classList.add('yr-share-frame');
      stage.append(svg);
      stopRolling = rollNumbers(svg);
      if (page.id === 'cover') {
        // The cover also offers a shortcut to the card made for posting.
        const toShare = pages.findIndex(item => item.id === 'share');
        if (toShare >= 0) toolbar.append(button(say('player.toShare'), 'yr-button yr-to-share', () => show(toShare)));
      }
      const saveImage = button(say('player.save'), 'yr-button yr-save', () => {
        const policy = sharePolicy(showTicketCounts);
        const exportSvg = page.render(model, policy);
        if (!page.live && exportSvg.querySelector('image[data-official]')) exportSvg.append(text(say('common.credit'), 1066, 1908, { size: 28, weight: 500, anchor: 'end', fill: '#ffe3ee', minor: true }));
        stopRolling();
        void save(() => svgToPngBlob(exportSvg), filename);
      });
      toolbar.append(exportGroup(page, [saveImage]));
    }
    toolbar.append(settings, following);
    arrangeToolbar(previous, following);
  }

  /** Upload your own picture (it wins over the official one), remove it, or turn photos off for this member. */
  function photoControls(member) {
    const style = preferences.memberStyles[member.id] || {};
    const controls = element('div', 'yr-photo-controls');
    const change = async values => {
      preferences.memberStyles = { ...preferences.memberStyles, [member.id]: { ...preferences.memberStyles[member.id], ...values } };
      await savePreference(db, STYLE_KEY, preferences.memberStyles);
      await attachPhotos([member], preferences.memberStyles);
      show(index);
      renderPanel();
    };
    const picker = element('input', 'yr-photo-file');
    picker.type = 'file';
    picker.accept = 'image/*';
    picker.hidden = true;
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0];
      if (!file) return;
      try { await change({ photo: await squarePhoto(file), photoOff: false }); }
      catch { announce(say('settings.badPhoto')); }
    });
    const off = element('input', 'yr-photo-off');
    off.type = 'checkbox';
    off.checked = Boolean(style.photoOff);
    off.addEventListener('change', () => void change({ photoOff: off.checked }));
    const offLabel = element('label', 'yr-photo-toggle');
    offLabel.append(off, element('span', '', say('settings.photoOff')));
    controls.append(element('span', 'yr-photo-source', say(style.photo ? 'settings.ownPhoto' : officialPhotoPath(member.name) ? 'settings.officialPhoto' : 'settings.noOfficialPhoto')),
      button(say('settings.upload'), 'yr-button yr-photo-upload', () => picker.click()), picker);
    if (style.photo) controls.append(button(say('settings.removeUpload'), 'yr-button yr-photo-remove', () => void change({ photo: null })));
    controls.append(offLabel);
    return controls;
  }

  let extrasSaveTimer = 0;
  const saveExtras = () => {
    clearTimeout(extrasSaveTimer);
    extrasSaveTimer = setTimeout(() => { void saveReviewDraft(db, year, model).catch(error => announce(error?.message || say('share.draftSaveFailed'))); }, 250);
  };
  /** Pages that depend on what was written (給明年的我) come and go; the page you are on stays where it is. */
  function repage() {
    const here = pages[index]?.id;
    pages = availablePages(model);
    const next = pages.findIndex(page => page.id === here);
    show(next >= 0 ? next : Math.min(index, pages.length - 1));
  }
  const changeExtras = (change, { pagesChange = false } = {}) => {
    model.extras = { ...model.extras, ...change };
    saveExtras();
    if (pagesChange) repage(); else show(index);
  };

  /** The self-written and self-picked bits, in one place in the settings sheet. */
  function extrasFields() {
    const box = element('div', 'yr-extras');
    box.append(element('h3', '', say('extras.section')));
    const field = (label, control) => { const row = element('label', 'yr-extra-field'); row.append(element('span', '', label), control); return row; };
    const input = (value, limit, placeholder, label, onInput) => {
      const node = element('input', 'yr-extra-input');
      node.type = 'text';
      node.maxLength = limit;
      node.value = value;
      node.placeholder = placeholder;
      node.setAttribute('aria-label', label);
      node.addEventListener('input', () => onInput(Array.from(node.value.replace(/[\r\n\t]+/g, ' ')).slice(0, limit).join('')));
      return node;
    };
    box.append(
      field(say('extras.nextYearLabel'), Object.assign(input(model.extras.nextYear, 60, say('extras.nextYearPlaceholder'), say('extras.nextYearLabel'), value => changeExtras({ nextYear: value.trim() }, { pagesChange: true })), { className: 'yr-extra-input yr-extra-nextyear' })),
      field(say('extras.keywordLabel'), Object.assign(input(model.extras.keyword, 36, say('extras.keywordPlaceholder'), say('extras.keywordLabel'), value => changeExtras({ keyword: value.trim() })), { className: 'yr-extra-input yr-extra-keyword' })));
    const favorite = element('select', 'yr-extra-input yr-extra-favorite');
    favorite.setAttribute('aria-label', say('extras.favLabel'));
    const none = element('option', '', say('extras.favNone'));
    none.value = '';
    favorite.append(none);
    const choices = model.eventChoices?.length ? model.eventChoices : model.days.filter(day => day.dateBasis === 'event').map(day => ({ date: day.date, name: day.venue || day.date }));
    choices.forEach((choice, i) => {
      const option = element('option', '', say('extras.favOption', { 日期: formatLongDate(choice.date), 名稱: choice.name }));
      option.value = String(i);
      favorite.append(option);
    });
    const current = model.extras.favorite ? choices.findIndex(choice => choice.date === model.extras.favorite.date && choice.name === model.extras.favorite.name) : -1;
    favorite.value = current >= 0 ? String(current) : '';
    favorite.addEventListener('change', () => changeExtras({ favorite: favorite.value === '' ? null : { date: choices[Number(favorite.value)].date, name: choices[Number(favorite.value)].name } }));
    box.append(field(say('extras.favLabel'), favorite),
      field(say('extras.outroLabel'), Object.assign(input(model.extras.outroText, 36, say('extras.outroPlaceholder'), say('extras.outroLabel'), value => changeExtras({ outroText: value.trim() })), { className: 'yr-extra-input yr-extra-outro' })));
    return box;
  }

  function renderPanel() {
    panel.textContent = '';
    const header = element('div', 'yr-panel-head');
    const closeSettings = button('✕', 'yr-panel-close', () => { panel.hidden = true; });
    closeSettings.setAttribute('aria-label', say('settings.close'));
    header.append(element('h2', '', say('settings.title')), closeSettings);
    panel.append(header);
    panel.append(extrasFields());
    panel.append(element('h3', '', say('settings.section')));
    const keep = async (member, change) => {
      Object.assign(member, change);
      preferences.memberStyles = { ...preferences.memberStyles, [member.id]: { ...preferences.memberStyles[member.id], ...change } };
      await savePreference(db, STYLE_KEY, preferences.memberStyles);
      show(index);
    };
    for (const member of model.members) {
      const row = element('div', 'yr-setting');
      const color = element('input', 'yr-color');
      color.type = 'color';
      color.value = member.color;
      color.setAttribute('aria-label', say('settings.colorLabel', { 名字: member.name }));
      color.addEventListener('change', () => void keep(member, { color: color.value }));
      row.append(color, element('span', 'yr-name', member.name));
      panel.append(row, photoControls(member));
    }
    panel.append(button(say('settings.done'), 'yr-button', () => { panel.hidden = true; }));
  }

  function onKey(event) {
    if (event.key === 'Escape') { if (!picker.hidden) picker.hidden = true; else if (!panel.hidden) panel.hidden = true; else onClose(); }
    else if (!panel.hidden || !picker.hidden) return;
    else if (event.key === 'ArrowRight') show(index + 1);
    else if (event.key === 'ArrowLeft') show(index - 1);
  }
  document.addEventListener('keydown', onKey);

  // A tap outside the open settings panel only closes it: no page change, and the page underneath stays where it was.
  overlay.addEventListener('pointerdown', event => {
    if (!picker.hidden && !event.target.closest('.yr-picker')) { picker.hidden = true; event.stopPropagation(); event.preventDefault(); return; }
    if (panel.hidden || event.target.closest('.yr-panel, .yr-settings')) return;
    panel.hidden = true;
    event.stopPropagation();
    event.preventDefault();
  }, true);

  // Tap right two thirds = next, left third = back; a horizontal swipe does the same.
  let down = null;
  stage.addEventListener('pointerdown', event => { down = { x: event.clientX, y: event.clientY }; });
  stage.addEventListener('pointercancel', () => { down = null; });
  stage.addEventListener('pointerup', event => {
    if (!down) return;
    if (event.target.closest('button, input, textarea, select, summary, label, [data-no-nav]')) { down = null; return; }
    const dx = event.clientX - down.x;
    const dy = event.clientY - down.y;
    down = null;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) show(index + (dx < 0 ? 1 : -1));
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const box = stage.getBoundingClientRect();
      show(index + (event.clientX - box.left < box.width / 3 ? -1 : 1));
    }
  });

  const requestedPage = pages.findIndex(page => page.id === initialPageId);
  show(requestedPage >= 0 ? requestedPage : 0);
  return overlay;
}
