export function renderLeanContextCard(pane, card, action) {
  pane.replaceChildren();
  pane.hidden = !card;
  if (!card) return;
  const title = document.createElement('h2');
  title.textContent = card.title;
  const copy = document.createElement('p');
  copy.textContent = card.copy;
  pane.append(title, copy);
  if (card.action) {
    const actions = document.createElement('div');
    actions.className = 'lean-actions';
    const control = document.createElement('button');
    control.id = card.action.id;
    control.type = 'button';
    control.textContent = card.action.label;
    control.addEventListener('click', action);
    actions.append(control);
    pane.append(actions);
  }
}

export function focusLeanContext(pane) {
  const target = pane.querySelector('button') ?? pane;
  if (target === pane) pane.tabIndex = -1;
  target.scrollIntoView({ block: 'nearest' });
  target.focus();
}
