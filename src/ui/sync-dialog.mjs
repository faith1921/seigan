// In-page confirmation dialog (never the native confirm). Nothing is changed until the user presses the confirm button.
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
};

/** Resolve to a choice string, or null when the user cancels. */
function ask({ title, lines, choices, host = document.body }) {
  return new Promise(resolve => {
    const dialog = el('dialog', 'sync-dialog');
    dialog.setAttribute('aria-labelledby', 'sync-dialog-title');
    const form = el('form', 'sync-form');
    form.method = 'dialog';
    const heading = el('h3', '', title); heading.id = 'sync-dialog-title';
    form.append(heading);
    for (const line of lines) form.append(el('p', line.warn ? 'sync-warn' : '', line.text));
    const actions = el('div', 'sync-actions');
    for (const choice of choices) {
      const button = el('button', choice.primary ? 'sync-primary' : 'sync-secondary', choice.label);
      button.type = 'button';
      button.dataset.syncChoice = choice.value ?? 'cancel';
      button.addEventListener('click', () => { dialog.dataset.result = choice.value ?? ''; dialog.close(); });
      actions.append(button);
    }
    form.append(actions);
    dialog.append(form);
    dialog.addEventListener('close', () => { const value = dialog.dataset.result || null; dialog.remove(); resolve(value); });
    host.append(dialog);
    dialog.showModal();
  });
}

export function askConfirm({ title, lines, confirmLabel }) {
  return ask({ title, lines: lines.map(text => ({ text })), choices: [{ value: 'yes', label: confirmLabel, primary: true }, { value: null, label: '取消' }] }).then(value => value === 'yes');
}
